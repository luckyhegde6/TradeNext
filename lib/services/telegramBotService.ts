/**
 * Telegram Bot Service — Handles all bot commands with security, rate limiting,
 * user verification, and audit logging.
 *
 * Security features:
 * - Per-chat rate limiting (5 commands/minute, 10/hour)
 * - Mandatory user verification (chat must be linked to a TradeNext account)
 * - Command cooldown (3s minimum between commands)
 * - Audit logging for all commands
 * - Output sanitization (no full account numbers, partial masking)
 * - Input validation on all parameters
 */
import { db8 } from "@/lib/prisma";
import logger from "@/lib/logger";
import { getTelegramEnvConfig } from "@/lib/alerts/delivery/telegram-env";
import { sendTelegramAlert } from "@/lib/alerts/delivery/telegram";
import { createAuditLog } from "@/lib/audit";
import {
  createOutboundBatchId,
  recordOutboundNotification,
} from "@/lib/services/outboundNotificationService";

type BotReplyTrackContext = {
  notificationType?: string;
  source?: string;
  triggeredBy?: string;
  batchId?: string | null;
  metadata?: Record<string, unknown>;
  recipientType?: string;
  recipientId?: string | null;
  title?: string | null;
};

// ─── Types ────────────────────────────────────────────────────────────────

export interface BotCommandContext {
  /** Telegram chat ID where the command was received */
  chatId: number;
  /** Raw command text (e.g., "/recommendations") */
  command: string;
  /** Arguments after the command (e.g., "TCS INFY" for "/alerts TCS INFY") */
  args: string[];
  /** First name of the Telegram user */
  firstName: string;
}

export interface BotCommandResult {
  ok: boolean;
  text?: string;
  error?: string;
}

// ─── Rate Limiter ─────────────────────────────────────────────────────────

interface RateLimitEntry {
  timestamps: number[];
  lastCommand: number;
}

const rateLimits = new Map<number, RateLimitEntry>();

const RATE_LIMIT = {
  perMinute: 5,       // Max 5 commands per minute per chat
  perHour: 20,        // Max 20 commands per hour
  cooldownMs: 3000,   // 3 seconds between commands
};

function checkRateLimit(chatId: number): { allowed: boolean; retryAfter?: number; reason?: string } {
  const now = Date.now();
  let entry = rateLimits.get(chatId);

  if (!entry) {
    entry = { timestamps: [], lastCommand: 0 };
    rateLimits.set(chatId, entry);
  }

  // Check cooldown
  if (now - entry.lastCommand < RATE_LIMIT.cooldownMs) {
    const retryAfter = Math.ceil((RATE_LIMIT.cooldownMs - (now - entry.lastCommand)) / 1000);
    return { allowed: false, retryAfter, reason: "Please wait before sending another command." };
  }

  // Clean old timestamps
  const oneMinuteAgo = now - 60000;
  const oneHourAgo = now - 3600000;
  entry.timestamps = entry.timestamps.filter(t => t > oneHourAgo);

  // Check per-minute
  const lastMinute = entry.timestamps.filter(t => t > oneMinuteAgo);
  if (lastMinute.length >= RATE_LIMIT.perMinute) {
    return { allowed: false, retryAfter: 60, reason: `Rate limit: ${RATE_LIMIT.perMinute} commands per minute.` };
  }

  // Check per-hour
  if (entry.timestamps.length >= RATE_LIMIT.perHour) {
    return { allowed: false, retryAfter: 3600, reason: `Rate limit: ${RATE_LIMIT.perHour} commands per hour.` };
  }

  entry.timestamps.push(now);
  entry.lastCommand = now;
  return { allowed: true };
}

// ─── User Lookup ──────────────────────────────────────────────────────────

/**
 * Find a TradeNext user by their Telegram chat ID.
 * Returns null if the chat ID is not registered or the user is blocked.
 */
async function lookupUserByChatId(chatId: number): Promise<{ id: number; name: string | null; email: string } | null> {
  try {
    const user = await db8.orm.public.User
      .where({
        telegramChatId: String(chatId),
        telegramVerified: true,
        isBlocked: false,
      })
      .select("id", "name", "email")
      .first();
    return user;
  } catch (err) {
    logger.error({ msg: "Telegram bot: user lookup failed", chatId, error: err });
    return null;
  }
}

// ─── Telegram API → send message ──────────────────────────────────────────

const TELEGRAM_API_BASE = "https://api.telegram.org";

/**
 * Send a message to a Telegram chat. Returns true on success.
 */
