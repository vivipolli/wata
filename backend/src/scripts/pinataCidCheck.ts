/**
 * Real upload test of the Pinata CID format. Sends ONE small file marked as a test, shows only the CID Pinata
 * returned, the CIDs computed locally for the same bytes and whether they match, then removes the test pin and
 * confirms it is gone. Stops at the first error (the pin is still removed when it was created).
 *
 * The credential is read, never printed: PINATA_JWT, from the environment or from the .env file of backend/
 * (the same file the server reads, via dotenv) or from the file given with --env-file=PATH.
 *
 * Run from backend/:  npx tsx src/scripts/pinataCidCheck.ts [--env-file=PATH]
 * Rehearsal against a local fake server (no network): add --base-url=http://127.0.0.1:PORT
 */
import crypto from 'crypto'
import dotenv from 'dotenv'
import { PinataPinner } from '../services/ipfs'
import { CID_FORMATS, localCids } from '../services/cid'
import { IpfsPermissionError } from '../services/ipfsErrors'

const LOOPBACK_HTTP = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/
const PINATA_ORIGIN = 'https://api.pinata.cloud'
const REMOVAL_CHECKS = 3
const REMOVAL_WAIT_MS = 2000

export interface CheckOptions {
  jwt: string | undefined
  baseUrl?: string
  waitMs?: number
}

export interface CheckResult {
  ok: boolean
  returnedCid: string | null
  matchedFormats: string[]
  removed: boolean
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export async function runCheck(options: CheckOptions, out: (line: string) => void): Promise<CheckResult> {
  const result: CheckResult = { ok: false, returnedCid: null, matchedFormats: [], removed: false }
  if (!options.jwt) throw new Error('PINATA_JWT is not set (environment, backend/.env or --env-file)')
  const origin = options.baseUrl ?? PINATA_ORIGIN
  if (origin !== PINATA_ORIGIN && !LOOPBACK_HTTP.test(origin)) throw new Error('--base-url must be a loopback http address (rehearsal only)')
  const pinner = new PinataPinner(options.jwt, `${origin}/pinning/pinFileToIPFS`)

  // A fresh nonce makes the bytes unique: the test pin can never be a pin that already existed
  const content = JSON.stringify({ wata: 'pinata-cid-check', note: 'test file, safe to delete', nonce: crypto.randomUUID() })
  const local = localCids(Buffer.from(content))

  const uploaded = await pinner.upload(content, 'wata-cid-check-test.json', { wata: 'cid-check-test' })
  result.returnedCid = uploaded.cid
  let failure: unknown
  try {
    out(`Bytes enviados: ${Buffer.byteLength(content)}`)
    out(`CID devolvido pelo Pinata: ${uploaded.cid}`)
    for (const format of CID_FORMATS) out(`CID local ${format}: ${local[format] ?? '(não se aplica)'}`)
    result.matchedFormats = CID_FORMATS.filter(format => local[format] === uploaded.cid)
    out(result.matchedFormats.length > 0 ? `BATEM: formato ${result.matchedFormats.join(', ')}` : 'NÃO BATEM: nenhum CID local é igual ao devolvido')
    if (uploaded.isDuplicate) throw new Error('Pinata reported the test file as a duplicate; it was not removed because the pin may not be ours')
  } catch (error) {
    failure = error
  }

  if (!uploaded.isDuplicate) {
    try {
      await pinner.unpin(uploaded.cid)
      for (let attempt = 1; attempt <= REMOVAL_CHECKS && !result.removed; attempt++) {
        result.removed = !(await pinner.isPinned(uploaded.cid))
        if (!result.removed && attempt < REMOVAL_CHECKS) await sleep(options.waitMs ?? REMOVAL_WAIT_MS)
      }
      out(result.removed ? 'Pin de teste removido e conferido: não aparece mais como fixado.' : 'ATENÇÃO: o pin de teste ainda aparece como fixado.')
    } catch (error) {
      if (error instanceof IpfsPermissionError) out('ATENÇÃO: a chave do Pinata não tem permissão de remover arquivos (HTTP ' + error.status + ').')
      out(`ATENÇÃO: não foi possível remover/conferir o pin de teste. Remover à mão no painel do Pinata o arquivo wata-cid-check-test.json (CID ${uploaded.cid}).`)
      failure ??= error
    }
    if (!result.removed) failure ??= new Error('Test pin was not confirmed as removed')
  }
  if (failure) throw failure
  result.ok = result.matchedFormats.length > 0 && result.removed
  return result
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  let envFile: string | undefined
  let baseUrl: string | undefined
  for (const arg of args) {
    const m = /^--(env-file|base-url)=(.+)$/.exec(arg)
    if (!m) throw new Error(`Unknown argument ${arg}`)
    if (m[1] === 'env-file') envFile = m[2]
    else baseUrl = m[2]
  }
  dotenv.config(envFile ? { path: envFile } : undefined)
  const result = await runCheck({ jwt: process.env.PINATA_JWT, baseUrl }, line => console.log(line))
  if (!result.ok) process.exitCode = 1
}

if (require.main === module) {
  main().catch(error => {
    // Only the message: errors of this script never carry the credential
    console.error(`Falhou: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
