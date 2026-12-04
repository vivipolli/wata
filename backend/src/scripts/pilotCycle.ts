/**
 * Pilot cycle on the v3.1 escrow (fixed funder, CoorRe mandate gate), driven through the backend's real
 * HTTP routes in process, with real INEA measurements. The same code runs on a local Solo network
 * (--network=solo, the rehearsal) and on Hedera testnet (--network=testnet); only the network changes.
 * Contracts, accounts and the mandate come from the v3.1 deployment record written by
 * testnetDeployEscrow.ts. Never runs on mainnet.
 *
 * Wallet path, exactly as the app does it: the funder deposits and the delegate decides by sending EVM
 * transactions through the JSON-RPC relay, and the backend confirms them by their 0x hash.
 *
 * Safety: --dry-run prints the plan and sends nothing; --budget-hbar stops the run when the pilot
 * accounts' balances fall by more than the budget (deposits counted); every step is simulated for free
 * first; on-chain accounting invariants are checked after every step.
 *
 * Usage (from backend/; PILOT_WORK_DIR absolute, outside the repository or ignored by git):
 *   npx tsx src/scripts/pilotCycle.ts <setup|run|refund> --network=<testnet|solo>
 *     [--agreement=<STATION>] [--periods=<n>] [--dry-run] [--budget-hbar=<amount>]
 *   setup   imports the measurements, creates and links the agreements, deposits from the funder wallet
 *   run     scores, decides through the mandate (delegate wallet), releases and records the next periods
 *   refund  the admin returns each agreement's free balance to its funder
 * Solo also needs SOLO_RELAY_URL (loopback). Measurements: INEA_CANONICAL_CSV, INEA_SPREADSHEET_SHA256.
 */
import { isIgnoredByGit } from './lib/gitIgnore'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import dotenv from 'dotenv'
import { fetchWithTimeout } from '../utils/fetchTimeout'
import { Interface, JsonRpcProvider, Wallet } from 'ethers'
import {
  AccountId, Client, ContractExecuteTransaction, ContractId, Hbar, PrivateKey, TopicCreateTransaction,
  TopicMessageSubmitTransaction, TransactionId, TransferTransaction
} from '@hashgraph/sdk'
import {
  assertNotRetiredDeployer, assertRoomInBudget, deploymentPaths, hbarToTinybar, networkConfig, parseAccountKey,
  parsePrivateKey, PERIOD_STATE, pilotPeriodFinished, PlannedTx, tinybarToRelayWeibar
} from './lib/testnetDeploy'
import { ESCROW_EXECUTE_MAX_FEE_TINYBAR } from '../services/hedera'

const ROOT = path.resolve(process.cwd(), '..')
const args = process.argv.slice(2)
const mode = args[0]
const flag = (name: string) => args.find(a => a.startsWith(`--${name}=`))?.split('=')[1]
const dryRun = args.includes('--dry-run')
const only = flag('agreement')
const maxPeriods = Number(flag('periods') ?? 1000)
const budgetHbar = flag('budget-hbar')
if (!['setup', 'run', 'refund'].includes(mode)) {
  throw new Error('usage: pilotCycle.ts <setup|run|refund> --network=<testnet|solo> [--agreement=STATION] [--periods=n] [--dry-run] [--budget-hbar=n]')
}

const NET = networkConfig(flag('network'), process.env)
const isIgnored = (dir: string) => isIgnoredByGit(ROOT, dir)
const PATHS = deploymentPaths(NET, ROOT, process.env, isIgnored)
dotenv.config({ path: PATHS.env })
const WORK = process.env.PILOT_WORK_DIR ?? ''
if (!path.isAbsolute(WORK)) throw new Error('PILOT_WORK_DIR must be an absolute path')
if (path.resolve(WORK).startsWith(ROOT + path.sep) && !isIgnored(WORK)) throw new Error('PILOT_WORK_DIR is inside the repository and not ignored by git')

const LOOPBACK_URL = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/?$/
// Hashio is the public testnet relay; a Solo relay must be on this machine
const RELAY = NET.name === 'testnet' ? 'https://testnet.hashio.io/api' : (process.env.SOLO_RELAY_URL ?? '')
if (NET.name === 'solo' && !LOOPBACK_URL.test(RELAY)) throw new Error('SOLO_RELAY_URL must be the loopback address of the local relay')

