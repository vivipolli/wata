/**
 * Provisions the staging environment's own Hedera identity and writes its secrets file, without
 * printing any secret: a new ECDSA operator account funded by the deployment operator, the staging
 * audit topic (only that account can submit to it), the JWT secret and the v3.1 escrow address.
 * The same code runs on a local Solo network (--network=solo, the rehearsal) and on testnet.
 *
 * Every step is resumable: what is already in the secrets file is kept and skipped. The key is
 * stored before its account exists, so a failure never leaves a funded account without its key.
 * The account and topic transactions reuse the paths already run on Solo and testnet (role accounts
 * of testnetDeployEscrow.ts, audit topic of pilotCycle.ts).
 *
 * Usage (from backend/):
 *   npx tsx src/scripts/provisionStaging.ts --network=<testnet|solo> [--dry-run] [--budget-hbar=<amount>]
 *     [--initial-hbar=<amount>] [--secrets-file=<absolute path>] [--escrow=<0x address, Solo only>]
 * Testnet writes ~/.config/wata-staging/.env.staging; Solo needs --secrets-file outside the repository
 * plus SOLO_WORK_DIR, SOLO_NODE_ADDRESS, SOLO_MIRROR_URL and SOLO_CHAIN_ID (see lib/testnetDeploy.ts).
 */
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import dotenv from 'dotenv'
import { fetchWithTimeout } from '../utils/fetchTimeout'
import {
  AccountCreateTransaction, AccountId, Client, Hbar, PrivateKey, TopicCreateTransaction, TransactionResponse
} from '@hashgraph/sdk'
import { isIgnoredByGit } from './lib/gitIgnore'
import {
  assertNotRetiredDeployer, assertWithinBudget, deploymentPaths, ExchangeRate, feeCapTinybar, hbarToTinybar,
  networkConfig, parseAccountKey, parseDeployArgs, PlannedTx, scheduleFeeTinycents, tinycentsToTinybar, worstCaseTinybar
} from './lib/testnetDeploy'
import { parsePrivateKey } from '../services/operatorKey'
import { escrowFromRecord, presentKeys, readKey, stagingSecretsTarget, storeSecret } from './lib/stagingProvision'

const TINYBAR = 100_000_000n
// Same caps as pilotCycle.ts: topic create 2 HBAR, record query 0.1 HBAR
const CAP = { topic: 2n * TINYBAR, recordQuery: TINYBAR / 10n }

const own: Record<string, string> = {}
const rest = process.argv.slice(2).filter(arg => {
  const m = /^--(secrets-file|initial-hbar|escrow)=(.*)$/.exec(arg)
  if (m) own[m[1]] = m[2]
  return !m
})
const ARGS = parseDeployArgs(rest)
if (ARGS.step) throw new Error(`Unexpected argument ${ARGS.step}: this script has no steps`)
const NET = networkConfig(ARGS.network, process.env)
const ROOT = path.resolve(process.cwd(), '..')
const PATHS = deploymentPaths(NET, ROOT, process.env, dir => isIgnoredByGit(ROOT, dir))
dotenv.config({ path: PATHS.env })
const SECRETS = stagingSecretsTarget(NET.name as 'testnet' | 'solo', own['secrets-file'], ROOT)
// 48 HBAR keeps the worst case (initial balance plus every cap) inside the 52 HBAR approved on 2026-11-02
const INITIAL_TINYBAR = hbarToTinybar(own['initial-hbar'] ?? '48')
if (own.escrow !== undefined && NET.name !== 'solo') throw new Error('--escrow is for a Solo rehearsal only; testnet reads the v3.1 deployment record')

const hbar = (t: bigint) => `${t / TINYBAR}.${(t % TINYBAR).toString().padStart(8, '0')} HBAR`
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function mirror(pathname: string): Promise<any> {
  const response = await fetchWithTimeout(`${NET.mirror}${pathname}`)
  if (!response.ok) throw new Error(`Mirror Node ${response.status} for ${pathname}`)
  return response.json()
}

