"use client";

import { useState, useEffect, useRef } from "react";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import logger from "@/lib/logger";
import { resilientAdminFetch, type ResilientResult } from "@/lib/admin/resilientFetch";
import {
  ResilientPanel,
  StatusBadge,
  type PanelState,
  type BadgeKind,
} from "@/app/components/admin/worker-console/ResilientPanel";

interface WorkerTask {
  id: string;
  name: string;
  taskType: string;
  status: string;
  priority: number;
  payload: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
  error: string | null;
  startedAt: string | null;
  completedAt: string | null;
  retryCount: number;
  maxRetries: number;
  assignedTo: string | null;
  createdAt: string;
}

interface WorkerStatus {
  workerId: string;
  workerName: string | null;
  status: string;
  currentTaskId: string | null;
  tasksCompleted: number;
  tasksFailed: number;
  lastHeartbeat: string;
  cpuUsage: number | null;
  memoryUsage: number | null;
}

const TASK_TYPES = [
  { value: "alert_check", label: "Alert Check", description: "Check user alerts against prices" },
  { value: "screener", label: "Screener", description: "Run stock screener filters" },
  { value: "recommendations", label: "Recommendations", description: "Generate recommendations" },
  { value: "data_sync", label: "Data Sync", description: "Sync data from external sources" },
  { value: "stock_sync", label: "Stock Sync", description: "Sync stock data from NSE" },
  { value: "corp_actions_fetch", label: "Corp Actions Fetch", description: "Fetch corporate actions from NSE" },
  { value: "events_fetch", label: "Events Fetch", description: "Fetch market events from NSE" },
  { value: "news_fetch", label: "News Fetch", description: "Fetch market news" },
  { value: "market_data_fetch", label: "Market Data Fetch", description: "Fetch live quotes and market data" },
  { value: "announcement_fetch", label: "Announcement Fetch", description: "Fetch corporate announcements" },
  { value: "screener_sync", label: "Screener Sync", description: "Daily TradingView snapshot" },
  { value: "cleanup", label: "Cleanup", description: "Clean old data" },
];

const STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-800",
  running: "bg-blue-100 text-blue-800",
  completed: "bg-green-100 text-green-800",
  failed: "bg-red-100 text-red-800",
  cancelled: "bg-gray-100 text-gray-800",
};

// v3.49.0 (Spec 28) — Accelerate connectivity probe surface.
interface AccelerateProbe {
  state: "unknown" | "ok" | "unreachable" | "open";
  latencyMs: number | null;
  checkedAt: string;
  probeId: string;
  ttlMs: number;
}

const PROBE_BADGE: Record<AccelerateProbe["state"], string> = {
  ok: "bg-green-100 text-green-800",
  unreachable: "bg-red-100 text-red-800",
  open: "bg-amber-100 text-amber-800",
  unknown: "bg-gray-100 text-gray-600",
};

// Spec 51 §4C/§8: live engine state returned by GET /api/admin/workers/engine.
interface CronDaemonState {
  running: boolean;
  registeredJobs: number;
  daemonId: string;
  lastHeartbeatAt: string | null;
}

interface EngineState {
  isRunning: boolean;
  cronDaemon: CronDaemonState | null;
  workerId?: number;
  instanceId?: string;
}

interface LogFile {
  taskId: string;
  path: string;
  size: number;
  created: string;
}

interface PanelMeta {
  state: PanelState;
  error: string | null;
  authExpired: boolean;
  lastOkAt: number | null;
}

const PANEL_LOADING: PanelMeta = { state: "loading", error: null, authExpired: false, lastOkAt: null };
const HEARTBEAT_FRESH_MS = 10 * 60_000;

function logClientError(message: string, error: unknown): void {
  logger.error({ msg: message, error: error instanceof Error ? error.message : String(error) });
}

function panelFromResult<T>(res: ResilientResult<T>, prev: PanelMeta): PanelMeta {
  if (res.status === "ok") {
    return { state: "ok", error: null, authExpired: false, lastOkAt: Date.now() };
  }
  return {
    // Keep last-known data visible: error with prior data degrades to "stale".
    state: res.status === "unavailable" ? "unavailable" : prev.lastOkAt ? "stale" : "error",
    error: res.error ?? "Request failed",
    authExpired: res.authExpired ?? false,
    lastOkAt: prev.lastOkAt,
  };
}

function freshnessOf(meta: PanelMeta): number | null {
  return meta.lastOkAt ? Date.now() - meta.lastOkAt : null;
}

// PROPOSED mapping (Spec 51 §8 OPEN QUESTION): neutral tones for idle/standby/not-started.
export interface EngineBadgeView {
  kind: BadgeKind;
  elsewhere: string | null;
}

/**
 * The engine is per-instance: `isRunning` only describes THIS process. When
 * another instance holds fresh worker leadership, say so instead of
 * "not started" (Start Services stays available).
 */
