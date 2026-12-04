import dotenv from 'dotenv'
import path from 'path'
import { PrismaClient } from '@prisma/client'

// Load test environment variables
dotenv.config({ path: path.join(__dirname, '..', '.env.test') })

process.env.NODE_ENV = 'test'
process.env.DATABASE_URL = process.env.DATABASE_URL || 'file:./data/test-db.sqlite'
process.env.PORT = '0'

// Every database suite shares one SQLite file and wipes its tables (jest.config.js maxWorkers: 1). A run with
// more workers (e.g. `npm test -- --maxWorkers=2`) makes suites delete each other's rows and fail at random.
if (Number(process.env.JEST_WORKER_ID ?? '1') > 1) {
  throw new Error('The database test suites must run in a single worker: do not pass --maxWorkers to npm test')
}

let prisma: PrismaClient

beforeAll(async () => {
  // The schema is applied once per run by __tests__/globalSetup.cjs
  // Create Prisma client after migrations
  prisma = new PrismaClient({
    datasources: {
      db: {
        url: 'file:./data/test-db.sqlite'
      }
    }
  })
  
  await prisma.$executeRaw`PRAGMA foreign_keys = ON;`
})

afterAll(async () => {
  await prisma.$disconnect()
})

export async function prismaCleanup() {
  // A failed cleanup must fail the test that relies on a clean database, not be logged and ignored
  await prisma.$transaction([
    prisma.investments.deleteMany(),
    prisma.oracle_logs.deleteMany(),
    prisma.payments.deleteMany(),
    prisma.batches.deleteMany(),
    prisma.agreements.deleteMany(),
    prisma.users.deleteMany()
  ])
}