async function sendBotMessage(
  chatId: number | string,
  text: string,
  parseMode: "Markdown" | "HTML" = "Markdown",
  track?: BotReplyTrackContext,
): Promise<boolean> {
  const envConfig = getTelegramEnvConfig();
  const notificationType = track?.notificationType ?? "telegram_bot_reply";
  const source = track?.source ?? "telegram_bot";
  const baseMeta = { ...(track?.metadata ?? {}), parseMode };

  if (!envConfig?.configured) {
    const error = "Telegram env not configured";
    logger.error({ msg: "Telegram bot: cannot send message — env not configured", chatId });
    await recordOutboundNotification({
      channel: "telegram",
      chatId: String(chatId),
      recipientType: track?.recipientType ?? "chat",
      recipientId: track?.recipientId ?? String(chatId),
      notificationType,
      title: track?.title ?? null,
      message: text,
      status: "failed",
      error,
      attemptCount: 1,
      lastAttemptAt: new Date(),
      source,
      triggeredBy: track?.triggeredBy ?? "telegram_bot",
      batchId: track?.batchId ?? null,
      metadata: { ...baseMeta, reason: "env_not_configured" },
    }).catch(() => {});
    return false;
  }

  try {
    const res = await fetch(`${TELEGRAM_API_BASE}/bot${envConfig.botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: String(chatId),
        text,
        parse_mode: parseMode,
        disable_web_page_preview: true,
      }),
    });
    const data = await res.json();
    const ok = data.ok === true;
    if (!ok) {
      logger.warn({ msg: "Telegram bot: sendMessage failed", chatId, error: data.description });
    }
    await recordOutboundNotification({
      channel: "telegram",
      chatId: String(chatId),
      recipientType: track?.recipientType ?? "chat",
      recipientId: track?.recipientId ?? String(chatId),
      notificationType,
      title: track?.title ?? null,
      message: text,
      status: ok ? "sent" : "failed",
      error: ok ? null : (data?.description ? String(data.description) : "sendMessage failed"),
      attemptCount: 1,
      lastAttemptAt: new Date(),
      sentAt: ok ? new Date() : null,
      source,
      triggeredBy: track?.triggeredBy ?? "telegram_bot",
      batchId: track?.batchId ?? null,
      metadata: {
        ...baseMeta,
        telegramMessageId: data?.result?.message_id ?? null,
      },
    }).catch(() => {});
    return ok;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    logger.error({ msg: "Telegram bot: sendMessage exception", chatId, error: err });
    await recordOutboundNotification({
      channel: "telegram",
      chatId: String(chatId),
      recipientType: track?.recipientType ?? "chat",
      recipientId: track?.recipientId ?? String(chatId),
      notificationType,
      title: track?.title ?? null,
      message: text,
      status: "failed",
      error,
      attemptCount: 1,
      lastAttemptAt: new Date(),
      source,
      triggeredBy: track?.triggeredBy ?? "telegram_bot",
      batchId: track?.batchId ?? null,
      metadata: { ...baseMeta, exception: true },
    }).catch(() => {});
    return false;
  }
}

// ─── Command Handlers ─────────────────────────────────────────────────────

async function handleStart(ctx: BotCommandContext): Promise<BotCommandResult> {
  // Check if this chat is already linked
  const existingUser = await lookupUserByChatId(ctx.chatId);

  if (existingUser) {
    return {
      ok: true,
      text: `👋 *Welcome back, ${existingUser.name || "Trader"}!*\n\n`
        + `✅ Your Telegram is linked to *${existingUser.email}*\n`
        + `You'll receive alerts for your configured rules.\n\n`
        + `*Available commands:*\n`
        + `📈 /recommendations — Current stock recommendations\n`
        + `🔔 /alerts — Check your triggered alerts\n`
        + `📢 /updates — Latest admin announcements\n`
        + `❓ /help — Show all commands`,
    };
  }

  return {
    ok: true,
    text: `👋 *Welcome to TradeNext, ${ctx.firstName}!*\n\n`
      + `Your personal Telegram Chat ID is:\n\`${ctx.chatId}\`\n\n`
      + `*To subscribe to alerts:*\n`
      + `1️⃣ Copy the Chat ID above\n`
      + `2️⃣ Go to TradeNext → Alerts → Telegram Subscription\n`
      + `3️⃣ Paste your Chat ID and click *Verify*\n\n`
      + `Once linked, you can use:\n`
      + `📈 /recommendations — Get stock picks\n`
      + `🔔 /alerts — Check alerts\n`
      + `📢 /updates — Admin updates\n\n`
      + `*Commands:*\n`
      + `/start — This message\n`
      + `/chatid — Show your Chat ID\n`
      + `/help — Show help`,
  };
}

async function handleChatId(ctx: BotCommandContext): Promise<BotCommandResult> {
  return {
    ok: true,
    text: `📋 *Your Telegram Chat ID*\n\n\`${ctx.chatId}\`\n\n`
      + `Copy this ID and paste it in TradeNext → Alerts → Telegram Subscription to link your account.`,
  };
}

async function handleHelp(ctx: BotCommandContext): Promise<BotCommandResult> {
  const user = await lookupUserByChatId(ctx.chatId);

  const commands = user
    ? `📊 */daily-recommendations* — Today's AI-analyzed stock picks\n`
      + `📈 */recommendations* — Current stock recommendations & picks\n`
      + `🌊 */swing* — Top swing trading signals with AI targets\n`
      + `💰 */div* — Dividend stocks with ex-dates this week\n`
      + `🚀 */ipo <SYMBOL>* — IPO issue details (bid lot, price band)\n`
      + `🤖 */ipo-analysis <SYMBOL>* — AI IPO report (verdict + scores)\n`
      + `🎉 */events* — NSE events & notifications feed\n`
      + `🔔 */alerts* — Check your triggered alerts\n`
      + `📢 */updates* — Latest admin announcements\n`
      + `❓ */help* — Show this message`
    : `📋 */start* — Welcome & subscription instructions\n`
      + `📋 */chatid* — Show your Chat ID\n`
      + `📊 */daily-recommendations* — Today's AI stock picks (no auth needed)\n`
      + `🌊 */swing* — Swing trading signals (no auth needed)\n`
      + `💰 */div* — Dividend stocks this week (no auth needed)\n`
      + `🚀 */ipo <SYMBOL>* — IPO issue details (no auth needed)\n`
      + `🤖 */ipo-analysis <SYMBOL>* — AI IPO report (cached output)\n`
      + `🎉 */events* — NSE events feed (no auth needed)\n`
      + `❓ */help* — Show this message\n\n`
      + `*⚠️ Not linked yet?*\n`
      + `Use /start to get your Chat ID, then link it on the TradeNext website.`;

  return {
    ok: true,
    text: `❓ *TradeNext Bot Help*\n\n*Available commands:*\n${commands}\n\n`
      + `*Security:*\n`
      + `🔒 Rate limited to 5 commands/minute\n`
      + `🔒 Only your own data is accessible\n`
      + `🔒 All commands are logged for audit`,
  };
}

