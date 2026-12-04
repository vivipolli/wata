import express, { Request, Response } from 'express'
import cors from 'cors'
import dotenv from 'dotenv'
import { PrismaDatabase } from './services/orm/prismaDatabase.js'
import { HederaService } from './services/hedera.js'
import agreementRoutes from './routes/agreements.js'
import agreementOperationRoutes from './routes/agreementOperations.js'
import paymentRoutes from './routes/payments.js'
import oracleRoutes from './routes/oracle.js'
import authRoutes from './routes/auth.js'
import certificateRoutes from './routes/certificates.js'
import measurementRoutes from './routes/measurements.js'
import periodRoutes from './routes/periods.js'
import decisionRoutes from './routes/decisions.js'
import { 
  securityMiddleware, 
  bodyParsers,
  requestLogger, 
  errorHandler, 
  notFoundHandler 
} from './middleware/security.js'
import { logError, requestIdMiddleware } from './utils/serverError.js'
import { resolveListenHost, resolvePort, resolveTrustProxyHops } from './utils/listen.js'
import { resolveHederaNetwork } from './utils/hederaNetwork.js'
import { createHealthCheck, pingMirrorNode } from './utils/health.js'
import { resolveMirrorUrl } from './services/mirrorReader.js'

dotenv.config()

// Map DB_PATH to DATABASE_URL if needed (for Railway compatibility)
if (process.env.DB_PATH && !process.env.DATABASE_URL) {
  process.env.DATABASE_URL = `file:${process.env.DB_PATH}`
}

const app = express()
// Validated at startup: loopback unless HOST says otherwise (see utils/listen.ts)
const HOST = resolveListenHost()
const PORT = resolvePort()

// Trust only the configured number of reverse-proxy hops (Railway: 1).
// `true` would trust any client-supplied X-Forwarded-For and let callers bypass rate limits.
app.set('trust proxy', resolveTrustProxyHops())

// Correlation id first, so every log line and error answer can carry it
app.use(requestIdMiddleware)

// Security middleware
app.use(securityMiddleware)

// Request logging
app.use(requestLogger)

// Body parsing (limit and its reason in middleware/security.ts)
app.use(bodyParsers)

// Initialize services
const db = new PrismaDatabase()
const hederaService = new HederaService()

// Routes
app.use('/api/auth', authRoutes)
// Period expiry and admin calls of linked agreements; mounted first, the paths do not overlap agreementRoutes
app.use('/api/agreements', agreementOperationRoutes(hederaService, db))
app.use('/api/agreements', agreementRoutes(hederaService, db))
app.use('/api/payments', paymentRoutes(hederaService, db))
app.use('/api/oracle', oracleRoutes(db, hederaService))
app.use('/api/certificates', certificateRoutes(hederaService, db))
app.use('/api/measurements', measurementRoutes(db))
app.use('/api/periods', periodRoutes(db))
app.use('/api/decisions', decisionRoutes(db))

// Health check
const healthCheck = createHealthCheck({
  pingDatabase: () => db.ping(),
  pingMirror: () => pingMirrorNode(resolveMirrorUrl()),
  now: () => Date.now()
})

app.get('/api/health', async (req: Request, res: Response) => {
  const report = await healthCheck()
  res.status(report.status === 'unhealthy' ? 503 : 200).json(report)
})

// Start server
async function startServer(): Promise<void> {
  try {
    await db.initialize()
    await hederaService.initialize()
    
    app.listen(PORT, HOST, () => {
        console.log(`🚀 W.A.T.A. Backend running on ${HOST}:${PORT}`)
        console.log(`🌐 Hedera Network: ${resolveHederaNetwork()}`)
        console.log(`📊 Database initialized`)
        console.log(`🔐 Authentication system enabled`)
      })
    } catch (error) {
      logError('server.start', error)
      process.exit(1)
    }
  }

  // Error handling middleware (must be last)
  app.use(notFoundHandler)
  app.use(errorHandler)

  startServer()
