import prisma from "./prisma";
import { randomUUID } from "crypto";

export type AuditAction =
  | 'API_CALL'
  | 'USER_ACTION'
  | 'PORTFOLIO_ACTION'
  | 'PORTFOLIO_CREATE'
  | 'TRANSACTION_CREATE'
  | 'FUND_TRANSACTION'
  | 'NSE_CALL'
  | 'LOGIN'
  | 'LOGOUT'
  | 'RATE_LIMIT'
  | 'WATCHLIST_CREATE'
  | 'WATCHLIST_DELETE'
  | 'WATCHLIST_UPDATE'
  | 'ALERT_CREATE'
  | 'ALERT_DELETE'
  | 'ALERT_UPDATE'
  | 'ALERT_RULE_CREATE'
  | 'ALERT_RULE_UPDATE'
  | 'ALERT_RULE_DELETE'
  | 'ALERT_CHANNEL_CREATE'
  | 'ALERT_CHANNEL_UPDATE'
  | 'ALERT_CHANNEL_DELETE'
  | 'USER_CREATE'
  | 'USER_UPDATE'
  | 'USER_DELETE'
  // Join Request Events
  | 'JOIN_REQUEST_CREATED'
  | 'JOIN_REQUEST_APPROVED'
  | 'JOIN_REQUEST_REJECTED'
  // Password Reset Events
  | 'PASSWORD_RESET_REQUESTED'
  | 'PASSWORD_RESET_APPROVED'
  | 'PASSWORD_RESET_REJECTED'
  | 'ADMIN_UPLOAD'
  | 'ADMIN_INGEST'
  | 'ADMIN_NSE_LIVE_SYNC'
  // DB Health / SQLite admin actions (v3.22.x — DB ops reduction workstream)
  | 'ADMIN_DB_SYNC'
  | 'ADMIN_DB_FLUSH_PRICES'
  | 'ADMIN_DB_FLUSH_LOGS'
  | 'ADMIN_DB_DEPLOY_PREP'
  | 'ADMIN_DB_DEPLOY_PREP_QUEUED'
  | 'ADMIN_DB_BACKUP'
  | 'ADMIN_DB_RESTORE'
  | 'ADMIN_DB_SET_OPS_COUNTER'
  // Admin time-correction actions (v3.32.0)
  | 'ADMIN_DB_TIME_CORRECTION_SET'
  | 'ADMIN_DB_TIME_CORRECTION_CLEARED'
  // Admin-triggered recommendation / performance / swing jobs (v3.22.x)
  | 'ADMIN_RECOMMENDATION_RUN'
  | 'ADMIN_PERFORMANCE_CHECK'
  | 'ADMIN_SWING_PERFORMANCE_CHECK'
  | 'ADMIN_ANNOUNCEMENT_CREATE'
  | 'ADMIN_ANNOUNCEMENT_UPDATE'
  | 'ADMIN_ANNOUNCEMENT_DELETE'
  | 'ADMIN_ANNOUNCEMENT_TOGGLE'
  | 'SETTINGS_UPDATE'
  | 'CONTACT_MESSAGE_RECEIVED'
  | 'NOTIFICATION_MARK_READ'
  | 'NOTIFICATION_ADDRESSED'
  | 'NOTIFICATIONS_MARK_ALL_READ'
  | 'NOTIFICATION_DELETE'
  // Telegram Bot Events
  | 'TELEGRAM_SUBSCRIBE'
  | 'TELEGRAM_UNSUBSCRIBE'
  | 'TELEGRAM_VERIFY'
  | 'TELEGRAM_COMMAND'
  | 'TELEGRAM_BROADCAST'
  // AI Agent Events
  | 'AI_AGENT_TRIGGER'
  | 'AI_AGENT_SUCCESS'
  | 'AI_AGENT_FAILURE'
  | 'AI_AGENT_FALLBACK'
  // AI Connection Test Events (v3.7.1)
  | 'AI_CONNECTION_TEST'
  | 'AI_CONNECTION_TEST_FAILED'
  // Screener Events
  | 'SCREENER_RUN_START'
  | 'SCREENER_RUN_COMPLETE'
  | 'SCREENER_RUN_FAILED'
  | 'SCREENER_DEDUP'
  // System Health Events
  | 'SYSTEM_HEALTH_CHECK'
  | 'SYSTEM_ANOMALY_DETECTED'
  | 'SYSTEM_PROVIDER_OUTAGE'
  // Recommendation Events
  | 'RECOMMENDATION_GENERATED'
  | 'RECOMMENDATION_TARGET_ACHIEVED'
  | 'RECOMMENDATION_STOP_LOSS_HIT'
  | 'RECOMMENDATION_EXPIRED'
  | 'RECOMMENDATION_SUBSCRIBE'
  | 'RECOMMENDATION_BROADCAST'
  | 'RECOMMENDATION_PERFORMANCE_CHECK'
  | 'RECOMMENDATION_PERFORMANCE_MOVED'
  | 'RECOMMENDATION_ARCHIVED'
  // IPO Analysis Events
  | 'IPO_ANALYSIS_GENERATED'
  | 'IPO_ANALYSIS_SERVED_CACHE'
  | 'IPO_ANALYSIS_SERVED_STALE'
  | 'IPO_ANALYSIS_FAILED'
  | 'IPO_ANALYSIS_UNAUTHORIZED'
  // Swing Trading Events (v3.11.0 audit wiring)
  | 'SWING_RUN_START'
  | 'SWING_RUN_COMPLETE'
  // Swing AI auto-seed-once guard (Plan 15)
  | 'SWING_AUTO_SEED_TRIGGERED'
  | 'SWING_AUTO_SEED_SKIPPED'
  | 'SWING_RUN_FAILED'
  | 'SWING_ANALYSIS_START'
  | 'SWING_ANALYSIS_COMPLETE'
  | 'SWING_ANALYSIS_FAILED'
  // Swing Performance Events (v3.14.0 — swing signal lifecycle tracking)
  | 'SWING_PERFORMANCE_CHECK'
  | 'SWING_SIGNAL_STATUS_CHANGED'
  // NSE Events / Notifications
  | 'EVENTS_FETCH'
  | 'EVENTS_FETCH_FAILED'
  // Intelligence Events (v3.18.0 — AI Investment Intelligence)
  | 'INTELLIGENCE_REQUESTED'
  | 'INTELLIGENCE_GENERATED'
  | 'INTELLIGENCE_CACHE_HIT'
  | 'INTELLIGENCE_FAILED'
  | 'INTELLIGENCE_UNAUTHORIZED'
  // Decision Engine Events (ph22 — Laya/System-One confidence-gated routing)
  | 'DECISION_EVALUATED'
  | 'DECISION_GATE'
  // Google Sheets Tracking (spec 19 — append-only Tracker spreadsheet)
  | 'GOOGLE_SHEETS_APPEND_SUCCESS'
  | 'GOOGLE_SHEETS_APPEND_FAILED'
  // Google Sheets Admin Console (spec 20 — config + manual sync)
  | 'GOOGLE_SHEETS_CONFIG_UPDATED'
  | 'GOOGLE_SHEETS_SYNC_RUN'
  // v3.43.0 — operator removal of unappendable ledger rows. The ledger DELETE
  // endpoint is the ONLY destructive path in the tracking subsystem, so every
  // destruction is audited with the tab + the exact seqs that were removed.
  | 'GOOGLE_SHEETS_LEDGER_DELETED'
  // Spec 20 — an operator-initiated re-scan. Distinct from GOOGLE_SHEETS_SYNC_RUN:
  // a sync only moves already-produced rows to the sheet, whereas a re-scan runs a
  // real scan and generates NEW rows (and spends a full-universe TV / Chartink
  // pass), so it is the more expensive and less routine of the two.
  | 'GOOGLE_SHEETS_RESCAN'
  // ── v3.45.0 Spec 21: degraded-mode (preemptive SQLite-first) execution ──────
  // Degraded mode silently reroutes cron work to SQLite while a plan-limit hold
  // (P6003) is in force. That reroute is invisible unless it is audited: an operator
  // seeing stale data must be able to tell "the job did not run" apart from "the job
  // ran and wrote to the mirror", so every transition and every skip is recorded.
  /** Degraded mode became active — `reason` carries breaker|forced|threshold. */
  | 'DEGRADED_MODE_ENTERED'
  /** Degraded mode returned to normal Prisma execution. */
  | 'DEGRADED_MODE_EXITED'
  /**
   * A task type with no verified SQLite write path was refused rather than
   * partially executed. `taskType` + `reason` explain the gap; the admin
   * skipped-job counter is derived from these rows.
   */
  | 'DEGRADED_JOB_SKIPPED'
  /**
   * No fail-CLOSED leader could be established, so side-effecting degraded work was
   * withheld. Distinct from a skip: the task was safe, we simply could not prove we
   * were the only instance doing it (this is the R2/R3 duplicate-side-effect guard).
   */
  | 'DEGRADED_LEADER_UNAVAILABLE'
  /**
   * An operator changed the persisted mode (auto|force|off) via the admin API.
   * Deliberately distinct from ENTERED/EXITED: a mode change is an *instruction*
   * by a human, whereas those are *derived* state transitions. During an
   * incident the first question is "did someone touch the switch?", and only a
   * separate action can answer that.
   */
  | 'DEGRADED_MODE_SET'
  // ── v3.49.0 Spec 28: Accelerate connectivity probe ─────────────────────────
  // Admin-initiated probe of Accelerate reachability (`SELECT 1`). Metadata:
  // state (ok|unreachable|open), latencyMs, checkedAt, probeId, force. Fragile
  // by nature, so only admin-triggered probes are audited — reaper skips log at
  // warn level instead (no audit spam during an outage).
  | 'ACCELERATE_PROBE'
  // ── v3.49.0 Spec 29: AI-stage failed-run repair ────────────────────────────
  // Admin sweep that zeroes the pick pivot (uniqueStocks) on legacy failed runs
  // with uniqueStocks>0 and aiProcessed=0, so they stop shadowing good runs.
  // Metadata: repaired (count).
  | 'RECS_REPAIR_FAILED_RUNS'
  // ── v3.49.0 Spec 30: day-level recommendations catch-up ────────────────────
  // The daemon noticed that today's 04:30Z weekday run window produced no
  // successful run and enqueued a catch-up task. Metadata: scope, hadRun, reason.
  | 'RECOMMENDATIONS_CATCHUP'
  // ── Tracks 1-3: unified outbound notification admin actions ───────────────
  | 'ADMIN_OUTBOUND_NOTIFICATION_CANCEL'
  | 'ADMIN_OUTBOUND_NOTIFICATION_RETRY_REQUESTED'
  | 'ADMIN_OUTBOUND_NOTIFICATION_RETRY'
  // ── Spec 50: Decision Engine Tuning (admin manual tuning) ──────────────────
  | 'DECISION_TUNING_PROPOSED'
  | 'DECISION_TUNING_VALIDATED'
  | 'DECISION_TUNING_APPLIED'
  | 'DECISION_TUNING_REJECTED'
  | 'DECISION_TUNING_ROLLED_BACK';