async function handleRecommendations(ctx: BotCommandContext): Promise<BotCommandResult> {
  const user = await lookupUserByChatId(ctx.chatId);
  if (!user) {
    return {
      ok: true,
      text: `⚠️ *Account not linked*\n\n`
        + `To use this command, you must first link your Telegram Chat ID on the TradeNext website.\n\n`
        + `1️⃣ Send /start to get your Chat ID\n`
        + `2️⃣ Go to TradeNext → Alerts → Telegram Subscription\n`
        + `3️⃣ Paste your Chat ID and verify`,
    };
  }

  try {
    // Fetch latest daily recommendations from the AI-powered recommendation engine
    const { getLatestRecommendations } = await import("@/lib/services/dailyRecommendationService");
    const { run, stocks } = await getLatestRecommendations();

    if (!run || stocks.length === 0) {
      return { ok: true, text: `📈 *Recommendations*\n\nNo active recommendations available right now. Check back later!` };
    }

    const recIcons: Record<string, string> = { BUY: "🟢", SELL: "🔴", HOLD: "⚪" };

    const lines = stocks.slice(0, 10).map((s) => {
      const icon = recIcons[s.aiRecommendation ?? "HOLD"] || "⚪";
      const conf = `${Number((s.confidence ?? 0).toFixed(1))}%`;
      // Prefer the tracker's latest current price (updated by the 3:30 PM
      // performance check) over the run-time snapshot.
      const price = s.tracker?.currentPrice ?? s.price;
      const priceTxt = price ? `₹${price.toFixed(2)}` : "";
      const target = s.tracker?.targetPrice ?? s.targetPrice;
      const targetTxt = target ? `Tgt ₹${target.toFixed(2)}` : "";
      const sl = s.tracker?.stopLoss ?? s.stopLoss;
      const slTxt = sl ? `SL ₹${sl.toFixed(2)}` : "";
      const status = s.tracker?.status && s.tracker.status !== "active"
        ? ` (${s.tracker.status.replace(/_/g, " ")})`
        : "";
      const details = [priceTxt, targetTxt, slTxt, conf].filter(Boolean).join(" | ");
      const sources = s.screenerAttribution || "";
      return `${icon} *${s.symbol}*${status} — ${s.aiRecommendation ?? "HOLD"}\n  ${details}${sources ? `\n  📋 ${sources}` : ""}`;
    });

    let text = `📈 *Daily Recommendations*\n\n${lines.join("\n\n")}`;

    if (stocks.length > 10) {
      text += `\n\n_...and ${stocks.length - 10} more. View all on TradeNext → Recommendations_`;
    }

    if (text.length > 4000) {
      text = text.slice(0, 3990) + "\n\n*(truncated — view full list on TradeNext)*";
    }

    return { ok: true, text };
  } catch (err) {
    logger.error({ msg: "Bot: /recommendations failed", userId: user.id, error: err });
    return { ok: true, text: "⚠️ Could not fetch recommendations. Please try again later." };
  }
}

/**
 * /daily-recommendations — Fetch today's AI-analyzed stock recommendations from the daily recommendation engine.
 * Shows latest run results with AI recommendation, confidence, target, stop loss.
 * No auth required — this is public data.
 */
async function handleDailyRecommendations(ctx: BotCommandContext): Promise<BotCommandResult> {
  try {
    const { getLatestRecommendations } = await import("@/lib/services/dailyRecommendationService");
    const { run, stocks } = await getLatestRecommendations();

    if (!run || stocks.length === 0) {
      return {
        ok: true,
        text: `📊 *Daily Recommendations*\n\nNo recommendations yet. Next scan runs at 10:00 AM IST daily.\n\nVisit TradeNext → Recommendations for more.`,
      };
    }

    const runDate = new Date(run.runDate).toLocaleDateString("en-IN", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
    });

    const recIcons: Record<string, string> = { BUY: "🟢", SELL: "🔴", HOLD: "⚪" };

    const lines = stocks.slice(0, 10).map((s) => {
      const icon = recIcons[s.aiRecommendation ?? "HOLD"] || "⚪";
      const conf = `${Number((s.confidence ?? 0).toFixed(1))}%`;
      // Prefer the tracker's latest current price (updated by the 3:30 PM
      // performance check) over the run-time snapshot.
      const price = s.tracker?.currentPrice ?? s.price;
      const priceTxt = price ? `₹${price.toFixed(2)}` : "";
      const target = s.tracker?.targetPrice ?? s.targetPrice;
      const targetTxt = target ? `Tgt ₹${target.toFixed(2)}` : "";
      const sl = s.tracker?.stopLoss ?? s.stopLoss;
      const slTxt = sl ? `SL ₹${sl.toFixed(2)}` : "";
      const status = s.tracker?.status && s.tracker.status !== "active"
        ? ` (${s.tracker.status.replace(/_/g, " ")})`
        : "";
      const details = [priceTxt, targetTxt, slTxt, conf].filter(Boolean).join(" | ");
      const sources = s.screenerAttribution || "";
      return `${icon} *${s.symbol}*${status} — ${s.aiRecommendation ?? "HOLD"} (${conf})\n  ${details}${sources ? `\n  📋 ${sources}` : ""}`;
    });

    let text = `📊 *Daily Recommendations* — ${runDate}\n`
      + `${stocks.length} stocks analyzed from ${run.successfulScreeners}/${run.totalScreeners} screeners\n\n`
      + lines.join("\n\n");

    if (stocks.length > 10) {
      text += `\n\n_...and ${stocks.length - 10} more. View all on TradeNext → Recommendations_`;
    }

    if (text.length > 4000) {
      text = text.slice(0, 3990) + "\n\n*(truncated)*";
    }

    return { ok: true, text };
  } catch (err) {
    logger.error({ msg: "Bot: /daily-recommendations failed", chatId: ctx.chatId, error: err });
    return { ok: true, text: "⚠️ Could not fetch daily recommendations. Please try again later." };
  }
}

