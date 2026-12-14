import fs from "fs";
import { test, expect, type ConsoleMessage, type Page } from "@playwright/test";

/**
 * Spec 50 §8/§12 + Spec 54 T5 — Decision Engine Tuning admin UI.
 *
 * Chrome only by user decision (Firefox/WebKit not needed). The admin APIs are
 * ROUTE-MOCKED with the current shapes because the server routes are owned by a
 * separate stream and may not exist while this spec runs. Assertions stay on
 * the UI contract: the Daily/Swing tablist, the scoped control types, the
 * honest INSUFFICIENT DATA state, read-only behaviour when the feature flag is
 * disabled, responsive layout, and zero console errors. No live NSE values are
 * asserted.
 *
 * ACCESS: logs in as the documented sandbox demo user (no secret needed) and
 * stubs /api/auth/session to an admin role, because every admin API is already
 * mocked and this spec exercises the tuning UI, not the auth gate.
 *
 * Run:
 *   npx playwright test e2e/decision-engine-tuning.spec.ts --project=chromium
 */

test.use({ storageState: { cookies: [], origins: [] } });

// Auth posts are heavy on the single-threaded dev server — run in series.
test.describe.configure({ mode: "serial" });

const demoEmail = process.env.E2E_DEMO_EMAIL || "demo@tradenext6.app";
const demoPassword = process.env.E2E_DEMO_PASSWORD || "demo123";

const SNAPSHOT_DIR = ".playwright-cli/snapshots";

function param(overrides: Record<string, unknown>) {
  return {
    unit: "%",
    source: "lib/services/ai/fallbackAnalysis.ts",
    affects: ["daily", "swing"],
    baseline: 40,
    min: 0,
    max: 100,
    step: 1,
    default: 40,
    available: true,
    ...overrides,
  };
}

const PARAMS = [
  param({ key: "FALLBACK_MIN_CONFIDENCE", label: "Fallback min confidence", current: 40 }),
  param({ key: "FALLBACK_MAX_CONFIDENCE", label: "Fallback max confidence", current: 65, baseline: 65 }),
];

function configBody(scope: string) {
  return {
    success: true,
    data: {
      version: 3,
      paramSetId: "ps_baseline_1",
      params: PARAMS,
      scope,
      featureFlag: "disabled",
      history: [{ id: "ps_baseline_1", version: 3, status: "active" }],
    },
  };
}

function insufficientBody(scope: string) {
  return {
    success: true,
    data: {
      scope,
      cards: [
        { key: "totalRuns", label: "Total Runs", value: 0 },
        { key: "activeTrackers", label: "Active Trackers", value: 0 },
      ],
      series: [],
      seriesKind: scope === "swing" ? "swing-cohort" : "daily-transitions",
      attribution: "aggregate",
      status: "insufficient-data",
      reason: "No eligible terminal rows with realized return.",
    },
  };
}

function okAnalyticsBody(scope: string) {
  return {
    success: true,
    data: {
      scope,
      cards: [
        { key: "totalRuns", label: "Total Runs", value: 12 },
        { key: "activeTrackers", label: "Active Trackers", value: 4 },
        { key: "targetAchieved", label: "Target Achieved", value: 6 },
        { key: "stopLossHit", label: "Stop Loss Hit", value: 2 },
      ],
      series: [
        { date: "2026-12-01", runs: 2, active: 1, targetHit: 1, stopHit: 0, expired: 0, hitRate: 1 },
        { date: "2026-12-02", runs: 1, active: 2, targetHit: 0, stopHit: 1, expired: 0, hitRate: 0 },
      ],
      seriesKind: scope === "swing" ? "swing-cohort" : "daily-transitions",
      attribution: "aggregate",
      status: "ok",
    },
  };
}

/** Demo login with the CSRF double-submit race recovery from auth.setup.ts (Lesson 137). */
async function loginAsDemo(page: Page) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    await page.getByPlaceholder("you@example.com").fill(demoEmail);
    await page.getByPlaceholder("••••••••").fill(demoPassword);
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    try {
      await expect(page).toHaveURL(/\/$/, { timeout: 15_000 });
      return;
    } catch (e) {
      if (attempt === 3) throw e;
      // A visible "Invalid email or password" banner after the first submit is
      // the CSRF token race: the jar is coherent now, so resubmit directly.
      const banner = await page.getByText("Invalid email or password").isVisible().catch(() => false);
      if (!banner) {
        // Stalled response: reload lands on / if the session cookie was set.
        await page.reload();
        try {
          await expect(page).toHaveURL(/\/$/, { timeout: 5_000 });
          return;
        } catch {
          /* still on /auth/signin */
        }
      }
    }
  }
}

function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  // Only network-layer resource-load noise from the dev server's external
  // fetches is ignored; every other console error stays strict.
  const ignored = /^Failed to load resource: net::ERR_(HTTP2_PROTOCOL_ERROR|CONNECTION_RESET|CONNECTION_REFUSED)$/;
  page.on("console", (msg: ConsoleMessage) => {
    if (msg.type() === "error" && !ignored.test(msg.text())) errors.push(msg.text());
  });
  return errors;
}

