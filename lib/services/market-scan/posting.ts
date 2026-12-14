// lib/services/market-scan/posting.ts
//
// Spec 55 T8: act on a scan slot. Two explicit admin actions:
//   add_to_recommendations  → active StockRecommendation rows (manual picks)
//   post                    → StockRecommendation + ONE manual DailyRecommendationRun
//                             (Today's Picks) + ONE Telegram broadcast, audited.
//
// Idempotency: `MarketScanItem.added/posted` are the ledger. Already-posted
// items are skipped, so a repeated confirmed action can never create a second
// run or send a second broadcast.

import { db8 } from "@/lib/prisma";
import { broadcastToSubscribers } from "@/lib/services/telegramBotService";
import { createAuditLog } from "@/lib/audit";
import logger from "@/lib/logger";

/** The subset of a MarketScanItem row posting needs. */
export interface ScanItemRow {
  id: string;
  slotId: string;
  symbol: string;
  companyName: string | null;
  category: string;
  ltp: number | null;
  pChange: number | null;
  predictionStatus: string;
  recommendation: string | null;
  targetPrice: number | null;
  stopLoss: number | null;
  confidence: number | null;
  analysisMode: string | null;
  added: boolean;
  posted: boolean;
}

export interface ScanSlotRow {
  id: string;
  tradingDate: string;
  slot: string;
}

export type OutcomeStatus = "added" | "posted" | "skipped" | "failed";

export interface SymbolOutcome {
  symbol: string;
  status: OutcomeStatus;
  message: string;
  recommendationId?: string;
}

export interface AddScanResult {
  outcomes: SymbolOutcome[];
}

export interface PostScanResult {
  runId: string | null;
  telegramSent: number;
  outcomes: SymbolOutcome[];
}

/** Unknown slot id (route maps this to 404). */
export class MarketScanNotFoundError extends Error {
  constructor(message = "Scan slot not found") {
    super(message);
    this.name = "MarketScanNotFoundError";
  }
}

const PREDICTION_MODE = "Prediction Targets";
const MAX_TELEGRAM_CHARS = 3500;
const SYMBOL_LIMIT = 50;

