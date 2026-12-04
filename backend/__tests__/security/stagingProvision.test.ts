/** Staging provisioning writes secrets only where allowed, never overwrites, never echoes a value. */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { PrivateKey } from '@hashgraph/sdk'
import {
  DEFAULT_STAGING_SECRETS, escrowFromRecord, presentKeys, readKey, stagingSecretsTarget, storeSecret
} from '../../src/scripts/lib/stagingProvision'

const ROOT = path.resolve(__dirname, '..', '..', '..')
let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'staging-')) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('stagingSecretsTarget', () => {
  it('testnet defaults to the staging secrets file read by up.sh', () => {
    expect(stagingSecretsTarget('testnet', undefined, ROOT)).toBe(DEFAULT_STAGING_SECRETS())
  })
  it('a Solo rehearsal needs its own file and never the real one', () => {
    expect(() => stagingSecretsTarget('solo', undefined, ROOT)).toThrow('--secrets-file')
    expect(() => stagingSecretsTarget('solo', DEFAULT_STAGING_SECRETS(), ROOT)).toThrow('must not write the real')
    expect(stagingSecretsTarget('solo', path.join(dir, 's.env'), ROOT)).toBe(path.join(dir, 's.env'))
  })
  it('refuses a relative path or one inside the repository', () => {
    expect(() => stagingSecretsTarget('solo', 'rel/s.env', ROOT)).toThrow('absolute')
    expect(() => stagingSecretsTarget('testnet', path.join(ROOT, 'staging', '.env.staging'), ROOT)).toThrow('outside the repository')
  })
})

describe('storeSecret', () => {
  it('appends with mode 600 in a 700 directory and lists names, not values', () => {
    const file = path.join(dir, 'cfg', '.env.staging')
    storeSecret(file, 'HEDERA_ACCOUNT_ID', '0.0.1234')
    storeSecret(file, 'ESCROW_CONTRACT_ADDRESS', '0x' + 'ab'.repeat(20))
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700)
    expect([...presentKeys(file)].sort()).toEqual(['ESCROW_CONTRACT_ADDRESS', 'HEDERA_ACCOUNT_ID'])
    expect(readKey(file, 'HEDERA_ACCOUNT_ID')).toBe('0.0.1234')
  })
  it('never overwrites a key already stored', () => {
    const file = path.join(dir, '.env.staging')
    storeSecret(file, 'HEDERA_ACCOUNT_ID', '0.0.1234')
    expect(() => storeSecret(file, 'HEDERA_ACCOUNT_ID', '0.0.9999')).toThrow('already exists')
    expect(readKey(file, 'HEDERA_ACCOUNT_ID')).toBe('0.0.1234')
  })
  it('refuses a malformed value without writing it or echoing it', () => {
    const file = path.join(dir, '.env.staging')
    const raw = PrivateKey.generateECDSA().toStringRaw()
    let message = ''
    try { storeSecret(file, 'HEDERA_PRIVATE_KEY', raw) } catch (e) { message = String(e) }
    expect(message).toContain('invalid format')
    expect(message).not.toContain(raw)
    expect(fs.existsSync(file)).toBe(false)
  })
  it('accepts the DER key the script generates', () => {
    const file = path.join(dir, '.env.staging')
    storeSecret(file, 'HEDERA_PRIVATE_KEY', PrivateKey.generateECDSA().toStringDer())
    expect(presentKeys(file).has('HEDERA_PRIVATE_KEY')).toBe(true)
  })
  it('does not count commented keys as present', () => {
    const file = path.join(dir, '.env.staging')
    fs.writeFileSync(file, '# HEDERA_ACCOUNT_ID=0.0.1\nJWT_SECRET=' + 'x'.repeat(40) + '\n', { mode: 0o600 })
    expect([...presentKeys(file)]).toEqual(['JWT_SECRET'])
  })
})

describe('escrowFromRecord', () => {
  it('reads the escrow of the v3.1 deployment record', () => {
    const record = JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts', 'deployments', 'hedera-testnet-escrow-v3-1.json'), 'utf8'))
    expect(escrowFromRecord(record)).toBe('0x0000000000000000000000000000000000abd893')
  })
  it('refuses a record without one', () => {
    expect(() => escrowFromRecord({})).toThrow('no escrow EVM address')
  })
})
