// lib/__tests__/pool-limits.test.ts
//
// Serverless pg pool cap: each Netlify lambda creates its own pool, so the
// per-instance max must be small enough that the fleet cannot hit 53300.
// Tested via the pure resolver (env + detector as inputs), not pool mock calls.

import { resolveDbPoolLimits } from "@/lib/db-guard";

describe("resolveDbPoolLimits", () => {
  it("caps a Netlify/serverless instance at max 2, min 0", () => {
    expect(resolveDbPoolLimits({}, true)).toEqual({ max: 2, min: 0 });
  });

  it("keeps the local/dev pool at max 5, min 1", () => {
    expect(resolveDbPoolLimits({}, false)).toEqual({ max: 5, min: 1 });
  });

  it("honors a positive integer PRISMA_DB_POOL_MAX override", () => {
    expect(resolveDbPoolLimits({ PRISMA_DB_POOL_MAX: "3" }, true)).toEqual({ max: 3, min: 0 });
    expect(resolveDbPoolLimits({ PRISMA_DB_POOL_MAX: "7" }, false)).toEqual({ max: 7, min: 1 });
  });

  it("ignores invalid overrides (empty, zero, fractional, non-numeric)", () => {
    expect(resolveDbPoolLimits({ PRISMA_DB_POOL_MAX: "" }, true).max).toBe(2);
    expect(resolveDbPoolLimits({ PRISMA_DB_POOL_MAX: "0" }, true).max).toBe(2);
    expect(resolveDbPoolLimits({ PRISMA_DB_POOL_MAX: "2.5" }, true).max).toBe(2);
    expect(resolveDbPoolLimits({ PRISMA_DB_POOL_MAX: "abc" }, true).max).toBe(2);
  });
});
