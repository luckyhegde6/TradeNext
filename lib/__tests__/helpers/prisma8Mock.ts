// Test-only adapter: maps the Prisma 8 fluent collection API used by
// lib/services onto the legacy Prisma 7 delegate mocks that the existing Jest
// suites configure and assert on.
//
// It is deliberately small: where a filter is a lambda it evaluates it against
// a recording field proxy to rebuild the equivalent Prisma 7 `where` object,
// and terminals delegate to the legacy `findFirst` / `findMany` / `create` /
// `updateMany` / ... mocks. Suites keep asserting on those legacy mocks.
//
// IMPORTANT: only for tests. Production code must use the real `db8`.

type AnyMock = Record<string, any>;

const LEGACY_METHODS = [
  "findFirst",
  "findUnique",
  "findMany",
  "count",
  "groupBy",
  "aggregate",
  "create",
  "createMany",
  "update",
  "updateMany",
  "upsert",
  "delete",
  "deleteMany",
] as const;

function makeLegacyModel(): AnyMock {
  const model: AnyMock = {};
  for (const method of LEGACY_METHODS) model[method] = jest.fn();
  return model;
}

function mergeWhere(a: unknown, b: unknown): unknown {
  if (a == null) return b;
  if (b == null) return a;
  if (typeof a !== "object" || typeof b !== "object") return b;
  const out: AnyMock = { ...(a as AnyMock) };
  for (const [key, value] of Object.entries(b as AnyMock)) {
    out[key] =
      out[key] && typeof out[key] === "object" && !Array.isArray(out[key]) && value && typeof value === "object"
        ? { ...(out[key] as AnyMock), ...(value as AnyMock) }
        : value;
  }
  return out;
}

const stripWildcards = (value: unknown): unknown =>
  typeof value === "string" ? value.replace(/^%|%$/g, "") : value;

/** Rebuild a Prisma 7 `where` object from a Prisma 8 predicate lambda. */
export function convertWhere(arg: unknown): unknown {
  if (typeof arg !== "function") return arg;
  const out: AnyMock = {};

  const fieldAccessor = (target: AnyMock, field: string): AnyMock =>
    new Proxy(
      {},
      {
        get: (_t, op: string) =>
          (...args: unknown[]) => {
            if (op === "some" || op === "every" || op === "none") {
              target[field] = { [op]: args[0] ? convertWhere(args[0]) : {} };
              return "COND";
            }
            if (op === "isNull") {
              target[field] = null;
              return "COND";
            }
            if (op === "isNotNull") {
              target[field] = { not: null };
              return "COND";
            }
            if (op === "eq") {
              target[field] = args[0];
              return "COND";
            }
            if (op === "neq") {
              target[field] = { not: args[0] };
              return "COND";
            }
            if (op === "like") {
              target[field] = { contains: stripWildcards(args[0]) };
              return "COND";
            }
            if (op === "ilike") {
              target[field] = { contains: stripWildcards(args[0]), mode: "insensitive" };
              return "COND";
            }
            if (op === "in" || op === "notIn") {
              target[field] = { [op]: args[0] };
              return "COND";
            }
            target[field] = {
              ...(target[field] && typeof target[field] === "object" ? target[field] : {}),
              [op]: args[0],
            };
            return "COND";
          },
      },
    );

  const modelAccessor = new Proxy({}, { get: (_t, field: string) => fieldAccessor(out, field) });
  try {
    arg(modelAccessor);
  } catch {
    return arg;
  }
  return out;
}

/** Rebuild a Prisma 7 `orderBy` object from a Prisma 8 order lambda. */
export function convertOrder(arg: unknown): unknown {
  if (Array.isArray(arg)) {
    return Object.assign({}, ...arg.map((item) => convertOrder(item)));
  }
  if (typeof arg === "function") {
    const out: AnyMock = {};
    const accessor = new Proxy(
      {},
      {
        get: (_t, field: string) => ({
          asc: () => {
            out[field] = "asc";
            return "ORDER";
          },
          desc: () => {
            out[field] = "desc";
            return "ORDER";
          },
        }),
      },
    );
    try {
      arg(accessor);
    } catch {
      return arg;
    }
    return out;
  }
  // orderByField(...) result: { field, direction }
  if (arg && typeof arg === "object" && "field" in (arg as AnyMock) && "direction" in (arg as AnyMock)) {
    const { field, direction } = arg as AnyMock;
    return { [field as string]: direction };
  }
  return arg;
}