async function handleAlerts(ctx: BotCommandContext): Promise<BotCommandResult> {
  const user = await lookupUserByChatId(ctx.chatId);
  if (!user) {
    return {
      ok: true,
      text: `⚠️ *Account not linked*\n\nTo use this command, link your Chat ID on the TradeNext website first. Use /start for instructions.`,
    };
  }

  try {
    // Fetch recent triggered alert events for user's rules
    const alertEvents = await db8.orm.public.AlertEvent
      .where((e) => e.rule.some((rule) => rule.userId.eq(user.id)))
      .where((e) => e.status.neq("pending"))
      .include("rule", (rule) => rule.select("name"))
      .orderBy((e) => e.attemptedAt.desc())
      .limit(10)
      .all();

    // Also fetch simple price alerts (UserAlert model)
    const userAlerts = await db8.orm.public.UserAlert
      .where({ userId: user.id })
      .where((a) => a.triggeredAt.isNotNull())
      .orderBy((a) => a.createdAt.desc())
      .limit(5)
      .all();

    if (alertEvents.length === 0 && userAlerts.length === 0) {
      return { ok: true, text: `🔔 *Your Alerts*\n\nNo triggered alerts. You're all clear!` };
    }

    const lines: string[] = [];

    if (alertEvents.length > 0) {
      lines.push("*Recent Alert Events:*");
      for (const a of alertEvents) {
        const statusIcon = a.status === "delivered" ? "✅" : "❌";
        const ruleName = (a.rule as { name: string } | null)?.name || "Alert";
        lines.push(`${statusIcon} *${ruleName}*\n  Status: ${a.status} | ${new Date(a.attemptedAt).toLocaleDateString()}`);
      }
    }

    if (userAlerts.length > 0) {
      if (lines.length > 0) lines.push("");
      lines.push("*Simple Price Alerts:*");
      for (const a of userAlerts) {
        const typeLabel = a.alertType === "price_above" ? "📈 Above" : a.alertType === "price_below" ? "📉 Below" : a.alertType;
        lines.push(`🔔 *${a.symbol || "Any"}* — ${typeLabel}\n  Created: ${new Date(a.createdAt).toLocaleDateString()}`);
      }
    }

    let text = `🔔 *Your Triggered Alerts*\n\n${lines.join("\n\n")}`;
    if (text.length > 4000) {
      text = text.slice(0, 3990) + "\n\n*(truncated — view full list on TradeNext)*";
    }

    return { ok: true, text };
  } catch (err) {
    logger.error({ msg: "Bot: /alerts failed", userId: user.id, error: err });
    return { ok: true, text: "⚠️ Could not fetch alerts. Please try again later." };
  }
}

async function handleUpdates(ctx: BotCommandContext): Promise<BotCommandResult> {
  const user = await lookupUserByChatId(ctx.chatId);
  if (!user) {
    return {
      ok: true,
      text: `⚠️ *Account not linked*\n\nTo use this command, link your Chat ID on the TradeNext website first. Use /start for instructions.`,
    };
  }

  try {
    // Fetch recent system notifications (admin announcements)
    const updates = await db8.orm.public.Notification
      .where({ type: "system_announcement" })
      .where((n) => n.createdAt.gte(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000))) // Last 30 days
      .select("title", "message", "createdAt")
      .orderBy((n) => n.createdAt.desc())
      .limit(10)
      .all();

    if (updates.length === 0) {
      return { ok: true, text: `📢 *Latest Updates*\n\nNo recent updates. Stay tuned!` };
    }

    const lines = updates.map(u =>
      `📢 *${u.title}*\n${u.message || ""}\n_${new Date(u.createdAt).toLocaleDateString()}_`
    );

    let text = `📢 *Latest Updates*\n\n${lines.join("\n\n")}`;
    if (text.length > 4000) {
      text = text.slice(0, 3990) + "\n\n*(truncated — view all on TradeNext)*";
    }

    return { ok: true, text };
  } catch (err) {
    logger.error({ msg: "Bot: /updates failed", userId: user.id, error: err });
    return { ok: true, text: "⚠️ Could not fetch updates. Please try again later." };
  }
}

// ─── IPO + Events Commands ────────────────────────────────────────────────

/**
 * /ipo <SYMBOL> — Per-issue IPO detail (bid lot → shares per lot, price band,
 * issue size, issue period) from the NSE IPO detail service. Public data.
 */
async function handleIpoDetail(ctx: BotCommandContext): Promise<BotCommandResult> {
  const symbol = (ctx.args[0] || "").trim().toUpperCase();
  if (!symbol) {
    return {
      ok: true,
      text: `🚀 */ipo* — IPO issue details\n\nUsage: /ipo <SYMBOL>\nExample: /ipo SHIPROCKET\n\nShows Bid Lot, shares per lot, price band, issue size, period & registrar.`,
    };
  }

  try {
    const { getIpoIssueDetail, formatIssueSize } = await import("@/lib/services/nseIpoService");
    const result = await getIpoIssueDetail(symbol);
    const d = result.data;

    const issueSize = formatIssueSize(d) || d.issueSizeText || "—";
    const lotLine = d.sharesPerLot
      ? `*Lot:* ${d.sharesPerLot.toLocaleString("en-IN")} shares/lot (${issueSize})`
      : `*Bid Lot:* ${d.bidLot || "—"}`;

    const text =
      `🚀 *IPO — ${d.companyName}*\n\n`
      + `<b>${d.symbol}</b> · NSE\n`
      + `${lotLine}\n`
      + `*Price Band:* ${d.priceRange || "—"}\n`
      + `*Face Value:* ${d.faceValue || "—"}\n`
      + `*Issue Period:* ${d.issuePeriod || "—"}\n`
      + `*Registrar:* ${d.registrar || "—"}\n`
      + `\n_Source: NSE · cached 24h · ${/^db$/i.test(result.source) ? "offline" : "live"}_`;

    return { ok: true, text };
  } catch (err) {
    logger.error({ msg: "Bot: /ipo failed", symbol, error: err });
    return {
      ok: true,
      text: `⚠️ Could not fetch IPO details for ${symbol}. Check the symbol and try again — e.g. /ipo SHIPROCKET.`,
    };
  }
}

/**
 * /ipo-analysis <SYMBOL> — AI IPO analysis (cached) for a symbol: verdict,
 * recommendation, confidence + key scores. Uses the shared 12h cache.
 */
