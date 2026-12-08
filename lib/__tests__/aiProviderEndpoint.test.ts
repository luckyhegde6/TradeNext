// lib/__tests__/aiProviderEndpoint.test.ts
//
// Spec 48 — plug-and-play AI provider resolution. Env-only: the default
// (nothing set) must behave exactly like the OpenRouter-only code.

import {
  AI_PROVIDER_PRESETS,
  resolveAiApiKey,
  resolveAiBaseUrl,
  resolveAiEndpoint,
  resolveAiProvider,
} from "@/lib/services/ai/config";
import { modelFallbackChain, AI_FALLBACK_MODELS } from "@/lib/services/ai/modelChain";

const ENV_KEYS = [
  "AI_PROVIDER",
  "AI_BASE_URL",
  "AI_API_KEY",
  "OPENROUTERKEY",
  "OPENROUTER_API_KEY",
  "AI_FALLBACK_MODELS",
] as const;

const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const key of ENV_KEYS) saved[key] = process.env[key];
});

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("resolveAiProvider / resolveAiBaseUrl", () => {
  it("defaults to OpenRouter when nothing is set", () => {
    expect(resolveAiProvider()).toBe("openrouter");
    expect(resolveAiBaseUrl()).toBe("https://openrouter.ai/api/v1");
  });

  it("maps every preset to its endpoint", () => {
    for (const [provider, url] of Object.entries(AI_PROVIDER_PRESETS)) {
      process.env.AI_PROVIDER = provider;
      expect(resolveAiProvider()).toBe(provider);
      expect(resolveAiBaseUrl()).toBe(url);
    }
  });

  it("falls back to OpenRouter for an unknown provider", () => {
    process.env.AI_PROVIDER = "not-a-provider";
    expect(resolveAiProvider()).toBe("openrouter");
    expect(resolveAiBaseUrl()).toBe("https://openrouter.ai/api/v1");
  });

  it("lets AI_BASE_URL override the preset and strips a trailing slash", () => {
    process.env.AI_PROVIDER = "gemini";
    process.env.AI_BASE_URL = "https://example.test/v1/";
    expect(resolveAiBaseUrl()).toBe("https://example.test/v1");
  });

  it("ignores an invalid AI_BASE_URL and keeps the preset", () => {
    process.env.AI_PROVIDER = "groq";
    process.env.AI_BASE_URL = "not a url";
    expect(resolveAiBaseUrl()).toBe(AI_PROVIDER_PRESETS.groq);
  });

  it("requires AI_BASE_URL for custom and otherwise stays on OpenRouter", () => {
    process.env.AI_PROVIDER = "custom";
    expect(resolveAiBaseUrl()).toBe("https://openrouter.ai/api/v1");
    process.env.AI_BASE_URL = "http://localhost:8080/v1";
    expect(resolveAiBaseUrl()).toBe("http://localhost:8080/v1");
  });
});

describe("resolveAiApiKey", () => {
  it("prefers AI_API_KEY, then the OpenRouter variables", () => {
    expect(resolveAiApiKey()).toBe("");
    process.env.OPENROUTER_API_KEY = "legacy2";
    expect(resolveAiApiKey()).toBe("legacy2");
    process.env.OPENROUTERKEY = "legacy1";
    expect(resolveAiApiKey()).toBe("legacy1");
    process.env.AI_API_KEY = "new";
    expect(resolveAiApiKey()).toBe("new");
  });

  it("allows an empty key for a local Ollama endpoint", () => {
    process.env.AI_PROVIDER = "ollama";
    const endpoint = resolveAiEndpoint();
    expect(endpoint.baseUrl).toBe(AI_PROVIDER_PRESETS.ollama);
    expect(endpoint.apiKey).toBe("");
  });
});

describe("modelFallbackChain provider scoping", () => {
  it("keeps the OpenRouter fallback list by default", () => {
    expect(modelFallbackChain("openrouter/free")).toEqual(["openrouter/free", ...AI_FALLBACK_MODELS.filter((m) => m !== "openrouter/free")]);
  });

  it("returns only the primary for another provider", () => {
    process.env.AI_PROVIDER = "gemini";
    expect(modelFallbackChain("gemini-2.0-flash")).toEqual(["gemini-2.0-flash"]);
  });

  it("honours an explicit AI_FALLBACK_MODELS CSV for another provider", () => {
    process.env.AI_PROVIDER = "groq";
    process.env.AI_FALLBACK_MODELS = "llama-3.3-70b, mixtral-8x7b ,";
    expect(modelFallbackChain("primary")).toEqual(["primary", "llama-3.3-70b", "mixtral-8x7b"]);
  });
});
