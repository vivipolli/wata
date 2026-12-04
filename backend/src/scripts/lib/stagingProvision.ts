import fs from 'fs'
import os from 'os'
import path from 'path'
import { appendPrivateFile } from './testnetDeploy'

/** Keys of the staging secrets file, in the order they are written. Values never leave this module's callers. */
export const STAGING_KEYS = ['JWT_SECRET', 'ESCROW_CONTRACT_ADDRESS', 'HEDERA_PRIVATE_KEY', 'HEDERA_ACCOUNT_ID', 'HCS_TOPIC_ID'] as const
export type StagingKey = typeof STAGING_KEYS[number]

export const DEFAULT_STAGING_SECRETS = () => path.join(os.homedir(), '.config', 'wata-staging', '.env.staging')

/**
 * Where the provisioning writes: testnet uses the staging secrets file read by staging/bin/up.sh; a Solo
 * rehearsal must use another absolute file outside the repository, so rehearsal values never reach the
 * real staging file or a commit.
 */
export function stagingSecretsTarget(network: 'testnet' | 'solo', given: string | undefined, root: string): string {
  const real = DEFAULT_STAGING_SECRETS()
  const file = given ?? (network === 'testnet' ? real : undefined)
  if (!file) throw new Error('A Solo rehearsal needs --secrets-file=<absolute path outside the repository>')
  if (!path.isAbsolute(file)) throw new Error('--secrets-file must be an absolute path')
  const resolved = path.resolve(file)
  if (resolved === path.resolve(root) || resolved.startsWith(path.resolve(root) + path.sep)) {
    throw new Error('The staging secrets file must live outside the repository')
  }
  if (network === 'solo' && resolved === path.resolve(real)) throw new Error('A Solo rehearsal must not write the real staging secrets file')
  return resolved
}

/** Names of the keys already present (values are not returned). Lines that are comments or empty are skipped. */
export function presentKeys(file: string): Set<string> {
  if (!fs.existsSync(file)) return new Set()
  const names = new Set<string>()
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=/.exec(line)
    if (m && !/^\s*#/.test(line)) names.add(m[1])
  }
  return names
}

/** Value of one key, for the script's own use (never printed). */
export function readKey(file: string, key: StagingKey): string | undefined {
  if (!fs.existsSync(file)) return undefined
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=(.*)$/.exec(line)
    if (m && m[1] === key) return m[2].trim()
  }
  return undefined
}

// Formats check-secrets.sh accepts, checked again here so a bad value is refused before it is written
const FORMAT: Record<StagingKey, RegExp> = {
  JWT_SECRET: /^\S{32,}$/,
  ESCROW_CONTRACT_ADDRESS: /^0x[0-9a-fA-F]{40}$/,
  HEDERA_PRIVATE_KEY: /^30[0-9a-fA-F]{94,}$/,
  HEDERA_ACCOUNT_ID: /^0\.0\.[0-9]+$/,
  HCS_TOPIC_ID: /^0\.0\.[0-9]+$/
}

/**
 * Appends one key to the secrets file (mode 600, directory 700). Refuses a key that is already there,
 * so a resumed run never overwrites what a previous run stored. The error never carries the value.
 */
export function storeSecret(file: string, key: StagingKey, value: string): void {
  if (!FORMAT[key].test(value)) throw new Error(`${key} has an invalid format; nothing was written`)
  if (presentKeys(file).has(key)) throw new Error(`${key} already exists in ${file}`)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.chmodSync(path.dirname(file), 0o700)
  appendPrivateFile(file, `${key}=${value}\n`)
}

/** The escrow the staging uses: the EVM address recorded by the v3.1 deployment. */
export function escrowFromRecord(record: any): string {
  const evm = record?.escrow?.evmAddress
  if (typeof evm !== 'string' || !FORMAT.ESCROW_CONTRACT_ADDRESS.test(evm)) throw new Error('The deployment record has no escrow EVM address')
  return evm.toLowerCase()
}