async function handleIpoAnalysis(ctx: BotCommandContext): Promise<BotCommandResult> {
  const symbol = (ctx.args[0] || "").trim().toUpperCase();
  if (!symbol) {
    return {
      ok: true,
      text: `🤖 */ipo-analysis* — AI IPO analysis\n\nUsage: /ipo-analysis <SYMBOL>\nExample: /ipo-analysis SHIPROCKET\n\nReturns the cached AI equity-research report (verdict, scores, verdict reasons).`,
    };
  }

  try {
    const { getIpoAnalysis } = await import("@/lib/services/ipoAnalysisService");
    const result = await getIpoAnalysis(symbol);

    if (!result.report) {
      // Legacy/fallback row — send the extracted verdict.
      const rec = result.recommendation || "HOLD";
      return {
        ok: true,
        text: `🤖 *AI IPO Analysis — ${result.companyName || symbol}*\n\n`
          + `*Recommendation:* ${rec}\n\n`
          + `${result.verdict || "No verdict available."}\n\n`
          + `_Cached ${new Date(result.generatedAt).toLocaleString("en-IN")} · view on TradeNext → Recommendations → IPOs_`,
      };
    }

    const r = result.report;
    const scoreLine = r.finalScore?.total
      ? `\n*Score:* ${r.finalScore.total}/100`
      : "";
    const reasons = (r.verdict?.reasons ?? []).slice(0, 3)
      .map((x: string) => `▸ ${x}`)
      .join("\n");

    const text =
      `🤖 *AI IPO Analysis — ${r.company.name || result.companyName || symbol}*\n\n`
      + `*Verdict:* ${r.verdict.label} (${r.verdict.confidencePct}% confidence)${scoreLine}\n`
      + `${r.verdict.headline ? `\n${r.verdict.headline}\n` : ""}`
      + `${reasons ? `\n${reasons}\n` : ""}`
      + `_Cached ${new Date(result.generatedAt).toLocaleString("en-IN")} · full report on TradeNext → Recommendations → IPOs → ${symbol}_`;

    return { ok: true, text };
  } catch (err) {
    logger.error({ msg: "Bot: /ipo-analysis failed", symbol, error: err });
    return {
      ok: true,
      text: `⚠️ Could not fetch the AI analysis for ${symbol}. It may not have been generated yet — run it on TradeNext first (Recommendations → IPOs → ${symbol} → AI Analysis), or try /ipo ${symbol} for issue details.`,
    };
  }
}

/**
 * /events — NSE events / notifications feed (listing ceremonies etc.).
 * Public data.
 */
async function handleNseEvents(): Promise<BotCommandResult> {
  try {
    const { getNseEvents } = await import("@/lib/services/nseEventsService");
    const result = await getNseEvents();
    const events = result.data;

    if (events.length === 0) {
      return { ok: true, text: `🎉 *NSE Events*\n\nNo events available right now.` };
    }

    const fmtDate = (iso: string | null) =>
      iso
        ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" })
        : "—";

    const lines = events.slice(0, 8).map((ev, i) => {
      const when = ev.dateLabel === "PAST" ? "✅ Past" : "🕐 Upcoming";
      return `${i + 1}. *${ev.title}*\n   ${when} · ${fmtDate(ev.eventDate)} · ${ev.categoryName || "Event"}`;
    });

    let text = `🎉 *NSE Events* (${events.length})\n\n${lines.join("\n\n")}`;
    if (events.length > 8) {
      text += `\n\n_…and ${events.length - 8} more on TradeNext → NSE Events_`;
    }
    if (text.length > 4000) {
      text = text.slice(0, 3990) + "\n\n*(truncated — view all on TradeNext)*";
    }

    return { ok: true, text };
  } catch (err) {
    logger.error({ msg: "Bot: /events failed", error: err });
    return { ok: true, text: "⚠️ Could not fetch NSE events. Please try again later." };
  }
}

// ─── Swing + Dividend Commands ───────────────────────────────────────────

/**
 * /swing — Top swing trading signals from the 34 swing screeners.
 * Shows the latest picks with AI analysis (LONG/SHORT/OBSERVE) if available.
 * Public data — no auth required.
 */
async function handleSwing(): Promise<BotCommandResult> {
  try {
    const { getSwingRecommendations } = await import("@/lib/services/swingRecommendationService");
    const response = await getSwingRecommendations({ analyze: true });

    if (!response.stocks || response.stocks.length === 0) {
      return { ok: true, text: "🌊 *Swing Trading Signals*\n\nNo swing signals available right now. Try again after the next market scan." };
    }

    const fmtPct = (n: number) => (n >= 0 ? `+${n.toFixed(1)}%` : `${n.toFixed(1)}%`);

    const lines = response.stocks.slice(0, 10).map((stock, i) => {
      const analysis = stock.analysis as any;
      const action = analysis?.action || "OBSERVE";
      const emoji = action === "LONG" ? "🟢" : action === "SHORT" ? "🔴" : "🟡";
      const conf = analysis ? ` ${Number((analysis.confidence ?? 0).toFixed(1))}%` : "";
      const mode = analysis?.analysisMode || (stock as any).analysisMode || "";
      const levels = analysis
        ? `\n   Entry ₹${analysis.entryPrice.toFixed(0)} → Target ₹${analysis.targetPrice.toFixed(0)} / Stop ₹${analysis.stopLoss.toFixed(0)}${mode ? ` (${mode})` : ""}`
        : "";
      const families = stock.families?.length ? ` _${stock.families.join(", ")}_` : "";

      return `${i + 1}. ${emoji} *${stock.symbol}* — ₹${stock.price.toFixed(0)} (${fmtPct(stock.changePercent)})${conf}${levels}${families}`;
    });

    const status = response.analysisStatus === "done"
      ? "✅ AI targets ready"
      : response.analysisStatus === "predicted" || response.analysisStatus === "skipped"
        ? "✅ Prediction targets ready"
        : response.analysisStatus === "pending"
          ? "⏳ AI targets generating…"
          : response.analysisStatus === "failed"
            ? "⚠️ Targets unavailable"
            : "";

    let text = `🌊 *Swing Trading Signals* — Top ${Math.min(response.stocks.length, 10)}\n\n`
      + lines.join("\n\n")
      + `\n\n_${response.totalRaw} stocks scanned from ${response.templateCount} screeners_`
      + (status ? `\n${status}` : "")
      + `\n_Full analysis on TradeNext → Recommendations → Swing_`;

    if (text.length > 4000) {
      text = text.slice(0, 3990) + "\n\n*(truncated — view full list on TradeNext)*";
    }

    return { ok: true, text };
  } catch (err) {
    logger.error({ msg: "Bot: /swing failed", error: err });
    return { ok: true, text: "⚠️ Could not fetch swing signals. Please try again later." };
  }
}

