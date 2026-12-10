// Jest-only stand-in for the ESM-only Prisma 8 runtime.
// App runtime still imports the real @prisma/orm-postgres; Jest (CJS) cannot
// require its .mjs entry.
function makeClient() {
  const model = new Proxy({}, { get: () => () => ({}) });
  return {
    orm: { public: model },
    raw: { sql: () => ({ returnsRow: () => ({ build: () => ({}) }), affectedCount: () => ({ build: () => ({}) }) }) },
    query: async () => ({ toArray: async () => [] }),
    execute: async () => ({ affectedRows: 0 }),
    transaction: async (fn) => fn(makeClient()),
    runtime: () => ({ connection: async () => ({ query: async () => [], release: () => {} }) }),
    close: async () => {},
  };
}

function postgres() { return makeClient(); }
postgres.default = postgres;
module.exports = postgres;