export function engineBadgeView(
  engine: EngineState | null,
  explicitlyStopped: boolean,
  workers: WorkerStatus[],
  nowMs: number,
): EngineBadgeView {
  if (!engine) return { kind: "unknown", elsewhere: null };
  if (engine.isRunning) return { kind: "running", elsewhere: null };
  const daemon = engine.cronDaemon;
  if (daemon?.running) return { kind: "standby", elsewhere: null };
  if (daemon?.lastHeartbeatAt) {
    const age = nowMs - new Date(daemon.lastHeartbeatAt).getTime();
    if (Number.isFinite(age) && age >= 0 && age < HEARTBEAT_FRESH_MS) return { kind: "standby", elsewhere: null };
  }

  const holder = workers.find((w) => w.workerId === "leader-worker");
  if (holder?.workerName && holder.workerName !== engine.instanceId) {
    const age = nowMs - new Date(holder.lastHeartbeat).getTime();
    if (Number.isFinite(age) && age >= 0 && age < HEARTBEAT_FRESH_MS) {
      return { kind: "standby", elsewhere: holder.workerName };
    }
  }

  return { kind: explicitlyStopped ? "idle" : "not-started", elsewhere: null };
}

export default function WorkersPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const [tasks, setTasks] = useState<WorkerTask[]>([]);
  const [now] = useState(() => Date.now());
  const [workers, setWorkers] = useState<WorkerStatus[]>([]);

  // Fix 3 (issue #119): `worker_status` rows also include the leader-election
  // ownership rows (`workerId: leader-<role>`, v3.33.0 watchdogs). They are NOT
  // task workers — render them as a separate Scheduler Leadership row and keep
  // them out of the Active Workers grid.
  const leaderWorkers = workers.filter((w) => w.workerId.startsWith("leader-"));
  const activeWorkers = workers.filter((w) => !w.workerId.startsWith("leader-"));
  const [showModal, setShowModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState<"all" | "pending" | "running" | "completed" | "failed">("all");
  const [categoryFilter, setCategoryFilter] = useState<"all" | "cron" | "async" | "regular">("all");
  const [activeTab, setActiveTab] = useState<"tasks" | "workers" | "logs">("tasks");

  // Logs state
  const [logFiles, setLogFiles] = useState<LogFile[]>([]);
  const [selectedLog, setSelectedLog] = useState<{ taskId: string; content: string } | null>(null);

  const [formData, setFormData] = useState({
    name: "",
    taskType: "alert_check",
    priority: 5,
    maxRetries: 3,
    payload: {},
  });

  const [engineState, setEngineState] = useState<EngineState | null>(null);
  const [engineExplicitStop, setEngineExplicitStop] = useState(false);
  const [engineConfirm, setEngineConfirm] = useState<"start" | "stop" | null>(null);
  const [enginePending, setEnginePending] = useState(false);
  const [engineMessage, setEngineMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [pollPaused, setPollPaused] = useState(false);
  const pollFailureRef = useRef(0);
  const aliveRef = useRef(true);

  // Spec 51: per-panel state so one failed source never blanks the others.
  const [tasksPanel, setTasksPanel] = useState<PanelMeta>(PANEL_LOADING);
  const [workersPanel, setWorkersPanel] = useState<PanelMeta>(PANEL_LOADING);
  const [enginePanel, setEnginePanel] = useState<PanelMeta>(PANEL_LOADING);
  const [logsPanel, setLogsPanel] = useState<PanelMeta>(PANEL_LOADING);
  const [probePanel, setProbePanel] = useState<PanelMeta>(PANEL_LOADING);

  // v3.49.0 (Spec 28) — Accelerate connectivity probe (the reaper's skip gate).
  const [probe, setProbe] = useState<AccelerateProbe | null>(null);
  const [probeLoading, setProbeLoading] = useState(false);

  const loadTasks = async (): Promise<boolean> => {
    const statusParam = filter === "all" ? "" : filter;
    const categoryParam = categoryFilter === "all" ? "" : categoryFilter;
    const res = await resilientAdminFetch<{ tasks?: WorkerTask[] } | WorkerTask[]>(
      `/api/admin/workers?status=${statusParam}&taskCategory=${categoryParam}&limit=50`,
    );
    if (aliveRef.current) {
      if (res.status === "ok" && res.data) {
        setTasks(Array.isArray(res.data) ? res.data : res.data.tasks ?? []);
      }
      setTasksPanel((prev) => panelFromResult(res, prev));
    }
    return res.status === "ok";
  };

  const loadWorkers = async (): Promise<boolean> => {
    const res = await resilientAdminFetch<WorkerStatus[]>("/api/admin/workers/status");
    if (aliveRef.current) {
      if (res.status === "ok" && Array.isArray(res.data)) setWorkers(res.data);
      setWorkersPanel((prev) => panelFromResult(res, prev));
    }
    return res.status === "ok";
  };

  const loadEngine = async (): Promise<boolean> => {
    const res = await resilientAdminFetch<EngineState>("/api/admin/workers/engine");
    if (aliveRef.current) {
      if (res.status === "ok" && res.data) setEngineState(res.data);
      setEnginePanel((prev) => panelFromResult(res, prev));
    }
    return res.status === "ok";
  };

  const loadLogs = async (): Promise<boolean> => {
    setLogsPanel((prev) => ({ ...prev, state: "loading" }));
    const res = await resilientAdminFetch<{ files?: LogFile[] }>("/api/admin/workers/logs");
    if (aliveRef.current) {
      if (res.status === "ok" && res.data) setLogFiles(res.data.files ?? []);
      setLogsPanel((prev) => panelFromResult(res, prev));
    }
    return res.status === "ok";
  };

  const refreshCore = async (): Promise<void> => {
    await Promise.all([loadTasks(), loadWorkers(), loadEngine()]);
  };

  // v3.49.0 (Spec 28): probe Accelerate reachability. `force` bypasses the
  // server TTL cache ("Test now"). The probe route never 5xxes on an
  // unreachable proxy — it returns `state:"unreachable"` — so failures here
  // are network-level page errors only.
  const loadProbe = async (force = false): Promise<void> => {
    if (force) setProbeLoading(true);
    const res = await resilientAdminFetch<{ probe?: AccelerateProbe | null }>(
      `/api/admin/accelerate/probe${force ? "?force=1" : ""}`,
    );
    if (aliveRef.current) {
      if (res.status === "ok" && res.data) setProbe(res.data.probe ?? null);
      setProbePanel((prev) => panelFromResult(res, prev));
    }
    setProbeLoading(false);
  };

  const requestEngineToggle = () => {
    setEngineConfirm(engineState?.isRunning ? "stop" : "start");
  };

  const performEngineToggle = async (action: "start" | "stop"): Promise<void> => {
    setEnginePending(true);
    setEngineMessage(null);
    const res = await resilientAdminFetch<{ success?: boolean; message?: string }>(
      "/api/admin/workers/engine",
      { method: "POST", body: { action } },
    );
    if (res.status === "ok") {
      setEngineMessage({
        tone: "ok",
        text: res.data?.message ?? `Services ${action === "start" ? "started" : "stopped"}`,
      });
      setEngineExplicitStop(action === "stop");
      setEngineConfirm(null);
      await loadEngine();
    } else {
      setEngineMessage({ tone: "error", text: res.error ?? "Engine control failed" });
      setEnginePanel((prev) => ({
        ...prev,
        state: res.authExpired ? "unavailable" : "error",
        error: res.error ?? "Engine control failed",
        authExpired: res.authExpired ?? false,
      }));
    }
    setEnginePending(false);
  };

  useEffect(() => {
    if (status !== "authenticated") return;
    aliveRef.current = true;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;

    // Self-scheduling poll with backoff: 10s when healthy, then 20s → 40s → 60s
    // (cap) while requests keep failing. Sources load independently; the backoff
    // only reacts to whether any core source is reachable.
    const tick = async () => {
      const results = await Promise.all([loadTasks(), loadWorkers(), loadEngine()]);
      if (activeTab === "logs") await loadLogs();
      if (cancelled) return;

      pollFailureRef.current = results.some(Boolean) ? 0 : pollFailureRef.current + 1;
      const failures = pollFailureRef.current;
      setPollPaused(failures >= 3);
      const delay =
        failures === 0 ? 10000 : Math.min(10000 * 2 ** Math.min(failures - 1, 3), 60000);
      timer = setTimeout(tick, delay);
    };

    void loadProbe();
    void tick();

    return () => {
      cancelled = true;
      aliveRef.current = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, filter, activeTab]);

  const fetchLogContent = async (taskId: string) => {
    try {
      const res = await fetch(`/api/admin/workers/logs?taskId=${taskId}`);
      if (res.ok) {
        const data = await res.json();
        setSelectedLog({ taskId, content: data.content });
      }
    } catch (error) {
      logClientError("Failed to fetch log content:", error);
    }
  };

  const handleDeleteLog = async (taskId: string) => {
    if (!confirm("Are you sure you want to delete this log?")) return;
    try {
      await fetch(`/api/admin/workers/logs?taskId=${taskId}`, { method: "DELETE" });
      void loadLogs();
      if (selectedLog?.taskId === taskId) {
        setSelectedLog(null);
      }
    } catch (error) {
      logClientError("Failed to delete log:", error);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);

    try {
      const res = await fetch("/api/admin/workers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      });

      if (res.ok) {
        void refreshCore();
        setShowModal(false);
        setFormData({
          name: "",
          taskType: "alert_check",
          priority: 5,
          maxRetries: 3,
          payload: {},
        });
      }
    } catch (error) {
      logClientError("Failed to create task:", error);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Are you sure you want to delete this task?")) return;

    try {
      await fetch("/api/admin/workers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", taskId: id }),
      });
      void refreshCore();
    } catch (error) {
      logClientError("Failed to delete task:", error);
    }
  };

  const handleCancel = async (id: string) => {
    if (!confirm("Are you sure you want to cancel this task?")) return;

    try {
      await fetch("/api/admin/workers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel", taskId: id }),
      });
      void refreshCore();
    } catch (error) {
      logClientError("Failed to cancel task:", error);
    }
  };

  const handleRunNow = async (id: string) => {
    if (!confirm("Run this task immediately?")) return;

    try {
      const res = await fetch("/api/admin/workers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "runNow", taskId: id }),
      });

      if (res.ok) {
        const data = await res.json();
        if (data.success) {
          alert(`Task executed successfully!\nResult: ${JSON.stringify(data.result || "Completed")}`);
        } else {
          alert(`Task failed: ${data.error}`);
        }
      } else {
        const data = await res.json();
        alert(`Failed to run task: ${data.error}`);
      }
      void refreshCore();
    } catch (error) {
      logClientError("Failed to run task:", error);
      alert("Failed to run task");
    }
  };

  const handleRetry = async (id: string) => {
    if (!confirm("Retry this failed task?")) return;

    try {
      const res = await fetch("/api/admin/workers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "retry", taskId: id }),
      });

      if (res.ok) {
        const data = await res.json();
        if (data.success) {
          alert(`Task retried successfully!`);
        } else {
          alert(`Retry failed: ${data.error}`);
        }
      } else {
        const data = await res.json();
        alert(`Failed to retry task: ${data.error}`);
      }
      void refreshCore();
    } catch (error) {
      logClientError("Failed to retry task:", error);
      alert("Failed to retry task");
    }
  };

  const getStatusIcon = (taskStatus: string) => {
    switch (taskStatus) {
      case "pending":
        return <span className="text-yellow-500">⏳</span>;
      case "running":
        return <span className="animate-spin text-blue-500">⟳</span>;
      case "completed":
        return <span className="text-green-500">✓</span>;
      case "failed":
        return <span className="text-red-500">✗</span>;
      default:
        return <span className="text-gray-500">-</span>;
    }
  };

  // Spec 51 Q7: an expired admin session sends the user back to sign-in.
  const authExpired =
    tasksPanel.authExpired ||
    workersPanel.authExpired ||
    enginePanel.authExpired ||
    logsPanel.authExpired ||
    probePanel.authExpired;

  useEffect(() => {
    if (authExpired) {
      router.push("/auth/signin?expired=1");
    }
  }, [authExpired, router]);

  if (status === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  if (status === "unauthenticated" || session?.user?.role !== "admin") {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">Access Denied</h2>
          <p className="text-gray-600 dark:text-gray-400">Please sign in as an admin to view this page.</p>
        </div>
      </div>
    );
  }

  const engineBadgeState = engineBadgeView(engineState, engineExplicitStop, workers, now);

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-slate-950">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Cross-navigation bar */}
        <div className="flex items-center gap-2 mb-6 p-3 bg-white dark:bg-slate-900 rounded-xl border border-gray-200 dark:border-slate-800">
          <span className="text-xs font-bold text-gray-400 dark:text-slate-600 uppercase tracking-wider mr-2">Task System:</span>
          <Link href="/admin/utils/cron" className="px-3 py-1.5 text-xs font-bold text-gray-500 dark:text-slate-400 hover:bg-gray-100 dark:hover:bg-slate-800 rounded-lg transition-colors">⏰ Cron Config</Link>
          <Link href="/admin/utils/tasks" className="px-3 py-1.5 text-xs font-bold text-gray-500 dark:text-slate-400 hover:bg-gray-100 dark:hover:bg-slate-800 rounded-lg transition-colors">📋 Tasks</Link>
          <span className="px-3 py-1.5 text-xs font-bold bg-blue-600 text-white rounded-lg">⚙️ Workers</span>
        </div>

        {authExpired && (
          <div className="mb-4 rounded-lg border border-red-300 bg-red-50 px-4 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
            Login expired. Redirecting to sign in…
          </div>
        )}

        {pollPaused && (
          <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
            Live updates paused after repeated failures — retrying with backoff.
          </div>
        )}

        <div className="flex justify-between items-center mb-6">
          <div>
            <h1 className="text-3xl font-bold text-gray-900 dark:text-white">Background Workers</h1>
            <p className="text-gray-600 dark:text-gray-400 mt-1">
              Monitor and manage async task queue
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setShowModal(true)}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-medium shadow-sm transition-all active:scale-95"
            >
              Add Task
            </button>
          </div>
        </div>

        <div className="mb-6">
          <ResilientPanel
            title="Engine"
            state={enginePanel.state}
            error={enginePanel.error}
            freshnessMs={freshnessOf(enginePanel)}
            onRetry={() => void loadEngine()}
          >
            <div className="flex flex-wrap items-center gap-3">
              <StatusBadge kind={engineBadgeState.kind} />
              {engineBadgeState.elsewhere && (
                <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
                  running on another instance · {engineBadgeState.elsewhere}
                </span>
              )}
              {engineState?.cronDaemon ? (
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  cron daemon {engineState.cronDaemon.running ? "running" : "stopped"} ·{" "}
                  {engineState.cronDaemon.registeredJobs} jobs
                </span>
              ) : (
                <span className="text-xs text-gray-500 dark:text-gray-400">cron daemon unknown</span>
              )}

              <div className="ml-auto flex flex-wrap items-center gap-2">
                {engineConfirm ? (
                  <>
                    <span className="text-xs font-medium text-gray-700 dark:text-gray-300">
                      Confirm {engineConfirm} services?
                    </span>
                    <button
                      onClick={() => void performEngineToggle(engineConfirm)}
                      disabled={enginePending}
                      className="px-3 py-1.5 text-xs font-bold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                    >
                      {enginePending ? "⟳ Working…" : "Confirm"}
                    </button>
                    <button
                      onClick={() => setEngineConfirm(null)}
                      disabled={enginePending}
                      className="px-3 py-1.5 text-xs font-bold rounded-lg border border-gray-300 dark:border-slate-700 text-gray-600 dark:text-slate-300 disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    onClick={requestEngineToggle}
                    disabled={enginePending || enginePanel.state === "loading"}
                    className={`px-4 py-2 rounded-lg font-medium flex items-center gap-2 transition-all shadow-sm disabled:opacity-50 ${engineState?.isRunning
                      ? "bg-red-50 text-red-600 border border-red-200 hover:bg-red-100"
                      : "bg-green-50 text-green-600 border border-green-200 hover:bg-green-100"
                      }`}
                  >
                    {enginePending ? (
                      <span className="animate-spin text-sm px-4">⟳</span>
                    ) : (
                      <span>{engineState?.isRunning ? "🛑 Stop Services" : "▶ Start Services"}</span>
                    )}
                  </button>
                )}
              </div>
            </div>
            {engineMessage && (
              <p
                className={`mt-2 text-xs font-medium ${engineMessage.tone === "ok" ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}
              >
                {engineMessage.text}
              </p>
            )}
          </ResilientPanel>
        </div>

        {/* Tabs */}
        <div className="flex gap-2 mb-6 border-b border-gray-200 dark:border-slate-800">
          <button
            onClick={() => setActiveTab("tasks")}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${activeTab === "tasks"
              ? "border-blue-600 text-blue-600"
              : "border-transparent text-gray-500 hover:text-gray-700"
              }`}
          >
            Tasks
          </button>
          <button
            onClick={() => setActiveTab("workers")}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${activeTab === "workers"
              ? "border-blue-600 text-blue-600"
              : "border-transparent text-gray-500 hover:text-gray-700"
              }`}
          >
            Workers
          </button>
          <button
            onClick={() => { setActiveTab("logs"); void loadLogs(); }}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${activeTab === "logs"
              ? "border-blue-600 text-blue-600"
              : "border-transparent text-gray-500 hover:text-gray-700"
              }`}
          >
            Logs
          </button>
        </div>

        {/* Logs Tab Content */}
        {activeTab === "logs" && (
          <ResilientPanel
            title="Worker Logs"
            state={logsPanel.state}
            error={logsPanel.error}
            freshnessMs={freshnessOf(logsPanel)}
            onRetry={() => void loadLogs()}
          >
            {logFiles.length === 0 ? (
              <p className="text-gray-500 dark:text-gray-400">No log files found</p>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Log files list */}
                <div>
                  <h3 className="text-sm font-medium text-gray-500 dark:text-gray-400 mb-2">Available Logs</h3>
                  <div className="space-y-2 max-h-96 overflow-y-auto">
                    {logFiles.map((file) => (
                      <div
                        key={file.taskId}
                        className={`p-3 rounded-lg border cursor-pointer ${selectedLog?.taskId === file.taskId
                          ? "border-blue-500 bg-blue-50 dark:bg-blue-900/20"
                          : "border-gray-200 dark:border-slate-700 hover:bg-gray-50 dark:hover:bg-slate-800"
                          }`}
                        onClick={() => fetchLogContent(file.taskId)}
                      >
                        <div className="flex justify-between items-start">
                          <div>
                            <div className="font-medium text-gray-900 dark:text-white">{file.taskId}</div>
                            <div className="text-xs text-gray-500">
                              {(file.size / 1024).toFixed(2)} KB • {new Date(file.created).toLocaleString()}
                            </div>
                          </div>
                          <button
                            onClick={(e) => { e.stopPropagation(); handleDeleteLog(file.taskId); }}
                            className="p-1 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                            </svg>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Log content viewer */}
                <div>
                  <div className="flex justify-between items-center mb-2">
                    <h3 className="text-sm font-medium text-gray-500 dark:text-gray-400">Log Content</h3>
                    {selectedLog && (
                      <button
                        onClick={() => {
                          const blob = new Blob([selectedLog.content], { type: "text/plain" });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement("a");
                          a.href = url;
                          a.download = `${selectedLog.taskId}.log`;
                          a.click();
                          URL.revokeObjectURL(url);
                        }}
                        className="px-3 py-1 text-sm bg-green-600 hover:bg-green-700 text-white rounded"
                      >
                        Export
                      </button>
                    )}
                  </div>
                  <div className="bg-gray-900 dark:bg-black rounded-lg p-4 max-h-96 overflow-auto">
                    {selectedLog ? (
                      <pre className="text-xs text-green-400 font-mono whitespace-pre-wrap">
                        {selectedLog.content}
                      </pre>
                    ) : (
                      <p className="text-gray-500 text-sm">Select a log file to view its contents</p>
                    )}
                  </div>
                </div>
              </div>
            )}
          </ResilientPanel>
        )}

        {/* Worker Nodes - Show for tasks and workers tabs */}
        {(activeTab === "tasks" || activeTab === "workers") && (
          <div className="mb-8">
            <ResilientPanel
              title="Active Workers"
              state={workersPanel.state}
              error={workersPanel.error}
              freshnessMs={freshnessOf(workersPanel)}
              onRetry={() => void loadWorkers()}
            >
            {leaderWorkers.length > 0 && (
              <div className="mb-4">
                <h3 className="text-sm font-medium text-gray-500 dark:text-gray-400 mb-2">Scheduler Leadership</h3>
                <div className="flex flex-wrap gap-2">
                  {leaderWorkers.map((worker) => {
                    const role = worker.workerId.replace("leader-", "");
                    const ageMs = now - new Date(worker.lastHeartbeat).getTime();
                    const fresh = Number.isFinite(ageMs) && ageMs < 10 * 60_000;
                    const roleLabel =
                      role === "worker" ? "Worker engine"
                      : role === "cron-daemon" ? "Cron daemon"
                      : role === "sqlite-sync" ? "SQLite sync"
                      : role;
                    return (
                      <span
                        key={worker.workerId}
                        className="px-2 py-1 text-xs font-medium rounded-full bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800"
                        title={`${role} leader`}
                      >
                        {roleLabel}: {worker.workerName ?? "unknown"}
                        <span className={`ml-1 ${fresh ? "text-emerald-600 dark:text-emerald-400" : "text-red-500 dark:text-red-400"}`}>
                          {fresh ? "● holding" : "● stale"}
                        </span>
                      </span>
                    );
                  })}
                </div>
              </div>
            )}
            {activeWorkers.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 rounded-lg p-6 border border-gray-200 dark:border-slate-800 text-center text-gray-500">
                No workers connected. Workers will appear here when they check in.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {activeWorkers.map((worker) => (
                  <div
                    key={worker.workerId}
                    className="bg-white dark:bg-slate-900 rounded-lg p-4 border border-gray-200 dark:border-slate-800"
                  >
                    <div className="flex items-center justify-between mb-2">
                      <span className="font-medium text-gray-900 dark:text-white">
                        {worker.workerName || worker.workerId.slice(0, 8)}
                      </span>
                      <span className={`px-2 py-1 text-xs font-medium rounded-full ${worker.status === "idle" ? "bg-green-100 text-green-800" : "bg-yellow-100 text-yellow-800"}`}>
                        {worker.status}
                      </span>
                    </div>
                    <div className="text-sm text-gray-500">
                      <div>Completed: {worker.tasksCompleted}</div>
                      <div>Failed: {worker.tasksFailed}</div>
                      <div>Last heartbeat: {new Date(worker.lastHeartbeat).toLocaleTimeString()}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
            </ResilientPanel>
          </div>
        )}

        {/* v3.49.0 (Spec 28) — Accelerate connectivity probe */}
        {(activeTab === "tasks" || activeTab === "workers") && (
          <div className="mb-8">
            <ResilientPanel
              title="Accelerate Connectivity"
              state={probePanel.state}
              error={probePanel.error}
              freshnessMs={freshnessOf(probePanel)}
              onRetry={() => void loadProbe(true)}
            >
              <div className="mb-3 flex justify-end">
                <button
                  onClick={() => void loadProbe(true)}
                  disabled={probeLoading}
                  className="px-3 py-1.5 text-xs font-bold rounded-lg border border-gray-300 dark:border-slate-700 text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-50"
                >
                  {probeLoading ? "Testing…" : "⚡ Test now"}
                </button>
              </div>
              {probe ? (
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
                  <span className={`px-2 py-1 text-xs font-medium rounded-full ${PROBE_BADGE[probe.state]}`}>
                    {probe.state === "ok" ? "Reachable"
                      : probe.state === "unreachable" ? "Unreachable"
                      : probe.state === "open" ? "Breaker open"
                      : "Unknown"}
                  </span>
                  {probe.state === "ok" && probe.latencyMs !== null && (
                    <span className="text-gray-600 dark:text-gray-400">SELECT 1 · {probe.latencyMs} ms</span>
                  )}
                  {probe.state === "unreachable" && (
                    <span className="text-red-600 dark:text-red-400">Stale-task sweeps are paused until Accelerate recovers</span>
                  )}
                  {probe.state === "open" && (
                    <span className="text-amber-600 dark:text-amber-400">Plan-limit hold — reads disabled</span>
                  )}
                  <span className="text-gray-500">{new Date(probe.checkedAt).toLocaleString()}</span>
                </div>
              ) : (
                <p className="text-sm text-gray-500">No probe result yet — runs automatically with the scheduler.</p>
              )}
            </ResilientPanel>
          </div>
        )}

        {/* Category Filter */}
        <div className="flex gap-2 mb-6">
          {(["all", "cron", "async", "regular"] as const).map((category) => (
            <button
              key={category}
              onClick={() => setCategoryFilter(category)}
              className={`px-3 py-1.5 text-xs font-medium rounded-full transition-colors ${categoryFilter === category
                ? "bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200"
                : "bg-gray-100 text-gray-600 dark:bg-slate-800 dark:text-gray-400 hover:bg-gray-200"
                }`}
            >
              {category === "all" ? "All Categories" : category.charAt(0).toUpperCase() + category.slice(1)}
            </button>
          ))}
        </div>

        {/* Stats - Only show for tasks tab; hide rather than show zeros when the source is unavailable */}
        {tasksPanel.state !== "unavailable" && !(tasksPanel.state === "error" && tasks.length === 0) && (
        <div className="grid grid-cols-1 md:grid-cols-5 gap-4 mb-8">
          <button
            onClick={() => setFilter("all")}
            className={`bg-white dark:bg-slate-900 rounded-lg p-4 border ${filter === "all" ? "border-blue-500 ring-2 ring-blue-200" : "border-gray-200 dark:border-slate-800"}`}
          >
            <div className="text-2xl font-bold text-gray-900 dark:text-white">{tasks.length}</div>
            <div className="text-sm text-gray-500">Total</div>
          </button>
          <button
            onClick={() => setFilter("pending")}
            className={`bg-white dark:bg-slate-900 rounded-lg p-4 border ${filter === "pending" ? "border-yellow-500 ring-2 ring-yellow-200" : "border-gray-200 dark:border-slate-800"}`}
          >
            <div className="text-2xl font-bold text-yellow-600">{tasks.filter((t) => t.status === "pending").length}</div>
            <div className="text-sm text-gray-500">Pending</div>
          </button>
          <button
            onClick={() => setFilter("running")}
            className={`bg-white dark:bg-slate-900 rounded-lg p-4 border ${filter === "running" ? "border-blue-500 ring-2 ring-blue-200" : "border-gray-200 dark:border-slate-800"}`}
          >
            <div className="text-2xl font-bold text-blue-600">{tasks.filter((t) => t.status === "running").length}</div>
            <div className="text-sm text-gray-500">Running</div>
          </button>
          <button
            onClick={() => setFilter("completed")}
            className={`bg-white dark:bg-slate-900 rounded-lg p-4 border ${filter === "completed" ? "border-green-500 ring-2 ring-green-200" : "border-gray-200 dark:border-slate-800"}`}
          >
            <div className="text-2xl font-bold text-green-600">{tasks.filter((t) => t.status === "completed").length}</div>
            <div className="text-sm text-gray-500">Completed</div>
          </button>
          <button
            onClick={() => setFilter("failed")}
            className={`bg-white dark:bg-slate-900 rounded-lg p-4 border ${filter === "failed" ? "border-red-500 ring-2 ring-red-200" : "border-gray-200 dark:border-slate-800"}`}
          >
            <div className="text-2xl font-bold text-red-600">{tasks.filter((t) => t.status === "failed").length}</div>
            <div className="text-sm text-gray-500">Failed</div>
          </button>
        </div>
        )}

        {/* Tasks List */}
        <ResilientPanel
          title="Task Queue"
          state={tasksPanel.state}
          error={tasksPanel.error}
          freshnessMs={freshnessOf(tasksPanel)}
          onRetry={() => void loadTasks()}
        >
        {tasks.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-lg p-12 text-center">
            <svg className="w-16 h-16 text-gray-400 mx-auto mb-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
            </svg>
            <p className="text-gray-500 dark:text-gray-400">No tasks in queue</p>
          </div>
        ) : (
          <div className="bg-white dark:bg-slate-900 rounded-lg border border-gray-200 dark:border-slate-800 overflow-hidden">
            <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
              <thead className="bg-gray-50 dark:bg-slate-800">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Timestamp</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Status</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Name</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Type</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Priority</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Retries</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                {tasks.map((task) => (
                  <tr key={task.id} className="hover:bg-gray-50 dark:hover:bg-slate-800/50">
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500 dark:text-gray-400">
                      {new Date(task.createdAt).toLocaleString("en-IN", {
                        day: "2-digit",
                        month: "2-digit",
                        year: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                        hour12: true,
                      })}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span className={`px-2 py-1 text-xs font-medium rounded-full ${STATUS_COLORS[task.status]}`}>
                        {getStatusIcon(task.status)} {task.status}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-sm text-gray-900 dark:text-white font-medium">
                      {task.name}
                      {task.error && (
                        <div className="text-xs text-red-500 truncate max-w-xs">{task.error}</div>
                      )}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                      {TASK_TYPES.find((t) => t.value === task.taskType)?.label || task.taskType}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                      {task.priority}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                      {task.retryCount}/{task.maxRetries}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm">
                      <div className="flex items-center gap-2 flex-wrap">
                        {/* Run Now - for pending or failed tasks */}
                        {(task.status === "pending" || task.status === "failed") && (
                          <button
                            onClick={() => handleRunNow(task.id)}
                            className="px-2 py-1 text-xs font-medium bg-green-100 text-green-700 hover:bg-green-200 rounded transition-colors"
                          >
                            ▶ Run Now
                          </button>
                        )}

                        {/* Retry - only for failed tasks */}
                        {task.status === "failed" && (
                          <button
                            onClick={() => handleRetry(task.id)}
                            className="px-2 py-1 text-xs font-medium bg-blue-100 text-blue-700 hover:bg-blue-200 rounded transition-colors"
                          >
                            ↻ Retry
                          </button>
                        )}

                        {/* Cancel - for pending or running tasks */}
                        {(task.status === "pending" || task.status === "running") && (
                          <button
                            onClick={() => handleCancel(task.id)}
                            className="px-2 py-1 text-xs font-medium bg-yellow-100 text-yellow-700 hover:bg-yellow-200 rounded transition-colors"
                          >
                            ✕ Cancel
                          </button>
                        )}

                        {/* Delete - for completed, failed, or cancelled tasks */}
                        {(task.status === "completed" || task.status === "failed" || task.status === "cancelled") && (
                          <button
                            onClick={() => handleDelete(task.id)}
                            className="px-2 py-1 text-xs font-medium bg-red-100 text-red-700 hover:bg-red-200 rounded transition-colors"
                          >
                            🗑 Delete
                          </button>
                        )}

                        <Link
                          href={`/admin/utils/tasks?taskId=${task.id}`}
                          className="px-2 py-1 text-xs font-medium text-blue-600 hover:text-blue-800 hover:bg-blue-50 rounded transition-colors"
                        >
                          Details →
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        </ResilientPanel>

        {/* Modal */}
        {showModal && (
          <div className="fixed inset-0 z-50 overflow-y-auto">
            <div className="flex min-h-screen items-center justify-center p-4">
              <div className="fixed inset-0 bg-black bg-opacity-50" onClick={() => setShowModal(false)}></div>
              <div className="relative bg-white dark:bg-slate-900 rounded-lg shadow-xl max-w-lg w-full">
                <div className="px-6 py-4 border-b border-gray-200 dark:border-slate-800">
                  <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Create Task</h3>
                </div>
                <form onSubmit={handleSubmit}>
                  <div className="p-6 space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        Task Name
                      </label>
                      <input
                        type="text"
                        value={formData.name}
                        onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                        required
                        className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-slate-800 text-gray-900 dark:text-white"
                        placeholder="Alert Check Task"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        Task Type
                      </label>
                      <select
                        value={formData.taskType}
                        onChange={(e) => setFormData({ ...formData, taskType: e.target.value })}
                        className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-slate-800 text-gray-900 dark:text-white"
                      >
                        {TASK_TYPES.map((type) => (
                          <option key={type.value} value={type.value}>
                            {type.label} - {type.description}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                          Priority (1-10)
                        </label>
                        <input
                          type="number"
                          min="1"
                          max="10"
                          value={formData.priority}
                          onChange={(e) => setFormData({ ...formData, priority: parseInt(e.target.value) })}
                          className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-slate-800 text-gray-900 dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                          Max Retries
                        </label>
                        <input
                          type="number"
                          min="0"
                          max="10"
                          value={formData.maxRetries}
                          onChange={(e) => setFormData({ ...formData, maxRetries: parseInt(e.target.value) })}
                          className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-slate-800 text-gray-900 dark:text-white"
                        />
                      </div>
                    </div>
                  </div>
                  <div className="px-6 py-4 border-t border-gray-200 dark:border-slate-800 flex justify-end gap-3">
                    <button
                      type="button"
                      onClick={() => setShowModal(false)}
                      className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
                    >
                      {saving ? "Creating..." : "Create Task"}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