interface AuditLogParams {
  userId?: number;
  userEmail?: string;
  action: AuditAction;
  resource?: string;
  resourceId?: string;
  method?: string;
  path?: string;
  responseStatus?: number;
  responseTime?: number;
  nseEndpoint?: string;
  metadata?: any;
  errorMessage?: string;
  ipAddress?: string;
  session?: any; // New optional session parameter
}

export async function createAuditLog(params: AuditLogParams) {
  try {
    let { userId, userEmail, session } = params;

    // Use provided session if available
    if (session?.user) {
      userId = userId || (session.user.id ? parseInt(session.user.id) : undefined);
      userEmail = userEmail || session.user.email || undefined;
    }
    // Otherwise try to get session ONLY if not already provided
    // and if auth is available (to avoid circular dependency during init)
    else {
      try {
        // Fallback for other routes where session isn't passed explicitly
        // We import it dynamically to avoid top-level circular dependency
        const { auth } = await import("./auth");
        const currentSession = await auth();
        if (currentSession?.user) {
          userId = userId || (currentSession.user.id ? parseInt(currentSession.user.id) : undefined);
          userEmail = userEmail || currentSession.user.email || undefined;
        }
      } catch (authErr) {
        // Auth might fail or be unavailable in some contexts (like during signOut event)
      }
    }

    // WRITE-BEHIND QUEUE (v3.22.0): land in local SQLite (`wb_audit_log`) with
    // a client-side uuid id so the bulk-flush to Prisma is idempotent, at zero
    // Prisma ops per call and sub-ms. This removes the per-call Prisma create
    // and its 120s stall risk on a held account (v3.20.3 concern). Fire-and-forget
    // — we still resolve immediately.
    void import("@/lib/sqlite").then(({ enqueueWriteBehind }) => {
      enqueueWriteBehind("audit_log", {
        id: randomUUID(),
        user_id: userId,
        user_email: userEmail,
        action: params.action,
        resource: params.resource,
        resource_id: params.resourceId,
        method: params.method,
        path: params.path,
        response_status: params.responseStatus,
        response_time: params.responseTime,
        ip_address: params.ipAddress,
        metadata: params.metadata !== undefined ? JSON.stringify(params.metadata) : null,
        error_message: params.errorMessage,
        nseEndpoint: params.nseEndpoint,
      });
    });

    return null;
  } catch (error) {
    console.error("Failed to create audit log:", error instanceof Error ? error.message : error);
    return null;
  }
}
