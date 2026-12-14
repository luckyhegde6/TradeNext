/**
 * Telegram broadcast message builders for the daily recommendations run
 * and the swing trading signals pipeline.
 *
 * Daily picks: actionable picks ONLY (BUY/SELL). HOLDs are never listed as
 * suggestions — an all-HOLD day sends a short notice instead.
 *
 * Swing picks: LONG/SHORT with targets and stop-losses.
 *
 * AI unavailable notice: sent when the pipeline completes but AI failed on
 * every stock — subscribers still get a daily heartbeat so they know the
 * system is operating.
 *
 * Pure functions (no imports, no IO) so they are trivially testable.
 */

export interface BroadcastStock {
  symbol: string;
  price: number;
  aiRecommendation: {
    recommendation: "BUY" | "HOLD" | "SELL";
    confidence: number;
    targetPrice: number;
    stopLoss: number;
  };
  /** Screener confluence tags that flagged this stock (fallback/AI-down ranking signal). */
  screenerNames?: string[];
  /** Spec 43: per-stock target provenance. */
  analysisMode?: "AI Targets" | "Prediction Targets" | null;
}

/** Options for the daily recommendations broadcast builder. */
export interface RecommendationBroadcastOptions {
  /**
   * True when the AI provider was unavailable and the picks being broadcast are
   * fallback / screener-backed (AI-down path). In this mode the builder emits
   * actionable BUY/SELL picks backed by screener confluence + fallback technical
   * levels instead of falling straight through to the all-HOLD notice.
   */
  aiDown?: boolean;
}

/** Minimal stock shape for the swing broadcast (subset of SwingStock). */
export interface SwingBroadcastStock {
  symbol: string;
  price: number;
  analysis?: {
    direction?: "LONG" | "SHORT" | "OBSERVE";
    action?: "LONG" | "SHORT" | "OBSERVE";
    confidence: number;
    targetPrice?: number;
    stopLoss?: number;
    reasoning?: string;
    logic?: string;
    /** Spec 43: per-stock target provenance. */
    analysisMode?: "AI Targets" | "Prediction Targets" | null;
  } | null;
  /** Spec 43: per-stock target provenance (mirrors analysis.analysisMode). */
  analysisMode?: "AI Targets" | "Prediction Targets" | null;
}

export const MAX_BROADCAST_PICKS = 8;
export const MAX_SWING_BROADCAST_PICKS = 10;

const REC_ICONS: Record<string, string> = { BUY: "🟢", SELL: "🔴", HOLD: "⚪" };
const SWING_ICONS: Record<string, string> = { LONG: "📈", SHORT: "📉", OBSERVE: "👀" };

