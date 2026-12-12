import fs from "fs";
import { test, expect, type ConsoleMessage, type Page } from "@playwright/test";

/**
 * Spec 50 §8/§12 — Decision Engine Tuning admin UI.
 *
 * Chrome only by user decision (Firefox/WebKit not needed). The admin APIs are
 * ROUTE-MOCKED with the §7 shapes because the server routes are owned by a
 * separate stream and may not exist while this spec runs. Assertions stay on
 * the UI contract: the four chosen control types, the honest INSUFFICIENT DATA
 * state, Phase B read-only behaviour, responsive layout, and zero console errors.
 * No live NSE values are asserted.
 *
 * SECURITY: admin credentials come from the environment only
 * (E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD, falling back to ADMIN_EMAIL /
 * ADMIN_PASSWORD). With none present the whole spec skips with a clear reason.
 *
 * Run:
 *   npx playwright test e2e/decision-engine-tuning.spec.ts --project=chromium
 */

test.use({ storageState: { cookies: [], origins: [] } });

// Auth posts are heavy on the single-threaded dev server — run in series.
test.describe.configure({ mode: "serial" });

const adminEmail = process.env.E2E_ADMIN_EMAIL || process.env.ADMIN_EMAIL || "";
const adminPassword = process.env.E2E_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD || "";

test.skip(
  !adminEmail || !adminPassword,
  "Decision tuning tests need E2E_ADMIN_EMAIL/E2E_ADMIN_PASSWORD (or ADMIN_EMAIL/ADMIN_PASSWORD from .env)",
);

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
    },
  };
}

function insufficientBody(scope: string) {
  return {
    success: true,
    data: {
      scope,
      sampleCount: 0,
      status: "insufficient-data",
      reason: "No eligible terminal rows with realized return.",
    },
  };
}

function okMetricsBody(scope: string) {
  return {
    success: true,
    data: {
      scope,
      sampleCount: 12,
      hitRate: 0.5,
      averageReturnPct: 2.4,
      status: "ok",
      reason: "Aggregate only; not attributable to a parameter version.",
    },
  };
}

/** Admin login with the dev-server stall recovery used by the other admin spec. */
async function loginAsAdmin(page: Page) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    await page.getByPlaceholder("you@example.com").fill(adminEmail);
    await page.getByPlaceholder("••••••••").fill(adminPassword);
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    try {
      await expect(page).toHaveURL(/\/$/, { timeout: attempt === 1 ? 12_000 : 45_000 });
      return;
    } catch (e) {
      if (attempt === 3) throw e;
      await page.reload();
      try {
        await expect(page).toHaveURL(/\/$/, { timeout: 5_000 });
        return;
      } catch {
        /* still on /auth/signin — re-submit */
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

async function openTuning(page: Page, metricsBody: (scope: string) => unknown = insufficientBody) {
  await page.goto("/auth/signin");
  await loginAsAdmin(page);

  await page.route("**/api/admin/decision-engine-tuning/config*", (r) => {
    const scope = new URL(r.request().url()).searchParams.get("scope") ?? "daily";
    return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(configBody(scope)) });
  });
  await page.route("**/api/admin/decision-engine-tuning/metrics*", (r) => {
    const scope = new URL(r.request().url()).searchParams.get("scope") ?? "daily";
    return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(metricsBody(scope)) });
  });

  await page.goto("/admin/decision-engine-tuning");
  await expect(page.getByRole("heading", { name: "Decision Engine Tuning" })).toBeVisible({ timeout: 30_000 });
}

async function screenshot(page: Page, state: string, width: number) {
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  await page.screenshot({ path: `${SNAPSHOT_DIR}/decision-tuning-${state}-${width}.png`, fullPage: true });
}

test("renders select/slider/input, INSUFFICIENT DATA, and read-only Phase B controls", async ({ page }) => {
  const consoleErrors = collectConsoleErrors(page);
  await openTuning(page);

  // select controls (scope, parameter, chart metric)
  await expect(page.getByRole("combobox", { name: "Scope" })).toHaveValue("daily");
  await expect(page.getByRole("combobox", { name: "Parameter" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Chart metric" })).toBeVisible();

  // slider + numeric input exist, share the parameter value, and are disabled in Phase B
  const slider = page.locator('input[type="range"]');
  const number = page.locator('input[type="number"]');
  await expect(slider).toBeVisible();
  await expect(number).toBeVisible();
  await expect(slider).toBeDisabled();
  await expect(number).toBeDisabled();
  await expect(number).toHaveValue("40");

  // honest insufficient-data state: no chart, no numeric claim
  const insufficient = page.getByTestId("tuning-insufficient");
  await expect(insufficient).toBeVisible();
  await expect(insufficient).toContainText("INSUFFICIENT DATA");
  await expect(page.getByTestId("tuning-chart")).toHaveCount(0);

  // Phase B: no tuning action is available
  await expect(page.getByText("Read-only (Phase B)")).toBeVisible();
  await expect(page.getByRole("button", { name: "Validate (dry run)" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Rollback", exact: true })).toBeDisabled();

  // accessible table fallback mirrors the metrics contract
  await expect(page.getByRole("row").filter({ hasText: "Hit rate" })).toContainText("—");
  await expect(page.getByRole("row").filter({ hasText: "Samples" })).toContainText("0");

  await screenshot(page, "insufficient-data", 1440);

  expect(consoleErrors).toEqual([]);
});

test("draws the chart only when metrics are attributable, with the table fallback", async ({ page }) => {
  const consoleErrors = collectConsoleErrors(page);
  await openTuning(page, okMetricsBody);

  const chart = page.getByTestId("tuning-chart");
  await expect(chart).toBeVisible();
  await expect(chart.locator("svg")).toBeVisible();
  await expect(page.getByTestId("tuning-insufficient")).toHaveCount(0);

  await expect(page.getByRole("row").filter({ hasText: "Hit rate" })).toContainText("50.00%");
  await expect(page.getByRole("row").filter({ hasText: "Average return" })).toContainText("2.40%");
  await expect(page.getByText("Aggregate only; not attributable to a parameter version.")).toBeVisible();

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

    await expect(page.getByRole("combobox", { name: "Scope" })).toBeVisible();
    await expect(page.getByTestId("tuning-insufficient")).toBeVisible();
    await expect(page.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);

    await screenshot(page, "insufficient-data", 375);

    expect(consoleErrors).toEqual([]);
  });
});
