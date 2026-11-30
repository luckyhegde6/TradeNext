"use client";

import { useState, useMemo } from "react";
import RecommendationCard from "./RecommendationCard";
import {
  classifyStock,
  getCategoryMeta,
  isNifty50,
  isBluechip,
  isLargeCap,
  isMidCap,
  type StockCategory,
} from "@/lib/services/marketCapClassification";

interface Stock {
  symbol: string;
  price: number;
  change: number;
  changePercent: number;
  volume: number;
  screenerAttribution: string[];
  screenerCount: number;
  aiRecommendation: string;
  confidence: number;
  targetPrice: number;
  stopLoss: number;
  timeHorizon: string;
  reasoning: string;
  riskFactors: string[];
  analysisMode?: "AI Targets" | "Prediction Targets" | null;
  // Tracker status for highlighting
  trackerStatus?: string;
  entryPrice?: number;
  currentPrice?: number;
  createdAt?: string;
}

interface DailyPicksTabProps {
  stocks: Stock[];
  runDate: string | null;
  loading: boolean;
  /**
   * True when a NEWER run exists but failed with zero picks (AI unavailable,
   * v3.11.1) — the shown stocks are from the last good run.
   */
  aiUnavailable?: boolean;
  /** runDate of the newer failed run, for the notice text. */
  aiUnavailableDate?: string | null;
  /**
   * v3.49.0 (Spec 30): ISO timestamp of the next scheduled recommendations run,
   * or null when unknown. Shown in the staleness banner.
   */
  nextRunAt?: string | null;
  /**
   * v3.49.0 (Spec 30): true when the newest successful run is older than the
   * staleness window (default 48h) — e.g. a Friday run viewed on Sunday. Renders
   * a NEUTRAL banner (not an error): the weekday-only schedule is intentional.
   */
  isStale?: boolean;
}

type SortKey = "screener" | "volume" | "price" | "confidence" | "marketCap" | "createdAt";
type CapFilter = "all" | "nifty50" | "bluechip" | "large_cap" | "mid_cap";

const PAGE_SIZE = 20;

const sortOptions: { id: SortKey; label: string }[] = [
  { id: "createdAt", label: "Newest" },
  { id: "screener", label: "Screener Score" },
  { id: "marketCap", label: "Market Cap" },
  { id: "volume", label: "Volume" },
  { id: "price", label: "Price" },
  { id: "confidence", label: "Confidence" },
];

const capFilters: { id: CapFilter; label: string; icon?: string }[] = [
  { id: "all", label: "All" },
  { id: "nifty50", label: "NIFTY 50", icon: "⭐" },
  { id: "bluechip", label: "Bluechip", icon: "💎" },
  { id: "large_cap", label: "Large Cap", icon: "🏛" },
  { id: "mid_cap", label: "Mid Cap", icon: "📊" },
];