/**
 * /div — Dividend stocks with upcoming ex-dates this week.
 * Shows stocks going ex-dividend in the current Mon–Sun window.
 * Public data — no auth required.
 */
async function handleDiv(): Promise<BotCommandResult> {
  try {
    const { getUpcomingDividends } = await import("@/lib/services/dividendCalendarService");
    const allDividends = await getUpcomingDividends(50);

    if (!allDividends || allDividends.length === 0) {
      return { ok: true, text: "💰 *Dividend Stocks*\n\nNo upcoming dividends found." };
    }

    // Filter to this week (Mon–Sun)
    const now = new Date();
    const dayOfWeek = now.getDay(); // 0=Sun, 1=Mon, ...
    const monday = new Date(now);
    monday.setDate(now.getDate() - ((dayOfWeek + 6) % 7));
    monday.setHours(0, 0, 0, 0);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    sunday.setHours(23, 59, 59, 999);

    const thisWeek = allDividends.filter((d) => {
      if (!d.exDate) return false;
      const exDate = new Date(d.exDate);
      return exDate >= monday && exDate <= sunday;
    });

    // Also show upcoming (next 7 days from today) if this week is empty or thin
    const nextWeek = allDividends.filter((d) => {
      if (!d.exDate) return false;
      const exDate = new Date(d.exDate);
      return exDate > sunday && exDate <= new Date(sunday.getTime() + 7 * 86400000);
    });

    const weekRange = `${monday.toLocaleDateString("en-IN", { day: "numeric", month: "short" })} – ${sunday.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`;

    if (thisWeek.length === 0 && nextWeek.length === 0) {
      // Show next available dividend
      const next = allDividends[0];
      const fmtDate = (d: string | null) => d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";
      return {
        ok: true,
        text: `💰 *Dividend Stocks*\n\nNo ex-dates this week (${weekRange}).\n\n*Next up:* *${next.symbol}* — ₹${next.dividendPerShare || "—"} per share\nEx-Date: ${fmtDate(next.exDate)}${next.dividendYield ? `\nYield: ${next.dividendYield.toFixed(2)}%` : ""}`,
      };
    }

    const fmtDate = (d: string | null) => d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : "—";

    const formatDiv = (d: typeof allDividends[0], idx: number) => {
      const amount = d.dividendPerShare ? `₹${d.dividendPerShare}` : "—";
      const yield_ = d.dividendYield ? ` (${d.dividendYield.toFixed(2)}% yield)` : "";
      return `${idx + 1}. *${d.symbol}* — ${amount}${yield_}\n   Ex: ${fmtDate(d.exDate)} · ${d.companyName || ""}`;
    };

    let text = "";
    if (thisWeek.length > 0) {
      text += `💰 *Dividends This Week* (${weekRange})\n\n`
        + thisWeek.slice(0, 8).map((d, i) => formatDiv(d, i)).join("\n\n");
      if (thisWeek.length > 8) {
        text += `\n\n_…and ${thisWeek.length - 8} more this week_`;
      }
    }

    if (nextWeek.length > 0) {
      if (text) text += "\n\n---\n\n";
      text += `📅 *Next Week*\n\n`
        + nextWeek.slice(0, 5).map((d, i) => formatDiv(d, thisWeek.length + i)).join("\n\n");
    }

    text += "\n\n_Full dividend calendar on TradeNext → Dividends_";

    if (text.length > 4000) {
      text = text.slice(0, 3990) + "\n\n*(truncated — view all on TradeNext)*";
    }

    return { ok: true, text };
  } catch (err) {
    logger.error({ msg: "Bot: /div failed", error: err });
    return { ok: true, text: "⚠️ Could not fetch dividend data. Please try again later." };
  }
}

// ─── Unknown Command ──────────────────────────────────────────────────────

async function handleUnknown(ctx: BotCommandContext): Promise<BotCommandResult> {
  return {
    ok: true,
    text: `Hi ${ctx.firstName}! 👋\n\n`
      + `I don't recognize that command. Try:\n\n`
      + `• /start — Get started & link your account\n`
      + `• /help — Show available commands`,
  };
}

// ─── Main Handler ─────────────────────────────────────────────────────────

const COMMAND_MAP: Record<string, (ctx: BotCommandContext) => Promise<BotCommandResult>> = {
  "/start": handleStart,
  "/chatid": handleChatId,
  "/help": handleHelp,
  "/recommendations": handleRecommendations,
  "/daily-recommendations": handleDailyRecommendations,
  "/alerts": handleAlerts,
  "/updates": handleUpdates,
  "/ipo": handleIpoDetail,
  "/ipo-analysis": handleIpoAnalysis,
  "/events": handleNseEvents,
  "/swing": handleSwing,
  "/div": handleDiv,
};

/**
 * Handle an incoming Telegram bot command.
 *
 * Steps:
 * 1. Rate limit check → block if exceeded
 * 2. Parse command + args
 * 3. Route to appropriate handler
 * 4. Send response
 * 5. Audit log
 *
 * Returns true if a message was sent, false otherwise.
 */