function defaultDateLabel(): string {
  return new Date().toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/**
 * Build a notice for subscribers when AI analysis was entirely unavailable.
 * Sent instead of the normal broadcast so subscribers know the system is
 * working but the AI provider was down.
 */
export function buildAiUnavailableNotice(
  dateLabel: string = defaultDateLabel(),
): string {
  // v3.52.0: the header carries the 🔔 that `broadcastToSubscribers` used to
  // prepend. Callers pass `{ prependTitle: false }` so subscribers see ONE
  // header instead of `🔔 ⚠️ AI Unavailable` + `⚠️ AI Analysis Unavailable — …`.
  return (
    `🔔 ⚠️ *AI Analysis Unavailable — ${dateLabel}*\n\n` +
    `The AI provider could not complete analysis today. No daily picks generated.\n\n` +
    `The system is operating normally — next scan at 10:00 AM IST tomorrow.\n` +
    `View TradeNext → /recommendations`
  );
}

/**
 * Build the Telegram broadcast message for a daily recommendations run.
 * @param stocks All analyzed stocks from the run (BUY/SELL/HOLD).
 * @param dateLabel Optional fixed date label (tests pass one for determinism).
 * @param opts Optional flags (v3.36 / Spec 36) — `aiDown` marks an AI-unavailable
 *   run whose verdicts are fallback/screener-backed, in which case actionable
 *   BUY/SELL picks are emitted instead of a flat all-HOLD notice.
 */
export function buildRecommendationBroadcast(
  stocks: BroadcastStock[],
  dateLabel: string = defaultDateLabel(),
  opts: RecommendationBroadcastOptions = {},
): string {
  const { aiDown = false } = opts;

  const actionable = stocks.filter(
    (r) => r.aiRecommendation.recommendation === "BUY" || r.aiRecommendation.recommendation === "SELL",
  );
  const nonHold = stocks.filter((r) => r.aiRecommendation.recommendation !== "HOLD");
  // AI-down: actionable picks should be screener-backed (fallback technical levels)
  // rather than an unconditional all-HOLD notice. Same BUY/SELL-only contract.
  const picks = aiDown
    ? [...actionable]
        .sort((a, b) => (b.screenerNames?.length ?? 0) - (a.screenerNames?.length ?? 0))
        .slice(0, MAX_BROADCAST_PICKS)
    : nonHold;

  // All-HOLD day: notice only — no HOLD suggestions.
  if (picks.length === 0) {
    const count = stocks.length;
    return (
      `🔔 📈 *Daily Recommendations — ${dateLabel}*\n\n` +
      `No BUY/SELL picks today — all ${count} analyzed stock${count === 1 ? "" : "s"} rated HOLD.\n\n` +
      `View the full analysis on TradeNext → /recommendations`
    );
  }

  const topStocks = picks.slice(0, MAX_BROADCAST_PICKS);
  const lines = topStocks.map((r) => {
    const icon = REC_ICONS[r.aiRecommendation.recommendation] || "⚪";
    const conf = `${Number((r.aiRecommendation.confidence ?? 0).toFixed(1))}%`;
    const price = r.price ? `₹${r.price.toFixed(2)}` : "";
    const target = r.aiRecommendation.targetPrice
      ? `Tgt ₹${r.aiRecommendation.targetPrice.toFixed(2)}`
      : "";
    const sl = r.aiRecommendation.stopLoss
      ? `SL ₹${r.aiRecommendation.stopLoss.toFixed(2)}`
      : "";
    const mode = r.analysisMode ? r.analysisMode : "";
    const details = [price, target, sl, conf, mode].filter(Boolean).join(" | ");
    return `${icon} *${r.symbol}* — ${r.aiRecommendation.recommendation}\n  ${details}`;
  });

  const buyCount = picks.filter((r) => r.aiRecommendation.recommendation === "BUY").length;
  const sellCount = picks.length - buyCount;

  let text = `🔔 📈 *Daily Recommendations — ${dateLabel}*\n\n${lines.join("\n\n")}`;
  text +=
    `\n\n_🟢 ${buyCount} BUY · 🔴 ${sellCount} SELL` +
    (stocks.length - picks.length > 0 ? ` · ⚪ ${stocks.length - picks.length} HOLD not shown` : "") +
    ` — view all on TradeNext → /recommendations_`;

  if (text.length > 4000) {
    text = text.slice(0, 4000 - "\n\n*(truncated)*".length) + "\n\n*(truncated)*";
  }
  return text;
}

/**
 * v3.52.0: honest notice for a swing job that ended in `failed`.
 *
 * A failed job has NO AI verdicts, so `buildSwingBroadcast` would render its
 * no-signals branch ("No actionable swing signals today") — misleading when the
 * truth is "the AI never ran". Subscribers get the real reason instead.
 */
export function buildSwingUnavailableNotice(
  dateLabel: string = defaultDateLabel(),
  error?: string | null,
): string {
  const reason = error ? `\n\n_Reason: ${error}_` : "";
  return (
    `🔔 ⚠️ *Swing Analysis Unavailable — ${dateLabel}*\n\n` +
    `The AI could not complete swing analysis, so no targets were generated.${reason}\n\n` +
    `The screener feed is still available on TradeNext → /recommendations`
  );
}

/**
 * Build the Telegram broadcast message for swing trading signals.
 * @param stocks Swing stocks with optional AI analysis.
 * @param dateLabel Optional fixed date label (tests pass one for determinism).
 */
export function buildSwingBroadcast(
  stocks: SwingBroadcastStock[],
  dateLabel: string = defaultDateLabel(),
): string {
  // Only broadcast stocks with AI analysis (LONG/SHORT). OBSERVE is non-actionable.
  // analysis can be null (SwingStock shape) — filter those out too.
  // SwingAnalysis uses `action`; SwingBroadcastStock uses `direction` — handle both.
  const getDir = (a: NonNullable<SwingBroadcastStock["analysis"]>) => (a.direction ?? a.action) as string | undefined;
  const actionable = stocks.filter(
    (s) => {
      const dir = s.analysis != null ? getDir(s.analysis) : undefined;
      return dir === "LONG" || dir === "SHORT";
    },
  );

  if (actionable.length === 0) {
    return (
      `🔔 🌊 *Swing Signals — ${dateLabel}*\n\n` +
      `No actionable swing signals today — ${stocks.length} stock${stocks.length === 1 ? "" : "s"} scanned.\n\n` +
      `View the full analysis on TradeNext → /recommendations`
    );
  }

  const topStocks = actionable.slice(0, MAX_SWING_BROADCAST_PICKS);
  const lines = topStocks.map((s) => {
    const a = s.analysis!;
    const dir = getDir(a) ?? "OBSERVE";
    const icon = SWING_ICONS[dir] || "👀";
    const conf = `${Number((a.confidence ?? 0).toFixed(1))}%`;
    const price = s.price ? `₹${s.price.toFixed(2)}` : "";
    const target = a.targetPrice ? `Tgt ₹${a.targetPrice.toFixed(2)}` : "";
    const sl = a.stopLoss ? `SL ₹${a.stopLoss.toFixed(2)}` : "";
    const mode = a.analysisMode ?? s.analysisMode ?? "";
    const details = [price, target, sl, conf, mode].filter(Boolean).join(" | ");
    return `${icon} *${s.symbol}* — ${dir}\n  ${details}`;
  });

  const longCount = actionable.filter((s) => getDir(s.analysis!) === "LONG").length;
  const shortCount = actionable.length - longCount;

  let text = `🔔 🌊 *Swing Signals — ${dateLabel}*\n\n${lines.join("\n\n")}`;
  text +=
    `\n\n_📈 ${longCount} LONG · 📉 ${shortCount} SHORT` +
    ` — view all on TradeNext → /recommendations_`;

  if (text.length > 4000) {
    text = text.slice(0, 4000 - "\n\n*(truncated)*".length) + "\n\n*(truncated)*";
  }
  return text;
}
