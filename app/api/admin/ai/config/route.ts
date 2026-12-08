import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { getDefaultConfig, AVAILABLE_MODELS, BUILTIN_MODELS, BUILTIN_MODEL_IDS, hasValidConfig, resolveAiEndpoint } from "@/lib/services/ai/config";
import { resetLLM } from "@/lib/services/ai/llm-provider";
import logger from "@/lib/logger";

export const runtime = "nodejs";

/**
 * GET /api/admin/ai/config — Get AI configuration status
 */
export async function GET() {
  try {
    const session = await auth();
    if (!session?.user || (session.user as any).role !== "admin") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const envConfig = getDefaultConfig();
    const isConfigured = hasValidConfig(envConfig);

    // Try to fetch persisted config from DB (AI config stored as a Secret)
    let dbConfig: any = null;
    try {
      const stored = await prisma.orm.public.Secret.where({ name: "ai_config" }).first();
      if (stored) {
        dbConfig = stored.metadata as any;
      }
    } catch { /* DB not available */ }

    // Fetch custom models + hidden catalog removals from DB
    let customModels: { id: string; name: string; description?: string; contextLength?: number }[] = [];
    let hiddenModelIds: string[] = [];
    try {
      const customModelsRecord = await prisma.orm.public.Secret.where({ name: "ai_custom_models" }).first();
      const raw = (customModelsRecord?.metadata as any) || {};
      if (Array.isArray(raw.models)) customModels = raw.models;
      if (Array.isArray(raw.hidden)) hiddenModelIds = raw.hidden;
    } catch { /* DB not available */ }

    // Visible models = true builtins + catalog minus hidden, merged (deduped) with customs
    const hiddenSet = new Set(hiddenModelIds);
    const visibleCatalog = [...BUILTIN_MODELS, ...AVAILABLE_MODELS.filter((m) => !hiddenSet.has(m.id))];
    const seen = new Set<string>();
    const allModels = [...visibleCatalog, ...customModels].filter((m) => {
      if (seen.has(m.id)) return false;
      seen.add(m.id);
      return true;
    });

    const endpoint = resolveAiEndpoint();
    const keyMasked = endpoint.apiKey
      ? `${endpoint.apiKey.slice(0, 4)}…${endpoint.apiKey.slice(-4)}`
      : null;

    return NextResponse.json({
      configured: isConfigured,
      hasApiKey: envConfig.apiKey.length > 0,
      aiProvider: endpoint.provider,
      aiBaseUrl: endpoint.baseUrl,
      aiKeyMasked: keyMasked,
      model: dbConfig?.model || envConfig.model,
      temperature: dbConfig?.temperature ?? envConfig.temperature,
      maxTokens: dbConfig?.maxTokens ?? envConfig.maxTokens,
      enabled: dbConfig?.enabled ?? envConfig.enabled,
      availableModels: allModels,
      builtinModelIds: BUILTIN_MODEL_IDS,
      customModels,
      envModel: envConfig.model,
    });
  } catch (err) {
    logger.error({ msg: "Failed to get AI config", error: err });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * POST /api/admin/ai/config — Update AI configuration
 * Body: { model?: string, temperature?: number, maxTokens?: number, enabled?: boolean }
 */
export async function POST(req: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user || (session.user as any).role !== "admin") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const body = await req.json();
    const update: any = {};

    if (body.model !== undefined) {
      // Validate model: must be in built-in list OR custom models OR valid OpenRouter format
      const builtIn = BUILTIN_MODELS.find((m) => m.id === body.model) || AVAILABLE_MODELS.find((m) => m.id === body.model);
      
      // Check custom models in DB
      let isCustom = false;
      try {
        const customModelsRecord = await prisma.orm.public.Secret.where({ name: "ai_custom_models" }).first();
        if (customModelsRecord?.metadata && Array.isArray((customModelsRecord.metadata as any).models)) {
          isCustom = (customModelsRecord.metadata as any).models.some((m: any) => m.id === body.model);
        }
      } catch { /* ignore */ }

      // Accept if built-in, custom, or valid OpenRouter format (org/model-name)
      const isValidFormat = /^[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+(:[a-zA-Z0-9_-]+)?$/.test(body.model);
      
      if (!builtIn && !isCustom && !isValidFormat) {
        return NextResponse.json({ 
          error: `Invalid model format. Use "org/model-name" (e.g., "openrouter/auto-beta" or "nvidia/nemotron-3-embed-1b:free")` 
        }, { status: 400 });
      }
      update.model = body.model;
    }
    if (body.temperature !== undefined) {
      const t = Number(body.temperature);
      if (isNaN(t) || t < 0 || t > 2) {
        return NextResponse.json({ error: "Temperature must be between 0 and 2" }, { status: 400 });
      }
      update.temperature = t;
    }
    if (body.maxTokens !== undefined) {
      const m = Number(body.maxTokens);
      if (isNaN(m) || m < 128 || m > 16384) {
        return NextResponse.json({ error: "maxTokens must be between 128 and 16384" }, { status: 400 });
      }
      update.maxTokens = m;
    }
    if (body.enabled !== undefined) {
      update.enabled = Boolean(body.enabled);
    }

    // Persist in DB via Secret model
    const envConfig = getDefaultConfig();
    const existing = await prisma.orm.public.Secret.where({ name: "ai_config" }).first();

    const mergedConfig = {
      ...(envConfig as any),
      ...update,
    };

    if (existing) {
      await prisma.orm.public.Secret.where({ id: existing.id }).update({
        metadata: mergedConfig,
        updatedAt: new Date(),
      });
    } else {
      await prisma.orm.public.Secret.create({
        name: "ai_config",
        type: "api_key",
        value: "stored_in_env",
        hint: "AI model configuration",
        metadata: mergedConfig,
      });
    }

    // Reset LLM cache so new config takes effect
    resetLLM();

    logger.info({ msg: "AI config updated", updates: Object.keys(update) });

    return NextResponse.json({
      success: true,
      config: mergedConfig,
    });
  } catch (err) {
    logger.error({ msg: "Failed to update AI config", error: err });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * DELETE /api/admin/ai/config — Remove a non-built-in model
 * Body: { modelId: string }
 *
 * Only the true built-ins (`openrouter/free`, `openrouter/auto`) are
 * non-removable. Catalog models are persistently hidden (persisted in the
 * `ai_custom_models` secret metadata `hidden` array) and admin-added custom
 * models are deleted outright.
 */
export async function DELETE(req: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user || (session.user as any).role !== "admin") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const body = await req.json();
    if (!body.modelId) {
      return NextResponse.json({ error: "modelId is required" }, { status: 400 });
    }

    const modelId: string = body.modelId;

    // Only the true built-ins are blocked from removal
    if (BUILTIN_MODEL_IDS.includes(modelId)) {
      return NextResponse.json({ error: "Cannot remove built-in models" }, { status: 400 });
    }

    const isCatalog = AVAILABLE_MODELS.some((m) => m.id === modelId);

    const existing = await prisma.orm.public.Secret.where({ name: "ai_custom_models" }).first();
    const raw = (existing?.metadata as any) || {};
    const models: any[] = Array.isArray(raw.models) ? raw.models : [];
    const hidden: string[] = Array.isArray(raw.hidden) ? raw.hidden : [];

    const inCustomModels = models.some((m: any) => m.id === modelId);
    if (!isCatalog && !inCustomModels) {
      return NextResponse.json({ error: "Model not found" }, { status: 404 });
    }

    // Catalog removals are hidden; custom removals are dropped; custom copies of
    // a catalog model are dropped AND hidden.
    const nextModels = models.filter((m: any) => m.id !== modelId);
    const nextHidden = isCatalog && !hidden.includes(modelId) ? [...hidden, modelId] : hidden;
    const metadata = { models: nextModels, hidden: nextHidden };

    if (existing) {
      await prisma.orm.public.Secret.where({ id: existing.id }).update({ metadata, updatedAt: new Date() });
    } else if (isCatalog) {
      await prisma.orm.public.Secret.create({
        name: "ai_custom_models",
        type: "api_key",
        value: "custom_models_storage",
        hint: "User-added OpenRouter models",
        metadata,
      });
    }

    // If the active model was the one removed/hidden, fall back to default
    const aiConfig = await prisma.orm.public.Secret.where({ name: "ai_config" }).first();
    if (aiConfig?.metadata && (aiConfig.metadata as any).model === modelId) {
      await prisma.orm.public.Secret.where({ id: aiConfig.id }).update({
        metadata: { ...(aiConfig.metadata as any), model: "openrouter/free" },
        updatedAt: new Date(),
      });
      resetLLM();
    }

    return NextResponse.json({ success: true, message: `Model "${modelId}" removed` });
  } catch (err) {
    logger.error({ msg: "Failed to delete model", error: err });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