// The v3.1 deployment record: contracts, role accounts and the mandate
const DEPLOY = JSON.parse(fs.readFileSync(PATHS.state, 'utf8'))
for (const key of ['escrow', 'gate', 'mandate', 'accounts', 'financialManagerSet']) if (!DEPLOY[key]) throw new Error(`The deployment record has no ${key}: finish testnetDeployEscrow.ts first`)
const ESCROW = { id: DEPLOY.escrow.id as string, evm: String(DEPLOY.escrow.evmAddress).toLowerCase() }
const GATE = { id: DEPLOY.gate.id as string, evm: String(DEPLOY.gate.evmAddress).toLowerCase() }
const MANDATE_ID = String(DEPLOY.mandate.mandateId).toLowerCase()
const A = DEPLOY.accounts as Record<'admin' | 'financialManager' | 'oracle' | 'producer' | 'funder', { id: string; evmAddress: string }>
// The human delegate of the mandate is the financial manager role account
const DELEGATE = A.financialManager
assertNotRetiredDeployer(Object.values(A).map(a => a.evmAddress))

const THRESHOLD = 70
const PERIOD_TINYBAR = 200_000_000n
const CAP = { topic: 200_000_000n, message: 100_000_000n, transfer: 100_000_000n, contract: 50_000_000n, recordQuery: 100_000_000n } as const
const capTx = (label: string, maxFeeTinybar: bigint, valueTinybar?: bigint): PlannedTx => ({ label, payer: 'pilot accounts', maxFeeTinybar, valueTinybar, expected: 'cap only' })
const PERIOD_PLAN = [
  capTx('submitBatch', ESCROW_EXECUTE_MAX_FEE_TINYBAR), capTx('submit record', CAP.recordQuery), capTx('submit HCS', CAP.message),
  capTx('decide (wallet)', CAP.contract),
  capTx('release', ESCROW_EXECUTE_MAX_FEE_TINYBAR), capTx('release record', CAP.recordQuery), capTx('release HCS', CAP.message)
]
const YEARS = [2015, 2016, 2017, 2018, 2019, 2020]
// Periods each pilot agreement may open on-chain (escrow v3.2 limits them per agreement): the years it scores, with room for a reopened one
const PERIOD_COUNT = 12
// Stations chosen by data coverage, not by outcome. Every governance path is exercised: HYBRID approved,
// HYBRID rejected by the manager (SP0010 2015), AUTO (IM0010) and below threshold (RO0015 2018).
type Verdict = 'approve' | 'reject'
const PLAN: Record<string, { years: number[]; label: string; mode: 'HYBRID' | 'AUTO'; verdicts?: Record<number, Verdict> }> = {
  MC0010: { years: YEARS, label: 'agreement A', mode: 'HYBRID' },
  SP0010: { years: YEARS, label: 'agreement B', mode: 'HYBRID', verdicts: { 2015: 'reject' } },
  RB0010: { years: YEARS, label: 'agreement C', mode: 'HYBRID' },
  RO0015: { years: [2018], label: 'failure case (below threshold)', mode: 'HYBRID' },
  IM0010: { years: [2019], label: 'AUTO case', mode: 'AUTO' }
}
// Raw spreadsheet codes of each bulletin station (backend/src/score/stations.ts)
const RAW_STATIONS = ['00RJ04MC0010', '00RJ24MC0010', '00RJ04SP0010', '00RJ24SP0010', '00RJ04RB0010', '00RJ24RB0010', '00RJ04RO0015', '00RJ04IM0010']

const STATE_PATH = path.join(WORK, `pilot-state-${NET.name}.json`)
type State = { topicId?: string; measurementsImported?: boolean; agreements: Record<string, any>; periods: Record<string, any>; refunds: Record<string, any> }
const state: State = fs.existsSync(STATE_PATH) ? JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')) : { agreements: {}, periods: {}, refunds: {} }
state.refunds ??= {}
const save = () => fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const hbar = (t: bigint) => `${t < 0n ? '-' : ''}${(t < 0n ? -t : t) / 100_000_000n}.${((t < 0n ? -t : t) % 100_000_000n).toString().padStart(8, '0')} HBAR`
async function mirror(p: string, init?: RequestInit): Promise<any> {
  const r = await fetchWithTimeout(`${NET.mirror}/api/v1${p}`, init)
  if (!r.ok) throw new Error(`Mirror Node ${r.status} for ${p}`)
  return r.json()
}
const balanceOf = async (id: string) => BigInt((await mirror(`/accounts/${id}`)).balance.balance)
const roleKey = (name: string) => {
  const raw = process.env[`WATA_${NET.keyPrefix}_${name}`]
  if (!raw) throw new Error(`WATA_${NET.keyPrefix}_${name} is missing in ${PATHS.env}`)
  return parsePrivateKey(raw)
}

