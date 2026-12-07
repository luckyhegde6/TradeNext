const nextJest = require('next/jest')

const createJestConfig = nextJest({
  // Provide the path to your Next.js app to load next.config.js and .env files
  dir: './',
})

// Add any custom config to be passed to Jest
const customJestConfig = {
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  moduleNameMapper: {
    // Handle module aliases (this will be automatically configured for you based on your tsconfig.json paths)
    '^@/(.*)$': '<rootDir>/$1',
    // Mock @openrouter/agent ESM-only package to avoid SyntaxError
    '^@openrouter/agent$': '<rootDir>/__mocks__/@openrouter/agent.js',
    // Prisma 8 runtime is ESM-only; Jest here runs CJS.
    '^@prisma/orm-postgres/runtime$': '<rootDir>/__mocks__/@prisma/orm-postgres/runtime.js',
    '^@prisma/orm-postgres/static$': '<rootDir>/__mocks__/@prisma/orm-postgres/static.js',
    '^@prisma/orm-postgres/relational-core/expression$': '<rootDir>/__mocks__/@prisma/orm-postgres/expression.js',
  },
  testEnvironment: 'jest-environment-jsdom',
  modulePathIgnorePatterns: ['<rootDir>/.netlify/', '<rootDir>/.next/standalone/'],
  collectCoverageFrom: [
    'app/**/*.{js,jsx,ts,tsx}',
    'lib/**/*.{js,jsx,ts,tsx}',
    'components/**/*.{js,jsx,ts,tsx}',
    '!app/**/layout.tsx',
    '!app/**/page.tsx',
    '!**/*.d.ts',
  ],
  testMatch: [
    '<rootDir>/**/__tests__/**/*.{js,jsx,ts,tsx}',
    '<rootDir>/lib/**/*.{test,spec}.{js,jsx,ts,tsx}',
    '<rootDir>/app/**/*.{test,spec}.{js,jsx,ts,tsx}',
    '<rootDir>/components/**/*.{test,spec}.{js,jsx,ts,tsx}',
  ],
  transformIgnorePatterns: [
    '/node_modules/(?!(@testing-library|@babel|@openrouter|@prisma)/)',
  ],
  moduleDirectories: ['node_modules', '<rootDir>'],
}

// createJestConfig is exported this way to ensure that next/jest can load the Next.js config which is async
module.exports = createJestConfig(customJestConfig)
