/**
 * Imports INEA measurements into the measurements table, from the canonical CSV produced by the dMRV
 * data engine. Same path as POST /api/measurements/import-inea (score/ineaImport.ts): only the given
 * stations are imported, every row of the file is accounted for, and the run stops before writing
 * anything if a requested row would be lost or mixed. Re-running the same file stores nothing twice.
 *
 * Usage (from backend/, with DATABASE_URL set):
 *   npx tsx src/scripts/importIneaMeasurements.ts <canonical.csv> <spreadsheet-sha256> <STATION,STATION,...>
 */
import fs from 'fs'
import { PrismaDatabase } from '../services/orm/prismaDatabase'
import { importIneaCsv } from '../score/ineaImport'

async function main(): Promise<void> {
  const [csvPath, sha, stationList] = process.argv.slice(2)
  if (!csvPath) throw new Error('usage: importIneaMeasurements.ts <canonical.csv> <spreadsheet-sha256> <STATION,STATION,...>')
  const stations = (stationList ?? '').split(',').filter(Boolean)
  const csv = fs.readFileSync(csvPath, 'utf8')

  const database = new PrismaDatabase()
  await database.initialize()
  try {
    const result = await importIneaCsv(database, csv, sha ?? '', stations, { dryRun: false })
    console.log(JSON.stringify({ report: result.report }))
    if (result.kind === 'blocked') throw new Error(`nothing was stored: ${result.blockers.join('; ')}`)
    if (result.kind !== 'stored') throw new Error('the import ran as a dry run; nothing was stored')
    console.log(JSON.stringify({ inserted: result.inserted, duplicates: result.duplicates }))
  } finally {
    await database.close()
  }
}

main().catch(error => {
  console.error('Import failed:', error instanceof Error ? error.message : error)
  process.exit(1)
})
