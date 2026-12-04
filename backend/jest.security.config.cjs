/**
 * Security test suite: runs without a database or Hedera network.
 * Kept separate from jest.config.js because that config's setup file runs `prisma db push`.
 */
/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/__tests__/security'],
  testMatch: ['**/*.test.ts'],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: { module: 'CommonJS', esModuleInterop: true, strict: false, isolatedModules: true } }]
  },
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1'
  },
  testTimeout: 15000,
  // One process, like the database suite. Measured on 2026-11-02 (Jest 30.1, Node 26): with worker processes,
  // every worker ended its JavaScript within 2 ms of the end request, but the operating system took 200-580 ms
  // more to tear the process down (one vm context per test file); Jest kills a worker after a fixed 500 ms and
  // reports "failed to exit gracefully" although nothing leaked. In one process there is no worker to kill, so
  // a leak shows up for what it is. isolatedModules: transpile only (types are checked by tsc --noEmit in the
  // same gate), which keeps the single process at about 40 s.
  maxWorkers: 1,
  // A real leak in one process would hang the run forever: Jest names the open handle and still exits, and the
  // pre-commit gate blocks the commit on that report (forceExit never hides it, detectOpenHandles prints it).
  detectOpenHandles: true,
  forceExit: true
}