function aggregateBuilder() {
  return {
    count: () => "count",
    countBigInt: () => "countBigInt",
    sum: (field: string) => `sum:${field}`,
    sumBigInt: (field: string) => `sumBigInt:${field}`,
    avg: (field: string) => `avg:${field}`,
    avgDecimal: (field: string) => `avgDecimal:${field}`,
    min: (field: string) => `min:${field}`,
    max: (field: string) => `max:${field}`,
  };
}

function mapAggregateResult(row: AnyMock, spec: AnyMock): AnyMock {
  const out: AnyMock = {};
  for (const [key, op] of Object.entries(spec)) {
    if (op === "count") out[key] = row._count?.id ?? row._count ?? 0;
    else if (op === "countBigInt") out[key] = BigInt(row._count?.id ?? row._count ?? 0);
    else if (typeof op === "string" && op.includes(":")) {
      const [kind, field] = op.split(":");
      out[key] = row[`_${kind}`]?.[field] ?? null;
    } else out[key] = row[key];
  }
  return out;
}

class Collection {
  constructor(
    private readonly legacy: AnyMock,
    private readonly state: AnyMock = {},
  ) {}

  private next(patch: AnyMock): Collection {
    return new Collection(this.legacy, { ...this.state, ...patch });
  }

  private args(): AnyMock {
    const args: AnyMock = {};
    if (this.state.where !== undefined) args.where = this.state.where;
    if (this.state.orderBy !== undefined) args.orderBy = this.state.orderBy;
    if (this.state.select !== undefined) args.select = this.state.select;
    if (this.state.include !== undefined) args.include = this.state.include;
    if (this.state.take !== undefined) args.take = this.state.take;
    if (this.state.skip !== undefined) args.skip = this.state.skip;
    return args;
  }

  where(arg: unknown): Collection {
    return this.next({ where: mergeWhere(this.state.where, convertWhere(arg)) });
  }

  select(...fields: string[]): Collection {
    return this.next({ select: Object.fromEntries(fields.map((f) => [f, true])) });
  }

  include(relation: string, refine?: (branch: Collection) => Collection): Collection {
    const branch = refine ? refine(new Collection({})) : null;
    const value = branch ? branch.args() : true;
    return this.next({ include: { ...(this.state.include ?? {}), [relation]: value } });
  }

  orderBy(arg: unknown): Collection {
    return this.next({ orderBy: convertOrder(arg) });
  }

  limit(n: number): Collection {
    return this.next({ take: n });
  }

  offset(n: number): Collection {
    return this.next({ skip: n });
  }

  groupBy(...fields: string[]): GroupedCollection {
    return new GroupedCollection(this.legacy, this.state, fields);
  }

  first(filter?: unknown): unknown {
    const where = filter ? mergeWhere(this.state.where, convertWhere(filter)) : this.state.where;
    const args = { ...this.args(), where };
    // Tests often mock only the Prisma 7 method the old code used. A plain
    // object filter (unique lookup) maps to findUnique when it exists.
    if (filter !== undefined && this.legacy.findUnique && typeof filter === "object") {
      return this.legacy.findUnique(args);
    }
    if (this.legacy.findFirst) return this.legacy.findFirst(args);
    return this.legacy.findUnique(args);
  }

  firstOrThrow(filter?: unknown): unknown {
    return this.first(filter);
  }

  all(): unknown {
    return this.legacy.findMany(this.args());
  }

  aggregate(specFn: (a: ReturnType<typeof aggregateBuilder>) => AnyMock): unknown {
    const spec = specFn(aggregateBuilder());
    const ops = Object.values(spec);
    if (ops.every((op) => op === "count" || op === "countBigInt")) {
      return Promise.resolve(this.legacy.count(this.state.where !== undefined ? { where: this.state.where } : undefined)).then(
        (n: number) => {
          const out: AnyMock = {};
          for (const [key, op] of Object.entries(spec)) out[key] = op === "count" ? n : BigInt(n);
          return out;
        },
      );
    }
    const arg: AnyMock = { where: this.state.where };
    for (const op of ops) {
      if (typeof op !== "string" || !op.includes(":")) continue;
      const [kind, field] = op.split(":");
      const key = `_${kind}`;
      arg[key] = { ...(arg[key] ?? {}), [field]: true };
    }
    return Promise.resolve(this.legacy.aggregate(arg)).then((row: AnyMock) => mapAggregateResult(row ?? {}, spec));
  }