async function openTuning(
  page: Page,
  analyticsBody: (scope: string) => unknown = insufficientBody,
) {
  await page.goto("/auth/signin");
  await loginAsDemo(page);

  // The real cookie is the demo user; the UI only reads the session through
  // this endpoint, so an admin role keeps the admin layout rendered.
  await page.route("**/api/auth/session*", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: { id: "e2e-admin", name: "E2E Admin", email: "admin@tradenext6.app", role: "admin" },
        expires: "2099-01-01T00:00:00.000Z",
      }),
    }),
  );

  await page.route("**/api/admin/decision-engine-tuning/config*", (r) => {
    const scope = new URL(r.request().url()).searchParams.get("scope") ?? "daily";
    return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(configBody(scope)) });
  });
  await page.route("**/api/admin/decision-engine-tuning/analytics*", (r) => {
    const scope = new URL(r.request().url()).searchParams.get("scope") ?? "daily";
    return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(analyticsBody(scope)) });
  });

  await page.goto("/admin/decision-engine-tuning");
  await expect(page.getByRole("heading", { name: "Decision Engine Tuning" })).toBeVisible({ timeout: 30_000 });
}

async function screenshot(page: Page, state: string, width: number) {
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  await page.screenshot({ path: `${SNAPSHOT_DIR}/decision-tuning-${state}-${width}.png`, fullPage: true });
}

test("renders the Daily/Swing tabs, controls, INSUFFICIENT DATA, and read-only state", async ({ page }) => {
  const consoleErrors = collectConsoleErrors(page);
  await openTuning(page);

  // Daily/Swing tablist replaces the old Scope combobox.
  await expect(page.getByRole("tab", { name: "Daily" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab", { name: "Swing" })).toHaveAttribute("aria-selected", "false");

  // select controls (parameter, chart metric) render
  await expect(page.getByRole("combobox", { name: "Parameter" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Chart metric" })).toBeVisible();

  // slider + numeric input exist, share the parameter value, and are disabled while the flag is off
  const slider = page.locator('input[type="range"]');
  const number = page.locator('input[type="number"]');
  await expect(slider).toBeVisible();
  await expect(number).toBeVisible();
  await expect(slider).toBeDisabled();
  await expect(number).toBeDisabled();
  await expect(number).toHaveValue("40");

  // honest insufficient-data state: no chart, no invented number
  const insufficient = page.getByTestId("analytics-insufficient");
  await expect(insufficient).toBeVisible();
  await expect(insufficient).toContainText("INSUFFICIENT DATA");
  await expect(page.getByTestId("performance-chart")).toHaveCount(0);
  await expect(page.getByTestId("card-hitRate")).toContainText("INSUFFICIENT DATA");

  // read-only: the feature flag is disabled, so no tuning action is available
  await expect(page.getByText(/Feature flag/)).toContainText("disabled");
  await expect(page.getByRole("button", { name: "Validate (dry run)" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Rollback to selected version" })).toBeDisabled();

  await screenshot(page, "insufficient-data", 1440);

  expect(consoleErrors).toEqual([]);
});

test("draws the chart only when the analytics series has data, with the table fallback", async ({ page }) => {
  const consoleErrors = collectConsoleErrors(page);
  await openTuning(page, okAnalyticsBody);

  const chart = page.getByTestId("performance-chart");
  await expect(chart).toBeVisible();
  await expect(chart.locator("svg")).toBeVisible();
  await expect(page.getByTestId("analytics-insufficient")).toHaveCount(0);

  // accessible table fallback mirrors the series
  await expect(page.getByRole("columnheader", { name: "Hit rate" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "2026-12-01" })).toContainText("100.0%");
  await expect(page.getByTestId("point-2026-12-01")).toBeVisible();

  // cards + derived hit rate
  await expect(page.getByTestId("card-targetAchieved")).toContainText("6");
  await expect(page.getByTestId("card-hitRate")).toContainText("75.0%");

  // attribution is stated honestly
  await expect(page.getByText(/Attribution:/)).toContainText("aggregate (no active window)");

  // The flag is still disabled in the mock: controls must stay read-only.
  await expect(page.locator('input[type="range"]')).toBeDisabled();

  await screenshot(page, "chart", 1440);

  expect(consoleErrors).toEqual([]);
});

test.describe("Decision tuning — mobile viewport", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("no horizontal overflow at 375px and states stay reachable", async ({ page }) => {
    const consoleErrors = collectConsoleErrors(page);
    await openTuning(page);

    await expect(page.getByRole("tab", { name: "Daily" })).toBeVisible();
    await expect(page.getByTestId("analytics-insufficient")).toBeVisible();
    await expect(page.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);

    await screenshot(page, "insufficient-data", 375);

    expect(consoleErrors).toEqual([]);
  });
});