// The compiled ABI, the same one the deployed bytecode was built with (admin functions included)
const IFACE = new Interface(JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts', 'artifacts', 'contracts', 'PESEscrowV3.sol', 'PESEscrowV3.json'), 'utf8')).abi)
async function read(fn: string, a: any[] = [], to = ESCROW.evm): Promise<any> {
  const r = await mirror('/contracts/call', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to, data: IFACE.encodeFunctionData(fn, a), estimate: false, block: 'latest' }) })
  return IFACE.decodeFunctionResult(fn, r.result)[0]
}
async function simulate(label: string, to: string, from: string, data: string, valueTinybar?: bigint): Promise<number> {
  let r!: Response
  let j: any
  // The Mirror Node trails consensus by a few seconds: AgreementNotFound (0x9cc59cb9) right after a
  // create is retried; any other revert stops at once
  for (let attempt = 1; ; attempt++) {
    r = await fetchWithTimeout(`${NET.mirror}/api/v1/contracts/call`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to, from, data, estimate: true, block: 'latest', ...(valueTinybar ? { value: Number(valueTinybar) } : {}) }) })
    j = await r.json().catch(() => ({}))
    if (r.ok || attempt === 8 || !JSON.stringify(j).includes('0x9cc59cb9')) break
    await sleep(5000)
  }
  if (!r.ok) throw new Error(`${label} simulation failed, nothing was sent: ${JSON.stringify(j).slice(0, 200)}`)
  return Math.ceil(parseInt(j.result, 16) * 1.2)
}

// Accounting invariants of the escrow, read for free after every step
async function invariants(label: string, onchainIds: number[]): Promise<void> {
  const total = BigInt(await read('totalLiabilities'))
  const balance = await balanceOf(ESCROW.id)
  if (balance < total) throw new Error(`${label}: escrow balance ${balance} is below its liabilities ${total}`)
  for (const id of onchainIds) {
    const a = await read('getAgreement', [id])
    const free = BigInt(await read('freeBalance', [id]))
    if (BigInt(a.deposited) !== BigInt(a.released) + BigInt(a.refunded) + BigInt(a.committed) + free) {
      throw new Error(`${label}: agreement ${id} does not balance: deposited ${a.deposited} != released ${a.released} + refunded ${a.refunded} + committed ${a.committed} + free ${free}`)
    }
  }
  console.log(`  invariants ok after ${label}: liabilities ${hbar(total)}, escrow balance ${hbar(balance)}`)
}

