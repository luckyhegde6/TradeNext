// Jest-only stand-in for @prisma/client during the Prisma 7 -> 8 transition.
// `prisma contract emit` does not generate the Prisma 7 `.prisma/client` output;
// CI `npm ci` therefore cannot resolve `@prisma/client/default`. App runtime is
// unchanged; this mock is selected only by jest.config.cjs moduleNameMapper.
class PrismaClient {
  constructor() {}
  $extends() { return this; }
  $on() { return this; }
  async $connect() {}
  async $disconnect() {}
  async $queryRaw() { return []; }
  async $executeRaw() { return 0; }
}

module.exports = {
  PrismaClient,
  Prisma: {},
  PrismaClientKnownRequestError: class PrismaClientKnownRequestError extends Error {},
  PrismaClientInitializationError: class PrismaClientInitializationError extends Error {},
  PrismaClientValidationError: class PrismaClientValidationError extends Error {},
};