export default function DailyPicksTab({
  stocks,
  runDate,
  loading,
  aiUnavailable = false,
  aiUnavailableDate = null,
  nextRunAt = null,
  isStale = false,
}: DailyPicksTabProps) {
  // ─── State ─────────────────────────────────────────────────────────
  const [recFilter, setRecFilter] = useState<string>("all");
  const [now] = useState(() => Date.now());
  const [timeFilter, setTimeFilter] = useState<string>("all");
  const [sortBy, setSortBy] = useState<SortKey>("createdAt");
  const [capFilter, setCapFilter] = useState<CapFilter>("all");
  const [highlightCaps, setHighlightCaps] = useState(true);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [showHolds, setShowHolds] = useState(false);

  // ─── Separate actionable (BUY/SELL) from HOLDs ─────────────────────
  const { actionableStocks, holdStocks } = useMemo(() => {
    const actionable = stocks.filter((s) => s.aiRecommendation !== "HOLD");
    const holds = stocks.filter((s) => s.aiRecommendation === "HOLD");
    return { actionableStocks: actionable, holdStocks: holds };
  }, [stocks]);

  // ─── Filter + Sort (for actionable stocks) ─────────────────────────
  const processedStocks = useMemo(() => {
    let result = [...actionableStocks];

    // 1. Recommendation filter (BUY/SELL only — HOLDs are in separate section)
    if (recFilter !== "all") {
      result = result.filter((s) => s.aiRecommendation === recFilter);
    }

    // 2. Time horizon filter
    if (timeFilter !== "all") {
      result = result.filter((s) => s.timeHorizon === timeFilter);
    }

    // 3. Market cap filter
    if (capFilter === "nifty50") {
      result = result.filter((s) => isNifty50(s.symbol));
    } else if (capFilter === "bluechip") {
      result = result.filter((s) => isBluechip(s.symbol));
    } else if (capFilter === "large_cap") {
      result = result.filter((s) => isLargeCap(s.symbol));
    } else if (capFilter === "mid_cap") {
      result = result.filter((s) => isMidCap(s.symbol));
    }

    // 4. Sort
    result.sort((a, b) => {
      // If highlight caps is on, primary sort by category
      if (highlightCaps && capFilter === "all") {
        const catA = getCategoryMeta(classifyStock(a.symbol));
        const catB = getCategoryMeta(classifyStock(b.symbol));
        if (catA.sortPriority !== catB.sortPriority) {
          return catA.sortPriority - catB.sortPriority;
        }
      }

      // Secondary sort by selected criterion
      switch (sortBy) {
        case "createdAt":
          // Newest-first; tie-break on screener count (same-run picks share createdAt)
          return (
            (new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()) ||
            (Number(b.screenerCount) || 0) - (Number(a.screenerCount) || 0)
          );
        case "marketCap": {
          // Sort by category priority: NIFTY50 > Bluechip > LargeCap > MidCap > other
          const catA = getCategoryMeta(classifyStock(a.symbol));
          const catB = getCategoryMeta(classifyStock(b.symbol));
          return catA.sortPriority - catB.sortPriority || (Number(b.screenerCount) || 0) - (Number(a.screenerCount) || 0);
        }
        case "volume":
          return (Number(b.volume) || 0) - (Number(a.volume) || 0);
        case "price":
          return (Number(b.price) || 0) - (Number(a.price) || 0);
        case "confidence":
          return (Number(b.confidence) || 0) - (Number(a.confidence) || 0);
        case "screener":
        default:
          return (Number(b.screenerCount) || 0) - (Number(a.screenerCount) || 0);
      }
    });

    return result;
  }, [actionableStocks, recFilter, timeFilter, sortBy, capFilter, highlightCaps]);

  const visibleStocks = processedStocks.slice(0, visibleCount);
  const hasMore = visibleCount < processedStocks.length;

  // ─── Stats ─────────────────────────────────────────────────────────
  const stats = useMemo(() => {
    const nifty50Count = actionableStocks.filter((s) => isNifty50(s.symbol)).length;
    const bluechipCount = actionableStocks.filter((s) => isBluechip(s.symbol)).length;
    const largeCapCount = actionableStocks.filter((s) => isLargeCap(s.symbol)).length;
    const midCapCount = actionableStocks.filter((s) => isMidCap(s.symbol)).length;
    return { nifty50Count, bluechipCount, largeCapCount, midCapCount };
  }, [actionableStocks]);

  // ─── Loading ───────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="space-y-4">
        {[1, 2, 3].map((i) => (
          <div key={i} className="bg-gray-800/50 rounded-xl p-5 animate-pulse">
            <div className="h-6 bg-gray-700 rounded w-1/4 mb-3" />
            <div className="h-8 bg-gray-700 rounded w-1/3 mb-3" />
            <div className="grid grid-cols-3 gap-2">
              <div className="h-12 bg-gray-700 rounded" />
              <div className="h-12 bg-gray-700 rounded" />
              <div className="h-12 bg-gray-700 rounded" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  // v3.49.0 (Spec 30): neutral staleness banner. The weekday-only schedule is
  // intentional (NSE is closed on weekends), so this is informational, not an
  // error — violet (not the amber AI-unavailable notice). Uses the last
  // SUCCESSFUL run date (runDate), never the failed-run date (pairs with Spec 29).
  const staleBanner = isStale ? (
    <div
      className="mb-4 rounded-lg border border-violet-500/30 bg-violet-500/10 px-4 py-3 text-xs text-violet-300"
      data-testid="stale-banner"
    >
      {runDate
        ? `Last successful run ${new Date(runDate).toLocaleDateString("en-IN")} — next run ${
            nextRunAt ? new Date(nextRunAt).toLocaleString("en-IN") : "scheduled"
          } (Mon–Fri, 10:00 IST)`
        : `No successful run yet — next run ${
            nextRunAt ? new Date(nextRunAt).toLocaleString("en-IN") : "scheduled"
          } (Mon–Fri, 10:00 IST)`}
    </div>
  ) : null;

  // ─── Empty ─────────────────────────────────────────────────────────
  if (stocks.length === 0) {
    return (
      <div>
        {staleBanner}
        <div className="text-center py-12">
          <div className="text-4xl mb-3">📊</div>
          <h3 className="text-lg font-medium text-gray-300">No recommendations yet</h3>
          <p className="text-sm text-gray-500 mt-1">Next scan at 10:00 AM IST tomorrow</p>
        </div>
      </div>
    );
  }

  // ─── Render ────────────────────────────────────────────────────────
  return (
    <div>
      {staleBanner}

      {/* AI-unavailable notice: a newer run failed with no picks, the list
          below is the last good run (v3.11.1 — no synthetic all-HOLD rows). */}
      {aiUnavailable && runDate && (
        <div className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-300" data-testid="ai-unavailable-notice">
          ⚠️ AI analysis unavailable{aiUnavailableDate ? ` on ${new Date(aiUnavailableDate).toLocaleDateString("en-IN")}` : ""} —
          showing picks from {new Date(runDate).toLocaleDateString("en-IN")}
        </div>
      )}

      {/* Run info */}
      {runDate && (
        <div className="text-xs text-gray-500 mb-4">
          Last updated: {new Date(runDate).toLocaleString("en-IN")} &bull;{" "}
          <span className="text-emerald-400">{actionableStocks.length} Buy/Sell</span>
          {holdStocks.length > 0 && (
            <> &bull; <span className="text-gray-400">{holdStocks.length} Hold</span></>
          )}
          {actionableStocks.length > 0 && <> &bull; showing {processedStocks.length} after filters</>}
        </div>
      )}

      {/* All-HOLD runs are not an error: explain why the grid is empty and put
          the HOLD list one click away instead of a hidden collapsed footer. */}
      {stocks.length > 0 && actionableStocks.length === 0 && (
        <div
          className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200"
          data-testid="no-actionable-notice"
        >
          <p className="font-medium">No actionable BUY/SELL picks in this run</p>
          <p className="mt-1 text-amber-200/80">
            All {holdStocks.length} analysed stocks were marked HOLD. HOLDs are kept for History &amp;
            Performance — they are not trade suggestions.
          </p>
          <button
            type="button"
            onClick={() => setShowHolds(true)}
            className="mt-2 rounded border border-amber-400/40 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-400/10"
          >
            View HOLDs ({holdStocks.length})
          </button>
        </div>
      )}

      {/* ── Row 1: Recommendation + Time Horizon Filters ───────────── */}
      <div className="flex flex-wrap gap-2 mb-3">
        {[
          { id: "all", label: "All" },
          { id: "BUY", label: "Buy" },
          { id: "SELL", label: "Sell" },
        ].map((f) => (
          <button
            key={f.id}
            onClick={() => setRecFilter(f.id)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all ${
              recFilter === f.id
                ? "bg-blue-500/20 text-blue-300 border border-blue-500/30"
                : "bg-gray-800 text-gray-400 border border-gray-700 hover:border-gray-600"
            }`}
          >
            {f.label}
          </button>
        ))}

        <span className="w-px bg-gray-700 mx-1" />

        {[
          { id: "all", label: "Any Term" },
          { id: "short", label: "Short" },
          { id: "medium", label: "Medium" },
          { id: "long", label: "Long" },
        ].map((f) => (
          <button
            key={f.id}
            onClick={() => setTimeFilter(f.id)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all ${
              timeFilter === f.id
                ? "bg-purple-500/20 text-purple-300 border border-purple-500/30"
                : "bg-gray-800 text-gray-400 border border-gray-700 hover:border-gray-600"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {/* ── Row 2: Market Cap Filters + Stats ──────────────────────── */}
      <div className="flex flex-wrap items-center gap-2 mb-3">
        {capFilters.map((f) => {
          const count =
            f.id === "nifty50"
              ? stats.nifty50Count
              : f.id === "bluechip"
                ? stats.bluechipCount
                : f.id === "large_cap"
                  ? stats.largeCapCount
                  : f.id === "mid_cap"
                    ? stats.midCapCount
                    : actionableStocks.length;
          return (
            <button
              key={f.id}
              onClick={() => setCapFilter(f.id)}
              className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all ${
                capFilter === f.id
                  ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                  : "bg-gray-800 text-gray-400 border border-gray-700 hover:border-gray-600"
              }`}
            >
              {f.icon && `${f.icon} `}
              {f.label}
              {f.id !== "all" && (
                <span className="ml-1 text-[10px] opacity-60">({count})</span>
              )}
            </button>
          );
        })}

        <span className="w-px bg-gray-700 mx-1" />

        {/* Highlight toggle */}
        <label className="flex items-center gap-1.5 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={highlightCaps}
            onChange={(e) => setHighlightCaps(e.target.checked)}
            className="w-3.5 h-3.5 rounded border-gray-600 bg-gray-800 text-emerald-500 focus:ring-emerald-500/30"
          />
          <span className="text-xs text-gray-400">Large &amp; Mid Cap top</span>
        </label>
      </div>

      {/* ── Row 3: Sort + Count ────────────────────────────────────── */}
      <div className="flex items-center gap-3 mb-4">
        <span className="text-xs text-gray-500">Sort by:</span>
        {sortOptions.map((opt) => (
          <button
            key={opt.id}
            onClick={() => setSortBy(opt.id)}
            className={`px-2.5 py-1 rounded text-xs font-medium transition-all ${
              sortBy === opt.id
                ? "bg-gray-700 text-white"
                : "text-gray-500 hover:text-gray-300"
            }`}
          >
            {opt.label}
          </button>
        ))}

        <span className="ml-auto text-xs text-gray-500">
          Showing {visibleStocks.length} of {processedStocks.length}
        </span>
      </div>

      {/* ── Cards Grid ─────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {visibleStocks.map((stock) => {
          const category = classifyStock(stock.symbol);
          const catMeta = getCategoryMeta(category);
          const showBadge = highlightCaps && capFilter === "all" && category !== "other";

          // Tracker status styling
          const trackerBadge = stock.trackerStatus && stock.trackerStatus !== "active"
            ? {
                target_achieved: { bg: "bg-emerald-500/20", text: "text-emerald-300", label: "🎯 TARGET" },
                stop_loss_hit: { bg: "bg-red-500/20", text: "text-red-300", label: "🛑 SL HIT" },
                expired: { bg: "bg-gray-600/20", text: "text-gray-400", label: "⏰ EXPIRED" },
              }[stock.trackerStatus as "target_achieved" | "stop_loss_hit" | "expired"]
            : null;

          // Days since recommendation
          const daysSince = stock.createdAt
            ? Math.floor((now - new Date(stock.createdAt).getTime()) / (1000 * 60 * 60 * 24))
            : null;

          return (
            <div key={stock.symbol} className="relative">
              {/* Category badge */}
              {showBadge && (
                <div
                  className={`absolute -top-2 -right-2 z-10 px-2 py-0.5 rounded-full text-[10px] font-bold border ${catMeta.bgColor} ${catMeta.textColor} ${catMeta.borderColor}`}
                >
                  {catMeta.label}
                </div>
              )}
              {/* Tracker status badge */}
              {trackerBadge && (
                <div className={`absolute -top-2 left-2 z-10 px-2 py-0.5 rounded-full text-[10px] font-bold ${trackerBadge.bg} ${trackerBadge.text}`}>
                  {trackerBadge.label}
                </div>
              )}
              <RecommendationCard {...stock} analysisMode={stock.analysisMode ?? null} />
              {/* Date stamp */}
              {daysSince !== null && (
                <div className="text-[10px] text-gray-500 mt-1 px-1">
                  {daysSince === 0 ? "Today" : daysSince === 1 ? "Yesterday" : `${daysSince}d ago`}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* ── Load More ──────────────────────────────────────────────── */}
      {hasMore && (
        <div className="mt-6 text-center">
          <button
            onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
            className="px-6 py-2.5 bg-gray-800 hover:bg-gray-700 text-gray-300 text-sm font-medium rounded-lg border border-gray-700 hover:border-gray-600 transition-all"
          >
            Load More ({processedStocks.length - visibleCount} remaining)
          </button>
        </div>
      )}

      {/* ── All Shown ──────────────────────────────────────────────── */}
      {!hasMore && processedStocks.length > PAGE_SIZE && (
        <div className="mt-6 text-center text-xs text-gray-500">
          All {processedStocks.length} stocks shown
        </div>
      )}

      {/* ── HOLDs Section (collapsible) ───────────────────────────── */}
      {holdStocks.length > 0 && (
        <div className="mt-6 border-t border-gray-800 pt-4">
          <button
            onClick={() => setShowHolds(!showHolds)}
            className="flex items-center gap-2 text-sm font-medium text-gray-400 hover:text-gray-300 transition-colors"
          >
            <span className={`transition-transform ${showHolds ? "rotate-90" : ""}`}>▶</span>
            <span>HOLDs ({holdStocks.length})</span>
            <span className="text-xs text-gray-600">— stored in History &amp; Performance</span>
          </button>

          {showHolds && (
            <div className="mt-3 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {holdStocks.map((stock) => (
                <div key={stock.symbol} className="relative opacity-75">
                  <RecommendationCard {...stock} analysisMode={stock.analysisMode ?? null} />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