// The Mirror Node trails consensus by a few seconds: a read right after a transaction is retried
async function mirrorWhenVisible(pathname: string): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    try { return await mirror(pathname) } catch (error) {
      if (attempt === 10) throw error
      await sleep(3000)
    }
  }
}

function client(id: AccountId, key: PrivateKey): Client {
  const c = NET.node ? Client.forNetwork({ [NET.node.address]: AccountId.fromString(NET.node.account) }) : Client.forTestnet()
  c.setOperator(id, key).setMaxAttempts(40).setMaxBackoff(16_000)
  c.setDefaultMaxQueryPayment(Hbar.fromTinybars(CAP.recordQuery.toString()))
  return c
}

// The receipt (free) gives the status and the created id; the fee charged is read from the Mirror Node,
// never with the paid record query
async function settle(response: TransactionResponse, c: Client, label: string) {
  const receipt = await response.getReceipt(c)
  const id = response.transactionId.toString()
  const [payer, time] = id.split('@')
  const tx = (await mirrorWhenVisible(`/api/v1/transactions/${payer}-${time.replace('.', '-')}`)).transactions?.[0]
  const out = { transactionId: id, status: receipt.status.toString(), feeTinybar: String(tx?.charged_tx_fee ?? 'unknown') }
  console.log(`${label}: ${out.status} ${out.transactionId} fee ${out.feeTinybar} tinybar`)
  return { receipt, out }
}

async function operator(): Promise<{ id: AccountId; key: PrivateKey }> {
  const prefix = NET.name === 'testnet' ? 'HEDERA_TESTNET_OPERATOR' : 'SOLO_OPERATOR'
  const id = AccountId.fromString(process.env[`${prefix}_ID`] ?? '')
  const raw = process.env[`${prefix}_KEY`]
  if (!raw) throw new Error(`${prefix}_KEY is missing in ${PATHS.env}`)
  const account = await mirror(`/api/v1/accounts/${id.toString()}`)
  const key = parseAccountKey(raw, String(account.key?.key ?? ''))
  assertNotRetiredDeployer([account.evm_address])
  return { id, key }
}

