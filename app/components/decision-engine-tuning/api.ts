"use client";

// Spec 54 T5: shared helpers for the tuning UI panels.
import { useCallback, useEffect, useState } from "react";

interface ErrorEnvelope {
  success?: boolean;
  error?: string;
}

async function readJson(res: Response): Promise<unknown> {
  return res.json().catch(() => null);
}

/** GET an admin tuning route that wraps its payload in `{ success, data }`. */
export async function getApiData<T>(path: string): Promise<T> {
  const res = await fetch(path, { cache: "no-store" });
  const json = (await readJson(res)) as ({ data?: T } & ErrorEnvelope) | null;
  if (!res.ok || !json?.success || json.data === undefined) {
    throw new Error(json?.error || `Request failed (HTTP ${res.status})`);
  }
  return json.data;
}

/** GET a route that returns `{ success, ...payload }` directly (performance list). */
export async function getApiRaw<T extends ErrorEnvelope>(path: string): Promise<T> {
  const res = await fetch(path, { cache: "no-store" });
  const json = (await readJson(res)) as T | null;
  if (!res.ok || !json || json.success === false) {
    throw new Error(json?.error || `Request failed (HTTP ${res.status})`);
  }
  return json;
}

export interface Remote<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/** Independent per-panel fetch state: one panel never blanks another. */
export function useRemote<T>(url: string | null, mode: "data" | "raw" = "data"): Remote<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(Boolean(url));
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!url) {
      setData(null);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    const request =
      mode === "raw"
        ? getApiRaw<T & ErrorEnvelope>(url)
        : getApiData<T>(url);
    request
      .then((value) => {
        if (!cancelled) setData(value);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [url, mode, reloadKey]);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  return { data, loading, error, reload };
}

export function useApiData<T>(url: string | null): Remote<T> {
  return useRemote<T>(url, "data");
}

export function useApiRaw<T extends ErrorEnvelope>(url: string | null): Remote<T> {
  return useRemote<T>(url, "raw");
}

export function formatMoney(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `₹${value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatSignedPct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

/** Fraction (0..1) as a percentage, or an honest INSUFFICIENT DATA label. */
export function formatFraction(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "INSUFFICIENT DATA";
  return `${(value * 100).toFixed(1)}%`;
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

/** UTC instants covering one IST calendar day (the series buckets are IST days). */
export function istDayRange(date: string): { from: string; to: string } {
  const start = Date.parse(`${date}T00:00:00+05:30`);
  if (Number.isNaN(start)) return { from: date, to: date };
  const dayMs = 86_400_000;
  return { from: new Date(start).toISOString(), to: new Date(start + dayMs - 1).toISOString() };
}