  create(data: AnyMock): unknown {
    return this.legacy.create({ data, ...(this.state.select ? { select: this.state.select } : {}) });
  }

  createAll(rows: AnyMock[], options?: { onConflict?: string }): unknown {
    return this.legacy.createMany({
      data: rows,
      ...(options?.onConflict === "skip" ? { skipDuplicates: true } : {}),
    });
  }

  update(data: AnyMock): unknown {
    return this.legacy.update({ where: this.state.where, data });
  }

  updateAll(data: AnyMock): unknown {
    return this.legacy.updateMany({ where: this.state.where, data });
  }

  updateAndCount(data: AnyMock): unknown {
    return Promise.resolve(this.legacy.updateMany({ where: this.state.where, data })).then((r: AnyMock | number) =>
      typeof r === "number" ? r : (r?.count ?? 0),
    );
  }

  delete(): unknown {
    return this.legacy.delete({ where: this.state.where });
  }

  deleteAll(): unknown {
    return this.legacy.deleteMany({ where: this.state.where });
  }

  deleteAndCount(): unknown {
    return Promise.resolve(this.legacy.deleteMany({ where: this.state.where })).then((r: AnyMock | number) =>
      typeof r === "number" ? r : (r?.count ?? 0),
    );
  }

  upsert(input: AnyMock): unknown {
    return this.legacy.upsert({
      where: input.conflictOn,
      create: input.create,
      update: input.update,
    });
  }

  forUpdate(): Collection {
    return this;
  }
}

class GroupedCollection {
  constructor(
    private readonly legacy: AnyMock,
    private readonly state: AnyMock,
    private readonly fields: string[],
  ) {}

  having(): GroupedCollection {
    return this;
  }

  aggregate(specFn: (a: ReturnType<typeof aggregateBuilder>) => AnyMock): unknown {
    const spec = specFn(aggregateBuilder());
    return Promise.resolve(
      this.legacy.groupBy({
        by: this.fields,
        where: this.state.where,
        _count: true,
      }),
    ).then((rows: AnyMock[] | undefined) =>
      (rows ?? []).map((row) => {
        const out: AnyMock = {};
        for (const field of this.fields) out[field] = row[field];
        for (const [key, op] of Object.entries(spec)) {
          if (op === "count" || op === "countBigInt") {
            out[key] = typeof row._count === "object" ? (row._count?.id ?? row._count?._all) : (row._count ?? 0);
          } else if (typeof op === "string" && op.includes(":")) {
            const [kind, field] = op.split(":");
            out[key] = row[`_${kind}`]?.[field] ?? null;
          }
        }
        return out;
      }),
    );
  }
}

/**
 * Wrap a legacy Prisma-7-shaped mock object in a Prisma-8 facade.
 * The returned object keeps every legacy top-level key (so existing assertions
 * on e.g. `$transaction` still work) and adds `orm.public.<Model>` collections.
 */
export function makePrisma8Mock(legacy: AnyMock = {}): AnyMock {
  const publicNamespace = new Proxy(
    {},
    {
      get: (_t, model: string) => {
        const legacyName = model.charAt(0).toLowerCase() + model.slice(1);
        if (!legacy[legacyName]) legacy[legacyName] = makeLegacyModel();
        return new Collection(legacy[legacyName]);
      },
    },
  );

  const mock: AnyMock = {
    ...legacy,
    orm: { public: publicNamespace },
  };
  mock.transaction = jest.fn((fn: (tx: AnyMock) => unknown) => fn(mock));
  return mock;
}

// Jest's default testMatch treats every file under __tests__ as a suite; this
// self-check keeps the helper green instead of moving it and rewriting importers.
test("prisma8Mock helper exports the adapter", () => {
  expect(typeof makePrisma8Mock).toBe("function");
});