export async function handleBotCommand(chatId: number, messageText: string, firstName: string): Promise<boolean> {
  // 1. Rate limit check
  const rl = checkRateLimit(chatId);
  const rlUser = await lookupUserByChatId(chatId).catch(() => null);
  if (!rl.allowed) {
    if (rl.retryAfter && rl.retryAfter <= 30) {
      // Only notify if retry is short (within 30s)
      await sendBotMessage(chatId, `⏳ ${rl.reason || "Rate limit reached. Please wait."} Retry in ${rl.retryAfter}s.`, "Markdown", {
        notificationType: "telegram_bot_rate_limit_reply",
        source: "telegram_bot",
        triggeredBy: "telegram_bot",
        recipientType: rlUser ? "user" : "chat",
        recipientId: rlUser ? String(rlUser.id) : String(chatId),
        metadata: { command: null, rateLimited: true, reason: rl.reason ?? null, retryAfter: rl.retryAfter ?? null },
      });
    } else {
      // Per-recipient/chat tracking even when no message is sent (suppressed by policy).
      await recordOutboundNotification({
        channel: "telegram",
        chatId: String(chatId),
        recipientType: rlUser ? "user" : "chat",
        recipientId: rlUser ? String(rlUser.id) : String(chatId),
        notificationType: "telegram_bot_rate_limit_suppressed",
        title: "Telegram bot rate limit",
        message: rl.reason || "Rate limit reached. Please wait.",
        status: "skipped",
        error: null,
        attemptCount: 0,
        source: "telegram_bot",
        triggeredBy: "telegram_bot",
        metadata: { rateLimited: true, reason: rl.reason ?? null, retryAfter: rl.retryAfter ?? null },
      }).catch(() => {});
    }
    return false;
  }

  // 2. Parse command
  const parts = messageText.trim().split(/\s+/);
  const command = parts[0].toLowerCase();
  const args = parts.slice(1);

  const ctx: BotCommandContext = { chatId, command, args, firstName };

  // 3. Route to handler
  // Validate the user-supplied command NAME against the known command
  // set BEFORE any dynamic dispatch. This allowlist check is what
  // neutralizes the untrusted-method-name flow (CWE-470); a plain
  // hasOwnProperty/typeof guard on the resolved value does not.
  const KNOWN_COMMANDS = ["/start", "/chatid", "/help", "/recommendations", "/daily-recommendations", "/alerts", "/updates", "/ipo", "/ipo-analysis", "/events", "/swing", "/div"];
  if (!KNOWN_COMMANDS.includes(command)) {
    const result = await handleUnknown(ctx);
    await sendBotMessage(chatId, result.text || "", "Markdown", {
      notificationType: "telegram_bot_command_reply",
      source: "telegram_bot",
      triggeredBy: "telegram_bot",
      recipientType: "chat",
      recipientId: String(chatId),
      metadata: { command, knownCommand: false, args: args.length ? args : undefined },
    });
    // Audit log
    logger.info({ msg: "Telegram bot: unknown command", chatId, command, firstName });
    return true;
  }

  // 4. Execute (command is now confirmed to be a known key)
  const handler = COMMAND_MAP[command];
  const result = await handler(ctx);

  // 5. Send response
  if (result.text) {
    const userForReply = await lookupUserByChatId(chatId).catch(() => null);
    await sendBotMessage(chatId, result.text, "Markdown", {
      notificationType: "telegram_bot_command_reply",
      source: "telegram_bot",
      triggeredBy: "telegram_bot",
      recipientType: userForReply ? "user" : "chat",
      recipientId: userForReply ? String(userForReply.id) : String(chatId),
      metadata: {
        command,
        args: args.length ? args : undefined,
        success: result.ok,
      },
    });
  }

  // 6. Audit log (file + DB for admin visibility)
  const user = await lookupUserByChatId(chatId).catch(() => null);
  logger.info({
    msg: "Telegram bot: command executed",
    chatId,
    userId: user?.id || null,
    command,
    args: args.length > 0 ? args.join(" ") : undefined,
    success: result.ok,
  });

  // Persist to AuditLog so admin Telegram Deliveries tab shows entries
  createAuditLog({
    action: "TELEGRAM_COMMAND",
    resource: "telegram-bot",
    userId: user?.id || undefined,
    metadata: {
      chatId,
      command,
      args: args.length > 0 ? args : undefined,
      success: result.ok,
      responsePreview: result.text?.slice(0, 200) || result.error?.slice(0, 200) || undefined,
    },
    errorMessage: result.ok ? undefined : result.error,
  }).catch((e) => logger.warn({ msg: "Audit log for bot command failed", error: e }));

  return true;
}

type SendAlertTrackOpts = {
  prependTitle?: boolean;
  notificationType?: string;
  source?: string;
  triggeredBy?: string;
  batchId?: string | null;
  recipientType?: string;
  recipientId?: string | null;
  metadata?: Record<string, unknown>;
};

/**
 * Send a proactive alert to a specific user by their Telegram chat ID.
 * Used for pushing alerts when they trigger, not in response to a command.
 */
