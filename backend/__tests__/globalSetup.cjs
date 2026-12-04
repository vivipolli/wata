/**
 * Applies the Prisma schema to the throwaway test database once per Jest run. It used to run in
 * every test file's beforeAll through npx, and under load one of those runs could pass the 15 s
 * hook timeout and fail a whole file at random.
 * --accept-data-loss: a new unique index makes prisma prompt even without duplicates; this only
 * targets the test database, which the suites wipe anyway.
 * --skip-generate: the client comes from `prisma generate`; regenerating here rewrites node_modules.
 */
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

module.exports = async () => {
  const root = path.join(__dirname, '..')
  // The database file is not tracked: a fresh checkout has no prisma/data folder
  fs.mkdirSync(path.join(root, 'prisma', 'data'), { recursive: true })
  execFileSync(path.join(root, 'node_modules', '.bin', 'prisma'), ['db', 'push', '--accept-data-loss', '--skip-generate'], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: 'file:./data/test-db.sqlite' },
    stdio: 'inherit'
  })
}
