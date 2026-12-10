// lib/__tests__/db-raw.test.ts
//
// Unit coverage for the raw-lane helper. db8 and the codec `param` helper are
// mocked, so no database is needed.

jest.mock("@/lib/prisma", () => {
  const rowBuild = jest.fn(() => ({ kind: "row-plan" }));
  const returnsRow = jest.fn(() => ({ build: rowBuild }));
  const countBuild = jest.fn(() => ({ kind: "count-plan" }));
  const affectedCount = jest.fn(() => ({ build: countBuild }));
  const sql = jest.fn(() => ({ returnsRow, affectedCount }));
  const toArray = jest.fn(async () => [{ id: 1 }]);
  const query = jest.fn(() => ({ toArray }));
  const execute = jest.fn(async () => ({ affectedRows: 3 }));
  const poolQuery = jest.fn(async () => ({ rows: [{ n: 1 }] }));
  const getPrisma8Pool = jest.fn(() => ({ query: poolQuery }));
  return {
    __esModule: true,
    db8: { raw: { sql }, query, execute },
    getPrisma8Pool,
    __mocks: {
      sql,
      returnsRow,
      rowBuild,
      affectedCount,
      countBuild,
      query,
      toArray,
      execute,
      getPrisma8Pool,
      poolQuery,
    },
  };
});

import {
  codecParam,
  dynamicRawExecute,
  dynamicRawQuery,
  executeRaw,
  queryRaw,
  rawExecutePlan,
  rawQueryPlan,
} from "@/lib/db-raw";

const mocks = require("@/lib/prisma").__mocks as Record<string, jest.Mock>;

beforeEach(() => {
  jest.clearAllMocks();
});

describe("rawQueryPlan / queryRaw", () => {
  it("builds a fixed-SQL plan with parameters and declared codecs", async () => {
    const plan = rawQueryPlan({ id: "pg/int4@1" })`SELECT id FROM t WHERE id = ${7}`;

    expect(mocks.sql).toHaveBeenCalledTimes(1);
    const [strings, ...values] = mocks.sql.mock.calls[0];
    expect(strings).toEqual(["SELECT id FROM t WHERE id = ", ""]);
    expect(values).toEqual([7]);
    expect(mocks.returnsRow).toHaveBeenCalledWith({ id: "pg/int4@1" });
    expect(mocks.rowBuild).toHaveBeenCalledTimes(1);
    expect(plan).toEqual({ kind: "row-plan" });

    await expect(queryRaw(plan)).resolves.toEqual([{ id: 1 }]);
    expect(mocks.query).toHaveBeenCalledWith(plan);
    expect(mocks.toArray).toHaveBeenCalledTimes(1);
  });
});

describe("codecParam", () => {
  it("passes the value through when no public param helper is available", () => {
    const value = ["A", "B"];
    expect(codecParam(value, { codecId: "pg/text@1" })).toBe(value);
  });
});

describe("rawExecutePlan / executeRaw", () => {
  it("builds an affected-count plan and executes it", async () => {
    const plan = rawExecutePlan`UPDATE t SET x = ${1} WHERE id = ${2}`;

    expect(mocks.affectedCount).toHaveBeenCalledTimes(1);
    expect(mocks.countBuild).toHaveBeenCalledTimes(1);
    expect(plan).toEqual({ kind: "count-plan" });

    await expect(executeRaw(plan)).resolves.toEqual({ affectedRows: 3 });
    expect(mocks.execute).toHaveBeenCalledWith(plan);
  });
});

describe("dynamicRawQuery", () => {
  it("runs dynamic SQL with parameterized values on the guarded pg pool", async () => {
    const rows = await dynamicRawQuery<{ n: number }>(
      'DELETE FROM "some_table" WHERE id = $1',
      [42],
    );

    expect(mocks.poolQuery).toHaveBeenCalledWith('DELETE FROM "some_table" WHERE id = $1', [42]);
    expect(rows).toEqual([{ n: 1 }]);
  });

  it("propagates query failures", async () => {
    mocks.poolQuery.mockRejectedValueOnce(new Error("boom"));

    await expect(dynamicRawQuery("SELECT 1")).rejects.toThrow("boom");
  });

  it("throws when the pool is unavailable", async () => {
    mocks.getPrisma8Pool.mockReturnValueOnce(null);

    await expect(dynamicRawQuery("SELECT 1")).rejects.toThrow("pool is not available");
  });
});

describe("dynamicRawExecute", () => {
  it("runs dynamic SQL with parameterized values and returns rowCount", async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rowCount: 3, rows: [] });

    const affected = await dynamicRawExecute("UPDATE t SET x = $1 WHERE id = $2", [1, 2]);

    expect(mocks.poolQuery).toHaveBeenCalledWith("UPDATE t SET x = $1 WHERE id = $2", [1, 2]);
    expect(affected).toBe(3);
  });

  it("defaults values to an empty array and returns 0 when rowCount is null", async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rowCount: null, rows: [] });

    await expect(dynamicRawExecute("SELECT 1")).resolves.toBe(0);
    expect(mocks.poolQuery).toHaveBeenCalledWith("SELECT 1", []);
  });

  it("propagates query failures", async () => {
    mocks.poolQuery.mockRejectedValueOnce(new Error("boom"));

    await expect(dynamicRawExecute("SELECT 1")).rejects.toThrow("boom");
  });

  it("throws when the pool is unavailable", async () => {
    mocks.getPrisma8Pool.mockReturnValueOnce(null);

    await expect(dynamicRawExecute("SELECT 1")).rejects.toThrow("pool is not available");
  });
});