async function main(): Promise<void> {
  // A Solo rehearsal of this script never touches the escrow, only writes its address
  const escrow = own.escrow !== undefined ? escrowFromRecord({ escrow: { evmAddress: own.escrow } }) : escrowFromRecord(JSON.parse(fs.readFileSync(PATHS.state, 'utf8')))
  const have = presentKeys(SECRETS)
  const rates = await mirror('/api/v1/network/exchangerate').then(r => [r.current_rate, r.next_rate] as ExchangeRate[])

  const plan: Array<PlannedTx & { cap: bigint }> = []
  if (!have.has('HEDERA_ACCOUNT_ID')) {
    const cap = feeCapTinybar({ kind: 'cryptoCreate', keys: 1 }, rates)
    const fee = tinycentsToTinybar(scheduleFeeTinycents({ kind: 'cryptoCreate', keys: 1 }), rates[0])
    plan.push({ label: 'AccountCreate staging operator (ECDSA alias)', payer: 'deployment operator', cap, maxFeeTinybar: cap + CAP.recordQuery,
      valueTinybar: INITIAL_TINYBAR, expected: `schedule fee ${hbar(fee)}` })
  }
  if (!have.has('HCS_TOPIC_ID')) {
    plan.push({ label: 'TopicCreate staging audit topic (submit key = staging operator)', payer: 'staging operator', cap: CAP.topic,
      maxFeeTinybar: CAP.topic + CAP.recordQuery, expected: 'cap as in pilotCycle.ts; no schedule entry in lib/testnetDeploy.ts' })
  }

  console.log(`staging provisioning on ${NET.name}; secrets file ${SECRETS}; escrow ${escrow}`)
  console.log(`already present: ${[...have].sort().join(', ') || 'nothing'}`)
  for (const tx of plan) {
    console.log(`  - ${tx.label} | payer ${tx.payer} | cap ${hbar(tx.maxFeeTinybar)}${tx.valueTinybar ? ` | moves ${hbar(tx.valueTinybar)}` : ''} | expected: ${tx.expected}`)
  }
  console.log(`  worst case ${hbar(worstCaseTinybar(plan))}; budget ${ARGS.budgetTinybar === null ? 'not given' : hbar(ARGS.budgetTinybar)}`)
  if (ARGS.dryRun) { console.log('dry run: nothing was written or sent'); return }
  assertWithinBudget(plan, ARGS.budgetTinybar)

  // Local secrets first: nothing on-chain depends on them, and the key must exist before its account
  if (!have.has('JWT_SECRET')) storeSecret(SECRETS, 'JWT_SECRET', crypto.randomBytes(48).toString('base64url'))
  if (!have.has('ESCROW_CONTRACT_ADDRESS')) storeSecret(SECRETS, 'ESCROW_CONTRACT_ADDRESS', escrow)
  if (!have.has('HEDERA_PRIVATE_KEY')) storeSecret(SECRETS, 'HEDERA_PRIVATE_KEY', PrivateKey.generateECDSA().toStringDer())
  const stagingKey = parsePrivateKey(readKey(SECRETS, 'HEDERA_PRIVATE_KEY')!)
  const alias = '0x' + stagingKey.publicKey.toEvmAddress()
  assertNotRetiredDeployer([alias])

  if (!have.has('HEDERA_ACCOUNT_ID')) {
    const op = await operator()
    const c = client(op.id, op.key)
    const created = await settle(await new AccountCreateTransaction().setECDSAKeyWithAlias(stagingKey)
      .setInitialBalance(Hbar.fromTinybars(INITIAL_TINYBAR.toString())).setAccountMemo('W.A.T.A. staging operator')
      .setMaxTransactionFee(Hbar.fromTinybars(plan[0].cap.toString())).execute(c), c, 'staging operator account')
    c.close()
    storeSecret(SECRETS, 'HEDERA_ACCOUNT_ID', created.receipt.accountId!.toString())
  }
  const accountId = AccountId.fromString(readKey(SECRETS, 'HEDERA_ACCOUNT_ID')!)
  // The ledger must hold this key for this account: refuses a secrets file whose key and account disagree
  const onLedger = await mirrorWhenVisible(`/api/v1/accounts/${accountId.toString()}`)
  parseAccountKey(readKey(SECRETS, 'HEDERA_PRIVATE_KEY')!, String(onLedger.key?.key ?? ''))
  if (String(onLedger.evm_address).toLowerCase() !== alias) throw new Error('The staging account EVM address is not the alias of its key')

  if (!have.has('HCS_TOPIC_ID')) {
    const c = client(accountId, stagingKey)
    const topicCap = plan.find(tx => tx.label.startsWith('TopicCreate'))!.cap
    const topic = await settle(await new TopicCreateTransaction().setTopicMemo(`W.A.T.A. staging audit (${NET.name})`)
      .setSubmitKey(stagingKey.publicKey).setMaxTransactionFee(Hbar.fromTinybars(topicCap.toString())).execute(c), c, 'staging audit topic')
    c.close()
    storeSecret(SECRETS, 'HCS_TOPIC_ID', topic.receipt.topicId!.toString())
  }
  const topicId = readKey(SECRETS, 'HCS_TOPIC_ID')!
  const topicOnLedger = await mirrorWhenVisible(`/api/v1/topics/${topicId}`)
  if (topicOnLedger.submit_key?.key?.toLowerCase() !== stagingKey.publicKey.toStringRaw().toLowerCase()) {
    throw new Error('The staging topic submit key is not the staging operator key')
  }

  const after = await mirrorWhenVisible(`/api/v1/accounts/${accountId.toString()}`)
  const mode = (fs.statSync(SECRETS).mode & 0o777).toString(8)
  console.log(JSON.stringify({
    network: NET.name, stagingAccount: accountId.toString(), stagingEvmAddress: alias, balanceTinybar: String(after.balance?.balance),
    auditTopic: topicId, escrow, secretsFile: SECRETS, secretsFileMode: mode, keysPresent: [...presentKeys(SECRETS)].sort()
  }, null, 2))
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