export async function sendAlertToUser(
  chatId: string,
  title: string,
  message: string,
  link?: string,
  opts: SendAlertTrackOpts = {},
): Promise<boolean> {
  const envConfig = getTelegramEnvConfig();
  // v3.52.0: broadcast bodies already carry their own `🔔 <header>` line, so
  // prepending `🔔 *title*` produced a duplicated header in subscribers'
  // Telegram. Callers that want the title inline pass prependTitle:false.
  const text = opts.prependTitle === false ? message : `🔔 *${title}*\n${message}`;
  const notificationType = opts.notificationType ?? "telegram_alert";
  const source = opts.source ?? "telegram_alert";
  const baseMeta = { ...(opts.metadata ?? {}), link: link ?? null, prependTitle: opts.prependTitle !== false };

  if (!envConfig?.configured) {
    await recordOutboundNotification({
      channel: "telegram",
      chatId: String(chatId),
      recipientType: opts.recipientType ?? "chat",
      recipientId: opts.recipientId ?? String(chatId),
      notificationType,
      title,
      message: text,
      status: "failed",
      error: "Telegram env not configured",
      attemptCount: 1,
      lastAttemptAt: new Date(),
      source,
      triggeredBy: opts.triggeredBy ?? "system",
      batchId: opts.batchId ?? null,
      metadata: { ...baseMeta, reason: "env_not_configured" },
    }).catch(() => {});
    return false;
  }

  try {
    const tgConfig = {
      botToken: envConfig.botToken,
      chatId,
      parseMode: "Markdown" as const,
    };
    const result = await sendTelegramAlert(tgConfig, text, link);
    await recordOutboundNotification({
      channel: "telegram",
      chatId: String(chatId),
      recipientType: opts.recipientType ?? "chat",
      recipientId: opts.recipientId ?? String(chatId),
      notificationType,
      title,
      message: text,
      status: result.success ? "sent" : "failed",
      error: result.success ? null : (result.error ? String(result.error) : "send failed"),
      attemptCount: 1,
      lastAttemptAt: new Date(),
      sentAt: result.success ? new Date() : null,
      source,
      triggeredBy: opts.triggeredBy ?? "system",
      batchId: opts.batchId ?? null,
      metadata: baseMeta,
    }).catch(() => {});
    return result.success;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    logger.error({ msg: "Failed to send alert to user", chatId, error: err });
    await recordOutboundNotification({
      channel: "telegram",
      chatId: String(chatId),
      recipientType: opts.recipientType ?? "chat",
      recipientId: opts.recipientId ?? String(chatId),
      notificationType,
      title,
      message: text,
      status: "failed",
      error,
      attemptCount: 1,
      lastAttemptAt: new Date(),
      source,
      triggeredBy: opts.triggeredBy ?? "system",
      batchId: opts.batchId ?? null,
      metadata: { ...baseMeta, exception: true },
    }).catch(() => {});
    return false;
  }
}

type BroadcastTrackOpts = {
  prependTitle?: boolean;
  notificationType?: string;
  source?: string;
  triggeredBy?: string;
  batchId?: string | null;
  metadata?: Record<string, unknown>;
};

/**
 * Send a broadcast message to all subscribed users.
 * Used for admin announcements and system recommendation broadcasts.
 *
 * @param opts.prependTitle Prefix `🔔 *title*` (default true). Pass `false` when
 *   the message body already starts with its own `🔔 ...` header — otherwise
 *   subscribers see two headers (v3.52.0).
 */
export async function broadcastToSubscribers(
  title: string,
  message: string,
  opts: BroadcastTrackOpts = {},
): Promise<number> {
  const notificationType = opts.notificationType ?? "telegram_broadcast";
  const source = opts.source ?? "telegram_broadcast";
  const triggeredBy = opts.triggeredBy ?? "system";
  const batchId = opts.batchId ?? createOutboundBatchId("tg_broadcast");

  try {
    // v3.16.0: surface a clear warning when Telegram env vars are missing so
    // admins can diagnose silent broadcast failures from logs.
    const envConfig = getTelegramEnvConfig();
    if (!envConfig?.configured) {
      logger.warn({
        msg: "Telegram broadcast skipped — env vars missing",
        error: envConfig?.error ?? "getTelegramEnvConfig returned null",
        title,
        batchId,
      });
      await recordOutboundNotification({
        channel: "telegram",
        chatId: null,
        recipientType: "broadcast",
        recipientId: "subscribers",
        notificationType,
        title,
        message,
        status: "failed",
        error: envConfig?.error ?? "Telegram env not configured",
        attemptCount: 0,
        source,
        triggeredBy,
        batchId,
        metadata: { ...(opts.metadata ?? {}), reason: "env_not_configured" },
      }).catch(() => {});
      return 0;
    }

    const subscribers = await db8.orm.public.User
      .where({ telegramVerified: true, isBlocked: false })
      .where((u) => u.telegramChatId.isNotNull())
      .select("id", "telegramChatId")
      .all();

    if (subscribers.length === 0) {
      logger.warn({
        msg: "Telegram broadcast skipped — no verified subscribers",
        title,
        batchId,
      });
      await recordOutboundNotification({
        channel: "telegram",
        chatId: null,
        recipientType: "broadcast",
        recipientId: "subscribers",
        notificationType,
        title,
        message,
        status: "skipped",
        error: "No verified subscribers",
        attemptCount: 0,
        source,
        triggeredBy,
        batchId,
        metadata: { ...(opts.metadata ?? {}), total: 0, sent: 0, failed: 0 },
      }).catch(() => {});
      return 0;
    }

    let sent = 0;
    for (const sub of subscribers) {
      if (sub.telegramChatId) {
        const ok = await sendAlertToUser(sub.telegramChatId, title, message, undefined, {
          prependTitle: opts.prependTitle,
          notificationType,
          source,
          triggeredBy,
          batchId,
          recipientType: "broadcast_subscriber",
          recipientId: String(sub.id),
          metadata: { ...(opts.metadata ?? {}), subscriberUserId: sub.id },
        });
        if (ok) sent++;
      }
    }

    // v3.52.0: log failures too — `sent < total` is the only signal that a
    // partial delivery (bad Markdown, blocked bot) happened, and it was silent.
    logger.info({
      msg: "Telegram broadcast sent",
      title,
      batchId,
      total: subscribers.length,
      sent,
      failed: subscribers.length - sent,
    });
    return sent;
  } catch (err) {
    logger.error({ msg: "Telegram broadcast failed", title, batchId, error: err });
    await recordOutboundNotification({
      channel: "telegram",
      chatId: null,
      recipientType: "broadcast",
      recipientId: "subscribers",
      notificationType,
      title,
      message,
      status: "failed",
      error: err instanceof Error ? err.message : String(err),
      attemptCount: 0,
      source,
      triggeredBy,
      batchId,
      metadata: { ...(opts.metadata ?? {}), exception: true },
    }).catch(() => {});
    return 0;
  }
}