async function main(): Promise<void> {
  fs.mkdirSync(WORK, { recursive: true, mode: 0o700 })
  const stations = Object.keys(PLAN).filter(s => !only || s === only)
  console.log(`network ${NET.name} (chain ${NET.chainId}); escrow ${ESCROW.id}; gate ${GATE.id}; relay ${RELAY}`)
  for (const s of stations) console.log(`  ${s} (${PLAN[s].label}, ${PLAN[s].mode}): ${PLAN[s].years.join(',')}`)
  console.log('escrow paused:', await read('paused'), '| approvalWindow:', String(await read('approvalWindow')), 's | financialManager is the gate:', String(await read('financialManager')).toLowerCase() === GATE.evm)
  if (String(await read('financialManager')).toLowerCase() !== GATE.evm) throw new Error('The escrow financial manager is not the mandate gate')
  if (dryRun) { console.log(`dry run: ${mode}; nothing was sent`); return }
  if (!budgetHbar) throw new Error('This run sends transactions: pass the approved budget with --budget-hbar=<amount>')

  // Operator (fees of the topic and top-ups) and the role accounts the backend and the wallets use
  const prefix = NET.name === 'testnet' ? 'HEDERA_TESTNET_OPERATOR' : 'SOLO_OPERATOR'
  const opId = AccountId.fromString(process.env[`${prefix}_ID`] ?? '')
  const opAccount = await mirror(`/accounts/${opId}`)
  const opKey = parseAccountKey(process.env[`${prefix}_KEY`] ?? '', String(opAccount.key.key))
  assertNotRetiredDeployer([opAccount.evm_address])
  const mk = (id: string, key: PrivateKey) => {
    const c = NET.node ? Client.forNetwork({ [NET.node.address]: AccountId.fromString(NET.node.account) }) : Client.forTestnet()
    c.setOperator(AccountId.fromString(id), key).setMaxAttempts(40).setMaxBackoff(16000)
    c.setDefaultMaxQueryPayment(new Hbar(0.1))
    return c
  }
  const operator = mk(opId.toString(), opKey)
  const adminKeys = [roleKey('ADMIN_KEY_1'), roleKey('ADMIN_KEY_2')]
  const provider = new JsonRpcProvider(RELAY, NET.chainId, { staticNetwork: true })
  const wallet = (key: PrivateKey) => new Wallet('0x' + key.toStringRaw(), provider)
  // Sends from a wallet through the relay at the relay's own gas price (eth_gasPrice, in weibar): fee
  // estimates derived from block base fees are below the Hedera minimum. The worst-case fee must fit the cap.
  async function sendFromWallet(label: string, from: Wallet, tx: { to: string; data: string; value?: bigint }): Promise<string> {
    const gasPrice = BigInt(await provider.send('eth_gasPrice', []))
    const gasLimit = ((await provider.estimateGas({ ...tx, from: from.address })) * 12n) / 10n
    const worstFeeTinybar = (gasLimit * gasPrice) / 10_000_000_000n
    if (worstFeeTinybar > CAP.contract) throw new Error(`${label}: worst-case fee ${worstFeeTinybar} tinybar is above the cap ${CAP.contract}; nothing was sent`)
    const sent = await from.sendTransaction({ ...tx, gasPrice, gasLimit, type: 0 })
    const receipt = await sent.wait()
    if (!receipt || receipt.status !== 1) throw new Error(`${label}: the relay reported a failed transaction ${sent.hash}`)
    return sent.hash
  }
  const funderWallet = wallet(roleKey('FUNDER_KEY'))
  const delegateWallet = wallet(roleKey('FINANCIAL_MANAGER_KEY'))
  if (funderWallet.address.toLowerCase() !== A.funder.evmAddress.toLowerCase() || delegateWallet.address.toLowerCase() !== DELEGATE.evmAddress.toLowerCase()) {
    throw new Error('The funder or delegate key does not match the deployment record')
  }

  const pilotAccounts = [opId.toString(), A.admin.id, DELEGATE.id, A.oracle.id, A.funder.id]
  const totalBalance = async () => { let t = 0n; for (const id of pilotAccounts) t += await balanceOf(id); return t }
  const budget = hbarToTinybar(budgetHbar)
  const startBalance = await totalBalance()
  const spent = async () => startBalance - (await totalBalance())
  const guard = async (label: string) => { const s = await spent(); if (s > budget) throw new Error(`${label}: balances fell by ${hbar(s)}, over the budget of ${hbar(budget)}`) }
  const reserve = async (label: string, plan: PlannedTx[]) => assertRoomInBudget(label, await spent(), plan, budget)

  // Backend modules read the network and accounts at import: set the environment first
  const dbFile = path.join(WORK, `pilot-${NET.name}.db`)
  Object.assign(process.env, {
    DATABASE_URL: `file:${dbFile}`, NODE_ENV: 'production', JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    HEDERA_NETWORK: NET.name === 'solo' ? 'local' : 'testnet', HEDERA_CHAIN_ID: String(NET.chainId),
    ...(NET.node ? { LOCAL_NODE_ADDRESS: NET.node.address, LOCAL_NODE_ACCOUNT: NET.node.account } : {}),
    MIRROR_NODE_URL: NET.mirror, HEDERA_ACCOUNT_ID: A.oracle.id, HEDERA_PRIVATE_KEY: roleKey('ORACLE_KEY').toStringDer(),
    ESCROW_CONTRACT_ADDRESS: ESCROW.evm, CONTRACT_ADDRESS: ESCROW.evm, COORRE_GATE_ADDRESS: GATE.evm, COORRE_MANDATE_ID: MANDATE_ID, SCORE_VERSION: '1'
  })
  if (!fs.existsSync(dbFile)) {
    execFileSync('npx', ['prisma', 'migrate', 'deploy'], { env: process.env, stdio: 'inherit' })
  }

  const express = (await import('express')).default
  const request = (await import('supertest')).default
  const jwt = (await import('jsonwebtoken')).default
  const { PrismaDatabase } = await import('./../services/orm/prismaDatabase')
  const { HederaService } = await import('./../services/hedera')
  const { ScorePeriodOracle } = await import('./../services/scorePeriod')
  const agreementRoutes = (await import('./../routes/agreements')).default
  const oracleRoutes = (await import('./../routes/oracle')).default
  const paymentRoutes = (await import('./../routes/payments')).default
  const decisionRoutes = (await import('./../routes/decisions')).default
  const db = new PrismaDatabase()
  await db.initialize()
  const ledger = new HederaService()
  await ledger.initialize()

  if (!state.measurementsImported) {
    const csv = process.env.INEA_CANONICAL_CSV ?? ''
    const sha = process.env.INEA_SPREADSHEET_SHA256 ?? ''
    if (!csv || !/^[0-9a-f]{64}$/.test(sha)) throw new Error('INEA_CANONICAL_CSV and INEA_SPREADSHEET_SHA256 are required to import the measurements')
    execFileSync('npx', ['tsx', 'src/scripts/importIneaMeasurements.ts', csv, sha, RAW_STATIONS.join(',')], { env: process.env, stdio: 'inherit' })
    state.measurementsImported = true; save()
  }
  if (!state.topicId) {
    await reserve('topic', [capTx('TopicCreate', CAP.topic)])
    const t = await (await new TopicCreateTransaction().setTopicMemo(`WATA pilot audit (${NET.name})`).setSubmitKey(opKey.publicKey).setMaxTransactionFee(Hbar.fromTinybars(CAP.topic.toString())).execute(operator)).getReceipt(operator)
    state.topicId = t.topicId!.toString(); save(); console.log('topic', state.topicId)
  }
  const audit = { async publishAuditRecord(record: object): Promise<string> {
    const r = await new TopicMessageSubmitTransaction().setTopicId(state.topicId!).setMessage(JSON.stringify(record)).setMaxTransactionFee(Hbar.fromTinybars(CAP.message.toString())).execute(operator)
    await r.getReceipt(operator); return r.transactionId.toString() } }
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/agreements', agreementRoutes(ledger, db))
  app.use('/api/oracle', oracleRoutes(db, ledger, { scorePeriod: new ScorePeriodOracle(db as any, () => ledger.getEscrowService(), async () => audit as any) }))
  app.use('/api/payments', paymentRoutes(ledger, db, { audit: audit as any }))
  app.use('/api/decisions', decisionRoutes(db))
  const stamp = crypto.randomBytes(4).toString('hex')
  // The manager's linked wallet is the mandate's human delegate; the investor's is the fixed funder
  const manager = await db.createUser({ email: `manager-${stamp}@pilot.local`, name: 'Manager', password: crypto.randomBytes(16).toString('hex'), role: 'MANAGER', address: DELEGATE.evmAddress.toLowerCase(), isActive: true } as any)
  const investor = await db.createUser({ email: `investor-${stamp}@pilot.local`, name: 'Funder', password: crypto.randomBytes(16).toString('hex'), role: 'INVESTOR', address: A.funder.evmAddress.toLowerCase(), isActive: true } as any)
  const bearer = (userId: number, email: string, role: string) => ({ Authorization: `Bearer ${jwt.sign({ userId, email, role }, process.env.JWT_SECRET!, { algorithm: 'HS256', expiresIn: '2h', issuer: 'wata-chain', audience: 'wata-users' })}` })
  const asManager = bearer(manager, `manager-${stamp}@pilot.local`, 'MANAGER')
  const asInvestor = bearer(investor, `investor-${stamp}@pilot.local`, 'INVESTOR')
  const ok = (name: string, res: { status: number; body: any }, expected: number) => {
    if (res.status !== expected) throw new Error(`${name}: expected HTTP ${expected}, got ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`)
    return res.body.data
  }
  // Retries only while the Mirror Node has not indexed a fresh transaction yet
  async function untilVisible(name: string, call: () => Promise<{ status: number; body: any }>, expected: number) {
    let res = await call()
    for (let i = 0; i < 20 && (res.status === 404 || (res.status === 409 && res.body?.code === 'NOT_VISIBLE_YET')); i++) { await sleep(3000); res = await call() }
    return ok(name, res, expected)
  }
  const linked = () => Object.values(state.agreements).filter((a: any) => a.onchainId != null).map((a: any) => a.onchainId as number)

  try {
    if (mode === 'setup') {
      const pending = stations.filter(s => !state.agreements[s]?.depositTx)
      const need = BigInt(pending.reduce((t, s) => t + PLAN[s].years.length, 0)) * PERIOD_TINYBAR + 200_000_000n
      const have = await balanceOf(A.funder.id)
      if (have < need) {
        await reserve('funder top-up', [capTx('Transfer', CAP.transfer, need - have)])
        const r = await new TransferTransaction().addHbarTransfer(opId, Hbar.fromTinybars((-(need - have)).toString())).addHbarTransfer(AccountId.fromString(A.funder.id), Hbar.fromTinybars((need - have).toString())).setMaxTransactionFee(Hbar.fromTinybars(CAP.transfer.toString())).execute(operator)
        await r.getReceipt(operator); console.log('funder topped up by', hbar(need - have))
      }
      for (const station of stations) {
        const cfg = PLAN[station]
        // Each phase is recorded as soon as it is on the ledger, so a failure never repeats a paid step
        const ag = state.agreements[station] ?? (state.agreements[station] = {})
        if (ag.done) { console.log(station, 'already set up'); continue }
        if (!ag.dbId) {
          const created = ok('createAgreement', await request(app).post('/api/agreements').set(asManager).send({
            producerName: `Produtor ${station} (teste)`, producerAddress: A.producer.evmAddress, baseValue: 1, hectares: 1,
            periodAmount: PERIOD_TINYBAR.toString(), scoreThreshold: THRESHOLD, periodCount: PERIOD_COUNT, governanceMode: cfg.mode, stationCode: station,
            funderAddress: A.funder.evmAddress
          }), 201)
          ag.dbId = created.id; ag.escrowCallArgs = created.escrowCall.args; save()
        }
        if (!ag.createTx) {
          await reserve('createAgreement ' + station, [capTx('createAgreement', CAP.contract)])
          const c = ag.escrowCallArgs
          ag.onchainId = Number(await read('agreementCount'))
          const data = IFACE.encodeFunctionData('createAgreement', [c.producer, c.funder, BigInt(c.periodAmount), c.scoreThreshold, cfg.mode === 'AUTO' ? 0 : 1, c.periodCount])
          const gas = await simulate('createAgreement', ESCROW.evm, A.admin.evmAddress, data)
          const tx = await new ContractExecuteTransaction().setTransactionId(TransactionId.generate(AccountId.fromString(A.admin.id))).setContractId(ContractId.fromString(ESCROW.id)).setGas(gas).setFunctionParameters(Buffer.from(data.slice(2), 'hex')).setMaxTransactionFee(Hbar.fromTinybars(CAP.contract.toString())).freezeWith(operator)
          for (const k of adminKeys) await tx.sign(k)
          const resp = await tx.execute(operator); await resp.getReceipt(operator)
          ag.createTx = resp.transactionId.toString(); save()
        }
        if (!ag.linked) {
          await untilVisible('linkOnchain', () => request(app).post(`/api/agreements/${ag.dbId}/link-onchain`).set(asManager).send({ onchainAgreementId: ag.onchainId, transactionId: ag.createTx }), 200)
          ag.linked = true; save()
        }
        if (!ag.depositTx) {
          const amount = BigInt(cfg.years.length) * PERIOD_TINYBAR
          await reserve('deposit ' + station, [capTx('deposit', CAP.contract, amount)])
          const dep = ok('depositCall', await request(app).post(`/api/payments/deposit-call/${ag.dbId}`).set(asInvestor).send({ amountTinybar: amount.toString() }), 200)
          await simulate('deposit', ESCROW.evm, A.funder.evmAddress, dep.callData, BigInt(dep.payableTinybar))
          // The funder's wallet sends it through the relay, as the app does
          ag.depositTx = await sendFromWallet(`deposit ${station}`, funderWallet, { to: ESCROW.evm, data: dep.callData, value: tinybarToRelayWeibar(dep.payableTinybar) })
          ag.depositedTinybar = amount.toString(); save()
        }
        if (!ag.done) {
          const confirmed = await untilVisible('depositConfirm', () => request(app).post('/api/payments/deposits/confirm').set(asInvestor).send({ agreementId: ag.dbId, transactionId: ag.depositTx }), 201)
          if (confirmed.amount !== ag.depositedTinybar) throw new Error(`deposit ${station}: the ledger recorded ${confirmed.amount} tinybar, expected ${ag.depositedTinybar}`)
          ag.done = true; save()
        }
        console.log(station, JSON.stringify({ dbId: ag.dbId, onchainId: ag.onchainId, createTx: ag.createTx, depositTx: ag.depositTx }))
        await invariants('setup ' + station, linked())
        await guard('setup ' + station)
      }
    } else if (mode === 'run') {
      let count = 0
      for (const station of stations) {
        const ag = state.agreements[station]
        if (!ag?.done) throw new Error(`${station} is not set up: run setup first`)
        for (const year of PLAN[station].years) {
          const key = `${station}:${year}`
          if (state.periods[key]?.finished) continue
          if (count >= maxPeriods) break
          count++
          const rec = state.periods[key] ?? (state.periods[key] = { year })
          await reserve(key, PERIOD_PLAN)
          if ((await balanceOf(A.oracle.id)) < 60_000_000n) throw new Error(`${key}: the oracle account holds less than 0.6 HBAR; top it up first`)
          // 1. Score and submit (the oracle account signs through the backend)
          if (!rec.submitTx) {
            const d = ok(`scorePeriod ${key}`, await request(app).post('/api/oracle/score-period').set(asManager).send({ agreementId: ag.dbId, from: `${year}-01-01`, to: `${year}-12-31T23:59:59Z` }), 201)
            Object.assign(rec, { periodId: d.periodId, auditHash: d.auditHash, onchainScore: d.onchainScore, submitTx: d.transactionId })
            save(); await sleep(6000)
          }
          rec.stateCode = Number((await read('getPeriod', [ag.onchainId, rec.periodId])).state)
          // 2. Decision by the mandate through the manager route, signed by the delegate's wallet
          if (rec.stateCode === PERIOD_STATE.PendingApproval && !rec.decideTx) {
            const verdict: Verdict = PLAN[station].verdicts?.[year] ?? 'approve'
            const prep = await untilVisible(`decisionCall ${key}`, () => request(app).post(`/api/decisions/call/${ag.dbId}/${rec.periodId}`).set(asManager).send({ verdict }), 200)
            const decideHash = await sendFromWallet(`decide ${key}`, delegateWallet, { to: prep.to, data: prep.data })
            await untilVisible(`decisionConfirm ${key}`, () => request(app).post('/api/decisions/confirm').set(asManager).send({ evidenceHash: prep.evidenceHash, transactionHash: decideHash }), 200)
            Object.assign(rec, { verdict, decideTx: decideHash, evidenceHash: prep.evidenceHash })
            save(); await sleep(6000)
            rec.stateCode = Number((await read('getPeriod', [ag.onchainId, rec.periodId])).state)
          }
          // 3. Release through the backend (only Approved periods are paid)
          if (rec.stateCode === PERIOD_STATE.Approved && !rec.releaseTx) {
            const before = await balanceOf(A.producer.id)
            let res = await request(app).post(`/api/payments/trigger-check/${ag.dbId}`).set(asManager).send({})
            const retryId = rec.paymentId ?? res.body?.data?.paymentId
            if (res.status !== 200 && retryId != null) res = await request(app).post(`/api/payments/process/${retryId}`).set(asManager).send({})
            const r = ok(`release ${key}`, res, 200)
            await sleep(6000)
            const after = await balanceOf(A.producer.id)
            Object.assign(rec, { releaseTx: r.transactionId ?? r.payment?.transaction_id ?? null, paymentId: r.paymentId, producerDeltaTinybar: (after - before).toString() })
            if (after - before !== PERIOD_TINYBAR) throw new Error(`${key}: producer balance changed by ${after - before}, expected ${PERIOD_TINYBAR}`)
            rec.stateCode = Number((await read('getPeriod', [ag.onchainId, rec.periodId])).state)
          }
          // 4. A period the manager rejected on purpose (planned verdict) is closed without payment by the
          // admin, so the cycle ends in a final state; any other rejection or review stops for a human
          if (rec.stateCode === PERIOD_STATE.Rejected && rec.verdict === 'reject' && !rec.closeTx) {
            await reserve(`closeNoPay ${key}`, [capTx('closeNoPay', CAP.contract)])
            const data = IFACE.encodeFunctionData('closeNoPay', [ag.onchainId, rec.periodId])
            const gas = await simulate(`closeNoPay ${key}`, ESCROW.evm, A.admin.evmAddress, data)
            const tx = await new ContractExecuteTransaction().setTransactionId(TransactionId.generate(AccountId.fromString(A.admin.id))).setContractId(ContractId.fromString(ESCROW.id)).setGas(gas).setFunctionParameters(Buffer.from(data.slice(2), 'hex')).setMaxTransactionFee(Hbar.fromTinybars(CAP.contract.toString())).freezeWith(operator)
            for (const k of adminKeys) await tx.sign(k)
            const resp = await tx.execute(operator); await resp.getReceipt(operator)
            rec.closeTx = resp.transactionId.toString(); save(); await sleep(6000)
            rec.stateCode = Number((await read('getPeriod', [ag.onchainId, rec.periodId])).state)
          }
          rec.finished = pilotPeriodFinished(rec.stateCode, rec.releaseTx)
          save(); console.log(key, JSON.stringify(rec))
          await invariants(key, linked())
          await guard(key)
          if (!rec.finished) throw new Error(`${key}: period is in state ${rec.stateCode} on-chain and needs a human decision`)
        }
      }
    } else {
      // Refund: the admin returns each agreement's free balance to its funder
      for (const station of stations) {
        const ag = state.agreements[station]
        if (!ag?.done || state.refunds[station]) continue
        const free = BigInt(await read('freeBalance', [ag.onchainId]))
        if (free === 0n) { state.refunds[station] = { free: '0' }; save(); continue }
        await reserve('refund ' + station, [capTx('refund', CAP.contract)])
        const data = IFACE.encodeFunctionData('refund', [ag.onchainId, free])
        const gas = await simulate('refund', ESCROW.evm, A.admin.evmAddress, data)
        const before = await balanceOf(A.funder.id)
        const tx = await new ContractExecuteTransaction().setTransactionId(TransactionId.generate(AccountId.fromString(A.admin.id))).setContractId(ContractId.fromString(ESCROW.id)).setGas(gas).setFunctionParameters(Buffer.from(data.slice(2), 'hex')).setMaxTransactionFee(Hbar.fromTinybars(CAP.contract.toString())).freezeWith(operator)
        for (const k of adminKeys) await tx.sign(k)
        const resp = await tx.execute(operator); await resp.getReceipt(operator)
        await sleep(6000)
        const delta = (await balanceOf(A.funder.id)) - before
        if (delta !== free) throw new Error(`refund ${station}: funder balance changed by ${delta}, expected ${free}`)
        state.refunds[station] = { free: free.toString(), tx: resp.transactionId.toString() }; save()
        console.log('refund', station, hbar(free))
        await invariants('refund ' + station, linked())
        await guard('refund ' + station)
      }
    }
  } finally {
    await db.close(); operator.close(); provider.destroy()
    console.log('spent so far in this run (balances of the pilot accounts, deposits included):', hbar(await spent()))
  }
}

// The full chain of causes is printed: fetch and the SDK keep the real reason in error.cause
const describe = (error: unknown): string => error instanceof Error
  ? `${error.stack ?? error.message}${error.cause ? `\ncaused by: ${describe(error.cause)}` : ''}`
  : String(error)
main().then(() => process.exit(0)).catch(error => { console.error('Pilot failed:', describe(error)); process.exit(1) })