/** Legacy Telegram Markdown specials (the bot sends parse_mode=Markdown). */
export function escapeMarkdown(text: string): string {
  return text.replace(/([_*[\]()~`\\])/g, "\\$1");
}

function uniqueSymbols(symbols: string[]): string[] {
  return [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))].slice(0, SYMBOL_LIMIT);
}

/** Prefer an item that can actually be published: target first, then confidence. */
function pickBest(current: ScanItemRow | undefined, next: ScanItemRow): ScanItemRow {
  if (!current) return next;
  const target = (i: ScanItemRow) => (i.targetPrice != null ? 1 : 0);
  if (target(next) !== target(current)) return target(next) > target(current) ? next : current;
  const ready = (i: ScanItemRow) => (i.predictionStatus === "ready" ? 1 : 0);
  if (ready(next) !== ready(current)) return ready(next) > ready(current) ? next : current;
  return (next.confidence ?? 0) > (current.confidence ?? 0) ? next : current;
}

/** One item per symbol (a symbol can appear in several categories). */
function bestBySymbol(items: ScanItemRow[]): Map<string, ScanItemRow> {
  const map = new Map<string, ScanItemRow>();
  for (const item of items) map.set(item.symbol, pickBest(map.get(item.symbol), item));
  return map;
}

function canPublish(item: ScanItemRow): boolean {
  return item.predictionStatus !== "unavailable" && item.targetPrice != null;
}

function money(value: number | null | undefined): string {
  return value == null ? "n/a" : `₹${value.toFixed(2)}`;
}

/** Bounded, Markdown-escaped Telegram message for one confirmed post. */
export function buildScanBroadcast(input: {
  slot: ScanSlotRow;
  reason: string;
  items: ScanItemRow[];
}): string {
  const header = `📊 Market Scan ${input.slot.tradingDate} ${input.slot.slot}\nReason: ${escapeMarkdown(input.reason)}`;
  const lines: string[] = [header, ""];
  let truncated = 0;

  for (let i = 0; i < input.items.length; i++) {
    const item = input.items[i];
    const line = `• ${escapeMarkdown(item.symbol)} ${item.recommendation ?? "HOLD"} · target ${money(item.targetPrice)} · SL ${money(item.stopLoss)}`;
    if (lines.join("\n").length + line.length + 1 > MAX_TELEGRAM_CHARS) {
      truncated = input.items.length - i;
      break;
    }
    lines.push(line);
  }
  if (truncated > 0) lines.push(`…and ${truncated} more`);

  return lines.join("\n");
}

type OrmClient = { orm: typeof db8.orm };

interface PublishInput {
  item: ScanItemRow;
  slot: ScanSlotRow;
  adminId: number | null;
}

function recommendationData({ item, slot, adminId }: PublishInput) {
  const analysis = [
    `Market scan ${slot.tradingDate} ${slot.slot}`,
    `category ${item.category}`,
    `prediction ${item.predictionStatus}`,
    `target ${money(item.targetPrice)}`,
    `SL ${money(item.stopLoss)}`,
  ].join(" · ");
  return {
    symbol: item.symbol,
    recommendation: item.recommendation ?? "HOLD",
    targetPrice: item.targetPrice != null ? item.targetPrice.toFixed(2) : null,
    analysis,
    isActive: true,
    createdBy: adminId,
  };
}

/** Find-then-write: StockRecommendation has no unique key on symbol. */
async function upsertActiveRecommendation(client: OrmClient, input: PublishInput): Promise<string> {
  const data = recommendationData(input);
  const existing = await client.orm.public.StockRecommendation.where({
    symbol: data.symbol,
    isActive: true,
  })
    .orderBy((r) => r.createdAt.desc())
    .first();

  if (existing) {
    await client.orm.public.StockRecommendation.where({ id: existing.id }).update(data);
    return existing.id;
  }
  const created = await client.orm.public.StockRecommendation.create(data);
  return created.id;
}

async function loadSlot(slotId: string): Promise<ScanSlotRow | null> {
  return (await db8.orm.public.MarketScanSlot.where({ id: slotId }).first()) as ScanSlotRow | null;
}

async function loadItems(slotId: string, symbols: string[]): Promise<ScanItemRow[]> {
  return (await db8.orm.public.MarketScanItem.where({ slotId })
    .where((r) => r.symbol.in(symbols))
    .all()) as unknown as ScanItemRow[];
}

function skipOutcomes(symbols: string[], message: string): SymbolOutcome[] {
  return symbols.map((symbol) => ({ symbol, status: "skipped", message }));
}

/**
 * Add the selected scan rows to the manual recommendations list
 * (active StockRecommendation rows). Idempotent per item via `added`.
 */
export async function addScanItemsToRecommendations(input: {
  slotId: string;
  symbols: string[];
  adminId: number | null;
  adminEmail?: string | null;
}): Promise<AddScanResult> {
  const slot = await loadSlot(input.slotId);
  if (!slot) throw new MarketScanNotFoundError();

  const symbols = uniqueSymbols(input.symbols);
  const bySymbol = bestBySymbol(await loadItems(slot.id, symbols));
  const outcomes: SymbolOutcome[] = [];
  const added: string[] = [];

  await db8.transaction(async (tx) => {
    for (const symbol of symbols) {
      const item = bySymbol.get(symbol);
      if (!item) {
        outcomes.push({ symbol, status: "skipped", message: "Not in this scan slot" });
        continue;
      }
      if (item.added) {
        outcomes.push({ symbol, status: "skipped", message: "Already added" });
        continue;
      }
      if (!canPublish(item)) {
        outcomes.push({ symbol, status: "skipped", message: "No prediction target" });
        continue;
      }
      const recommendationId = await upsertActiveRecommendation(tx, {
        item,
        slot,
        adminId: input.adminId,
      });
      added.push(symbol);
      outcomes.push({ symbol, status: "added", message: "Added to recommendations", recommendationId });
    }

    if (added.length > 0) {
      await tx.orm.public.MarketScanItem.where({ slotId: slot.id })
        .where((r) => r.symbol.in(added))
        .updateAll({ added: true });
    }
  });

  await createAuditLog({
    userId: input.adminId ?? undefined,
    action: "RECOMMENDATION_GENERATED",
    resource: "market_scan",
    resourceId: slot.id,
    metadata: { action: "add_to_recommendations", symbols: added },
  });

  return { outcomes };
}

/**
 * Publish the selected rows: StockRecommendation + ONE manual run for Today's
 * Picks + ONE Telegram broadcast. Already-posted rows are skipped.
 */
export async function postScanItems(input: {
  slotId: string;
  symbols: string[];
  reason: string;
  adminId: number | null;
  adminEmail?: string | null;
}): Promise<PostScanResult> {
  const slot = await loadSlot(input.slotId);
  if (!slot) throw new MarketScanNotFoundError();

  const reason = input.reason.trim();
  if (!reason) throw new Error("A reason is required");

  const symbols = uniqueSymbols(input.symbols);
  const bySymbol = bestBySymbol(await loadItems(slot.id, symbols));
  const outcomes: SymbolOutcome[] = [];
  const postable: ScanItemRow[] = [];

  // shortcut: two concurrent confirmed posts can both read posted=false; the
  // item flag only makes sequential retries safe, upgrade with a DB-level
  // claim (unique run key per slot) if concurrent admins become real.
  for (const symbol of symbols) {
    const item = bySymbol.get(symbol);
    if (!item) outcomes.push({ symbol, status: "skipped", message: "Not in this scan slot" });
    else if (item.posted) outcomes.push({ symbol, status: "skipped", message: "Already posted" });
    else if (!canPublish(item)) outcomes.push({ symbol, status: "skipped", message: "No prediction target" });
    else postable.push(item);
  }

  if (postable.length === 0) {
    return { runId: null, telegramSent: 0, outcomes };
  }

  const startedAt = Date.now();
  const postSymbols = postable.map((i) => i.symbol);

  const runId = await db8.transaction(async (tx) => {
    const recommendationIds = new Map<string, string>();
    for (const item of postable) {
      recommendationIds.set(
        item.symbol,
        await upsertActiveRecommendation(tx, { item, slot, adminId: input.adminId }),
      );
    }

    // Today's Picks (`getLatestRecommendations`) only surfaces runs with
    // `aiProcessed > 0`. These rows carry technical Prediction Targets, not AI
    // verdicts, so the counter mirrors the posted rows and `metadata.ai`
    // records the real provenance.
    const run = await tx.orm.public.DailyRecommendationRun.create({
      runDate: new Date(),
      status: "completed",
      triggeredBy: "admin_scan",
      totalScreeners: 0,
      successfulScreeners: 0,
      totalStocks: postable.length,
      uniqueStocks: postable.length,
      aiProcessed: postable.length,
      aiFailed: 0,
      executionTimeMs: Date.now() - startedAt,
      metadata: {
        source: "admin_scan",
        slotId: slot.id,
        slot: `${slot.tradingDate} ${slot.slot}`,
        reason,
        symbols: postSymbols,
        manual: true,
        ai: false,
      },
      completedAt: new Date(),
    });

    for (const item of postable) {
      await tx.orm.public.DailyRecommendationStock.create({
        runId: run.id,
        symbol: item.symbol,
        price: item.ltp ?? item.targetPrice ?? 0,
        change: null,
        changePercent: item.pChange,
        screenerAttribution: [`market_scan:${item.category}`, `prediction:${item.predictionStatus}`],
        screenerCount: 1,
        aiRecommendation: item.recommendation ?? "HOLD",
        confidence: item.confidence,
        targetPrice: item.targetPrice,
        stopLoss: item.stopLoss,
        timeHorizon: "short",
        analysisMode: item.analysisMode ?? PREDICTION_MODE,
        reasoning: `${reason} (market scan ${slot.tradingDate} ${slot.slot} · ${item.category})`,
        aiTokensUsed: 0,
        aiExecutionMs: 0,
        aiSuccess: false,
      });
    }

    await tx.orm.public.MarketScanItem.where({ slotId: slot.id })
      .where((r) => r.symbol.in(postSymbols))
      .updateAll({ posted: true });

    for (const [symbol, recommendationId] of recommendationIds) {
      outcomes.push({ symbol, status: "posted", message: "Posted", recommendationId });
    }
    return run.id;
  });

  let telegramSent = 0;
  try {
    const message = buildScanBroadcast({ slot, reason, items: postable });
    telegramSent = await broadcastToSubscribers("📊 Market Scan Picks", message, {
      prependTitle: false,
      notificationType: "market_scan_post",
      source: "market_scan_posting",
      triggeredBy: `admin:${input.adminEmail ?? input.adminId ?? "unknown"}`,
      metadata: { slotId: slot.id, runId, symbols: postSymbols },
    });
  } catch (e) {
    // Non-critical: the public surface is already written; the outbound ledger
    // records the failure and admins can resend from the notification console.
    logger.warn({
      msg: "[MarketScan] Telegram broadcast failed after post",
      runId,
      error: e instanceof Error ? e.message : String(e),
    });
  }

  await createAuditLog({
    userId: input.adminId ?? undefined,
    action: "RECOMMENDATION_BROADCAST",
    resource: "market_scan",
    resourceId: slot.id,
    metadata: {
      action: "post",
      runId,
      symbols: postSymbols,
      reason,
      telegramSent,
    },
  });

  logger.info({ msg: "[MarketScan] posted", runId, symbols: postSymbols.length, telegramSent });

  return { runId, telegramSent, outcomes };
}
