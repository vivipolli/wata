import express, { Request, Response } from 'express'
import { PrismaDatabase } from '../services/orm/prismaDatabase'
import { AuthMiddleware } from '../middleware/auth'
import { validateMeasurementInput, STATION_CODE, type MeasurementInput } from '../score/measurements'
import type { ApiResponse } from '../types/index'
import { logServerError, requestIdOf, sendServerError } from '../utils/serverError'
import { importIneaCsv, IneaImportInputError } from '../score/ineaImport'
import { isIsoDate } from '../utils/isoDate'

const MAX_BATCH = 1000
// The canonical CSV of the whole INEA spreadsheet is about 27 MB; only this route accepts a body this large
export const INEA_CSV_LIMIT = '40mb'
const readCsv = express.text({ type: 'text/csv', limit: INEA_CSV_LIMIT })

export default function measurementRoutes(database: PrismaDatabase) {
  const router = express.Router()
  const authMiddleware = new AuthMiddleware(database)
  router.use(authMiddleware.authenticate)

  // Store a batch of measurements (MANAGER). All records are validated first: one invalid record
  // rejects the batch, so a partial import never happens.
  router.post('/', authMiddleware.requireRole('MANAGER'), async (req: Request, res: Response) => {
    try {
      const batch: MeasurementInput[] = Array.isArray(req.body?.measurements) ? req.body.measurements : []
      if (batch.length === 0 || batch.length > MAX_BATCH) {
        return res.status(400).json({ success: false, error: `measurements must hold 1 to ${MAX_BATCH} records` } as ApiResponse)
      }
      const invalid = batch
        .map((m, index) => ({ index, errors: validateMeasurementInput(m) }))
        .filter(r => r.errors.length > 0)
      if (invalid.length > 0) {
        return res.status(400).json({ success: false, error: 'Invalid measurements; nothing was stored', data: { invalid } } as ApiResponse)
      }
      const result = await database.insertMeasurements(batch)
      res.status(201).json({ success: true, data: result } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to store measurements', 'measurements.failedToStoreMeasurements')
    }
  })

  /**
   * POST /api/measurements/import-inea?sha256=<hex>&stations=A,B&dryRun=1|0 (MANAGER), body text/csv.
   * The same import as the command-line script (score/ineaImport.ts). A dry run reports what would be
   * stored and what would block it; a real run stores nothing when anything would block it.
   */
  router.post('/import-inea', authMiddleware.requireRole('MANAGER'), (req: Request, res: Response) => {
    const fail = (status: number, code: string, error: string, extra?: Record<string, unknown>) =>
      res.status(status).json({ success: false, error, data: { code, ...(extra ?? {}) } } as ApiResponse)
    if (!req.is('text/csv')) {
      return fail(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send the canonical INEA CSV with Content-Type text/csv')
    }
    readCsv(req, res, async (parseError?: unknown) => {
      if (parseError) {
        const type = (parseError as { type?: string }).type
        if (type === 'entity.too.large') {
          logServerError(res, 'measurements.importInea.tooLarge', parseError)
          return fail(413, 'PAYLOAD_TOO_LARGE', `The CSV is larger than ${INEA_CSV_LIMIT}`, { requestId: requestIdOf(res) })
        }
        return sendServerError(res, parseError, 'Could not read the CSV body', 'measurements.importInea.body', 400, { code: 'INVALID_INPUT' })
      }
      const dryRun = req.query.dryRun
      if (dryRun !== '1' && dryRun !== '0') {
        return fail(400, 'INVALID_INPUT', 'dryRun must be 1 (report only) or 0 (store)')
      }
      if (typeof req.body !== 'string') {
        return fail(400, 'INVALID_INPUT', 'The body must be the CSV text')
      }
      const sha256 = typeof req.query.sha256 === 'string' ? req.query.sha256 : ''
      const stations = typeof req.query.stations === 'string' ? req.query.stations.split(',').map(s => s.trim()).filter(Boolean) : []
      try {
        const result = await importIneaCsv(database, req.body, sha256, stations, { dryRun: dryRun === '1' })
        if (result.kind === 'dryRun') {
          return res.json({ success: true, data: { dryRun: true, report: result.report, blockers: result.blockers, toImport: result.toImport } } as ApiResponse)
        }
        if (result.kind === 'blocked') {
          // guard-allow: error-leak blockers only describe rows of the uploaded spreadsheet (counts, station codes, validation messages)
          return fail(422, 'IMPORT_BLOCKED', `Nothing was stored: ${result.blockers.join('; ')}`, { report: result.report, blockers: result.blockers })
        }
        res.status(201).json({ success: true, data: { dryRun: false, report: result.report, inserted: result.inserted, duplicates: result.duplicates } } as ApiResponse)
      } catch (error) {
        if (error instanceof IneaImportInputError) {
          // guard-allow: error-leak IneaImportInputError messages are written for the user (what to fix, no internals)
          return fail(400, 'INVALID_INPUT', error.message)
        }
        sendServerError(res, error, 'Failed to import the INEA measurements', 'measurements.importInea')
      }
    })
  })

  // Measurements of a station in a period (any authenticated user: public monitoring data)
  router.get('/', async (req: Request, res: Response) => {
    try {
      const station = String(req.query.station ?? '')
      const fromText = req.query.from ?? '1900-01-01'
      const toText = req.query.to ?? '2999-12-31'
      // A date that does not exist (2025-02-31) is refused, not rolled over to another day
      if (!STATION_CODE.test(station) || !isIsoDate(fromText) || !isIsoDate(toText)) {
        return res.status(400).json({ success: false, error: 'station (code) and ISO from/to dates are required' } as ApiResponse)
      }
      res.json({ success: true, data: await database.getMeasurements(station, new Date(fromText), new Date(toText)) } as ApiResponse)
    } catch (error) {
      sendServerError(res, error, 'Failed to fetch measurements', 'measurements.failedToFetchMeasurements')
    }
  })

  return router
}
