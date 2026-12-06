// lib/__tests__/prismaRuntime.test.ts
//
// Singleton parity for the transitional Prisma 7 + Prisma 8 runtime module.
// The Prisma 8 runtime packages are ESM-only and Jest runs CJS, so the client
// factories are mocked; the module's own singleton wiring is what is exercised.

jest.mock("@prisma/orm-postgres/runtime", () => ({
  __esModule: true,
  default: jest.fn(() => ({ orm: {}, sql: {}, mockPrisma8Client: true })),
}));
jest.mock("@prisma/orm-postgres/static", () => ({
  contractFromJson: jest.fn(() => ({ mockContract: true })),
}));
jest.mock("@prisma/extension-accelerate", () => ({
  withAccelerate: () => () => ({}),
}));
jest.mock("@prisma/adapter-pg", () => ({
  PrismaPg: class PrismaPgMock {},
}));
jest.mock("@prisma/client", () => {
  class PrismaClientMock {
    $extends() {
      return this;
    }
  }
  return { PrismaClient: PrismaClientMock };
});

describe("lib/prisma singletons", () => {
  it("aliases point at the same instances", () => {
    const runtime = require("@/lib/prisma");
    expect(runtime.prisma).toBe(runtime.db);
    expect(runtime.prisma8).toBe(runtime.db8);
  });

  it("reuses the globalThis Prisma 8 client across module evaluations", () => {
    let first: unknown;
    let second: unknown;
    jest.isolateModules(() => {
      first = require("@/lib/prisma").prisma8;
    });
    jest.isolateModules(() => {
      second = require("@/lib/prisma").prisma8;
    });
    expect(first).toBeDefined();
    expect(first).toBe(second);
  });
});
