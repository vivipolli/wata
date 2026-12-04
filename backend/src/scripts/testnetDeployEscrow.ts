/**
 * Deploys the W.A.T.A. escrow v3 in explicit steps, on Hedera TESTNET or on a local Solo network that
 * rehearses exactly the same steps at no cost. Mainnet is never used. Never prints a private key.
 *
 * Every step that sends transactions first prints its plan: each transaction and paid query, its
 * payer, its explicit fee cap, any HBAR it moves and where the expected cost comes from. It sends
 * only if the worst case (every cap plus every value moved) fits the budget approved for the step.
 * With --dry-run it prints the plan and sends nothing.
 *
 * Usage (from backend/):
 *   npx tsx src/scripts/testnetDeployEscrow.ts <step> [param] --network=<testnet|solo>
 *     [--dry-run] [--budget-hbar=<amount>] [--append-bytes=<1..4096>]
 *
 * Networks:
 *   testnet  keys in contracts/.env (ignored by git): HEDERA_TESTNET_OPERATOR_ID, HEDERA_TESTNET_OPERATOR_KEY
 *            (a NEW account; the retired deployer is refused) and the generated WATA_TESTNET_* role
 *            keys. Public results in contracts/deployments/hedera-testnet-escrow-v3.json.
 *   solo     loopback only (SOLO_NODE_ADDRESS, SOLO_MIRROR_URL). SOLO_WORK_DIR holds .env
 *            (SOLO_OPERATOR_ID, SOLO_OPERATOR_KEY, generated WATA_SOLO_* keys) and the state file; it
 *            must be outside the repository or ignored by git.
 *
 * Steps:
 *   check                   no HBAR: operator, balance, retired-deployer and bytecode guards
 *   accounts                creates admin (2-of-3 test keys), financial manager, oracle, producer, funder
 *   upload-oracle-manager   uploads the OracleManager bytecode to a file (resumable)
 *   deploy-oracle-manager   creates OracleManager from the verified file (owner: operator)
 *   upload-escrow [file]    uploads the PESEscrowV3 bytecode (resumable; [file] adopts a file left by
 *                           an interrupted upload if it holds an exact prefix of the bytecode)
 *   deploy-escrow           creates PESEscrowV3 from the verified file with the 2-of-3 adminKey
 *   authorize-oracle        authorizes the oracle account in the OracleManager
 *   create-agreement        HYBRID agreement signed by 2 of the 3 admin keys
 *   deposit                 funder deposits into the agreement
 *   read                    no HBAR: reads the agreement through the Mirror Node
 *
 * Escrow v3.2 (audit fixes of 2026-11-20) with the CoorRe mandate gate. State in hedera-testnet-escrow-v3-2.json;
 * the v3 and v3.1 records stay as history. Order: import-from-v3, upload-oracle-manager, deploy-oracle-manager,
 * authorize-oracle, propose-oracle-owner, accept-oracle-owner, upload-escrow, deploy-escrow, upload-gate,
 * deploy-gate, set-financial-manager, register-mandate, then decommission-v3.
 *   plan                    no keys, no transaction: the whole v3.2 redeploy and the closing of the previous escrow,
 *                           with every cap from the official fee schedule at the live rate (reads the Mirror Node)
 *   propose-oracle-owner    OracleManager.proposeOwner(admin account), signed by the operator (the current owner)
 *   accept-oracle-owner     OracleManager.acceptOwnership(), signed by 2 of the 3 admin keys
 *   decommission-v3         closes the previous escrow from what the ledger says: pause, deactivate each agreement,
 *                           refund each agreement's free balance to its funder, withdraw any excess; resumes from the ledger
 *   cycle                   Solo only: deposit, scores, approval through the gate, release, reopen, refund
 *   seed-previous-escrow    Solo only: a local copy of the previous escrow, to rehearse its closing
 * Older notes on v3.1:
 *   plan                    no network, no keys: the whole redeploy priced from measured testnet fees
 *   import-from-v3          no HBAR: reuses the v3 accounts, OracleManager and oracle authorization
 *   upload-gate             uploads the CoorReMandateGate bytecode (resumable)
 *   deploy-gate             creates the gate bound to the new escrow (max validity 90 days, as deployed)
 *   set-financial-manager   escrow.setFinancialManager(gate), signed by 2 of the 3 admin keys
 *   register-mandate <delegate...>
 *                           gate.registerMandate for the given human delegates, 2 of 3 admin keys
 */
import { isIgnoredByGit } from './lib/gitIgnore'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import dotenv from 'dotenv'
import { fetchWithTimeout } from '../utils/fetchTimeout'
import { AbiCoder, Interface } from 'ethers'
import {
  AccountCreateTransaction, AccountId, AccountInfoQuery, Client, ContractCreateTransaction, ContractExecuteTransaction,
  ContractFunctionParameters, ContractId, FileAppendTransaction, FileContentsQuery, FileCreateTransaction,
  FileDeleteTransaction, FileId, Hbar, KeyList, PrivateKey, TransactionId, TransactionResponse, TransferTransaction
} from '@hashgraph/sdk'
import {
  assertNotRetiredDeployer, assertUploadedPrefix, assertWithinBudget, ExchangeRate, feeCapTinybar, FeeShape, FILE_CREATE_BYTES,
  appendPrivateFile, deploymentPaths, mandateDocumentRef, mandateDocumentsDir, networkConfig, nextUploadChunk, parseAccountKey, parseDeployArgs, parsePrivateKey, pinnedBytecode, PINNED_BYTECODE_SHA256,
  PlannedTx, scheduleFeeTinycents, tinycentsToTinybar, worstCaseTinybar, redeployPlan, RECORD_QUERY_CAP_TINYBAR
} from './lib/testnetDeploy'
import { jcs, sha256Hex } from '../lib/coorreDecision'
import { buildMandateDocument, registerMandateArgs, storeMandateDocument } from '../lib/coorreMandate'
import { ESCROW_ABI, PERIOD_STATES } from '../services/escrow'

const ARGS = parseDeployArgs(process.argv.slice(2))
const NET = networkConfig(ARGS.network, process.env)
const ROOT = path.resolve(process.cwd(), '..')
const DEPLOYED_COMMIT = '1462dfeb3d492893331dc5c0b0eae15d91ec807c'

// Values decided by the W.A.T.A. for this test deployment (2026-10-26)
const APPROVAL_WINDOW_SECONDS = 900
const PERIOD_AMOUNT_TINYBAR = 200_000_000
// Periods the test agreement may open, and the delay of a financial manager change (fixed in the escrow constructor)
const PERIOD_COUNT = 12
const MANAGER_CHANGE_DELAY_DEFAULT_SECONDS = 24 * 60 * 60
const managerDelay = () => ARGS.managerDelaySec ?? MANAGER_CHANGE_DELAY_DEFAULT_SECONDS
// Same max validity as the gate deployed on 2026-10-26 (read from its maxValidity(): 7776000 s)
const GATE_MAX_VALIDITY_SECONDS = 90 * 24 * 60 * 60
// A new mandate starts now and lasts the maximum the gate allows
const MANDATE_VALIDITY_SECONDS = GATE_MAX_VALIDITY_SECONDS
const SCORE_THRESHOLD = 70
const GOVERNANCE_HYBRID = 1
const DEPOSIT_TINYBAR = 3 * PERIOD_AMOUNT_TINYBAR
// Initial balances of the test role accounts, in HBAR (fees for their own transactions)
const ROLE_FUNDING = { admin: 10, financialManager: 5, oracle: 10, producer: 1, funder: 10 }

// Transaction fee caps come from the official fee schedule at the network exchange rate (see
// feeCapTinybar): a cap below the schedule fee is refused with INSUFFICIENT_TX_FEE. Query caps are fixed.
const TINYBAR = 100_000_000n
const CAP = {
  contentsQuery: TINYBAR / 2n,
  // Every transaction is followed by a paid record query (fee and status from the ledger)
  recordQuery: TINYBAR / 10n
}

// Testnet charged the full schedule fee in every transaction measured on 2026-10-26 (account creates,
// file create, append and delete, contract create and calls; Mirror Node). Contract transactions pay for
// the gas used, so they cost less than the schedule fee computed at the gas limit.
const TESTNET_NOTE: Partial<Record<FeeShape['kind'], string>> = {
  cryptoCreate: 'testnet charged the schedule fee',
  fileCreate: 'testnet charged the schedule fee',
  fileAppend: 'testnet charged the schedule fee',
  contractCreate: 'testnet charged the schedule fee for the gas used',
  fileDelete: 'testnet charged the schedule fee',
  contractCall: 'testnet charged the schedule fee for the gas used'
}

class DryRunStop extends Error {}

const isIgnoredByRepo = (dir: string) => isIgnoredByGit(ROOT, dir)
// Rehearsal keys and state never reach git
const PATHS = deploymentPaths(NET, ROOT, process.env, isIgnoredByRepo)
const mandateDocumentsDirFor = () => mandateDocumentsDir(NET, ROOT, process.env, isIgnoredByRepo)
dotenv.config({ path: PATHS.env })

type State = Record<string, any>
const readState = (): State => (fs.existsSync(PATHS.state) ? JSON.parse(fs.readFileSync(PATHS.state, 'utf8')) : {})
function writeState(state: State): void {
  fs.mkdirSync(path.dirname(PATHS.state), { recursive: true })
  fs.writeFileSync(PATHS.state, JSON.stringify(state, null, 2) + '\n')
}

const roleVar = (name: string) => `WATA_${NET.keyPrefix}_${name}`

// Appends generated keys to the network's .env; refuses to overwrite a key that is already there
function storeKeys(keys: Record<string, PrivateKey>): void {
  const existing = fs.existsSync(PATHS.env) ? fs.readFileSync(PATHS.env, 'utf8') : ''
  for (const name of Object.keys(keys)) {
    if (new RegExp(`^${roleVar(name)}=`, 'm').test(existing)) throw new Error(`${roleVar(name)} already exists in ${PATHS.env}`)
  }
  const lines = Object.entries(keys).map(([name, key]) => `${roleVar(name)}=${key.toStringDer()}`)
  appendPrivateFile(PATHS.env, `\n# Test role keys generated by testnetDeployEscrow.ts (${new Date().toISOString()})\n${lines.join('\n')}\n`)
}

function envKey(name: string): PrivateKey {
  const raw = process.env[roleVar(name)]
  if (!raw) throw new Error(`${roleVar(name)} is missing in ${PATHS.env}`)
  return parsePrivateKey(raw)
}

// Nodes answer BUSY under load: retry longer than the SDK default before giving up
function networkClient(id: AccountId, key: PrivateKey): Client {
  const client = NET.node ? Client.forNetwork({ [NET.node.address]: AccountId.fromString(NET.node.account) }) : Client.forTestnet()
  client.setOperator(id, key).setMaxAttempts(40).setMaxBackoff(16_000)
  client.setDefaultMaxQueryPayment(Hbar.fromTinybars(CAP.recordQuery.toString()))
  return client
}

// The operator key type comes from the account on the ledger; the retired deployer is refused
async function operator(): Promise<{ id: AccountId; key: PrivateKey; client: Client; evmAddress: string }> {
  const prefix = NET.name === 'testnet' ? 'HEDERA_TESTNET_OPERATOR' : 'SOLO_OPERATOR'
  const id = AccountId.fromString(process.env[`${prefix}_ID`] ?? '')
  const raw = process.env[`${prefix}_KEY`]
  if (!raw) throw new Error(`${prefix}_KEY is missing in ${PATHS.env}`)
  const account = await mirror(`/api/v1/accounts/${id.toString()}`)
  const key = parseAccountKey(raw, String(account.key?.key ?? ''))
  // Only ECDSA (secp256k1) keys have an EVM alias; ED25519 keys are checked by their account address alone.
  const alias = key.type === 'secp256k1' ? '0x' + key.publicKey.toEvmAddress() : null
  assertNotRetiredDeployer([alias, account.evm_address])
  const client = networkClient(id, key)
  // The node must answer before anything with side effects happens (keys stored, files created).
  // Asking a query's cost is free: no payment is attached to a cost request.
  // guard-allow: paid-query getCost asks the node for the price only and attaches no payment
  await new AccountInfoQuery().setAccountId(id).getCost(client)
  return { id, key, client, evmAddress: account.evm_address }
}

// PESEscrowV3Previous is the compiled escrow deployed on 2026-10-26 (commit 1462dfeb): only the local rehearsal of
// its closing deploys it, from an artifact the caller compiled outside the repository and pinned by sha256.
const artifactJson = (name: string) => {
  if (name === 'PESEscrowV3Previous') {
    const file = process.env.PREVIOUS_ESCROW_ARTIFACT
    if (!file || !path.isAbsolute(file)) throw new Error('PREVIOUS_ESCROW_ARTIFACT must be the absolute path of the compiled previous escrow artifact')
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  }
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts', 'artifacts', 'contracts', `${name}.sol`, `${name}.json`), 'utf8'))
}
const artifact = (name: string) => artifactJson(name).bytecode as string
// Calldata for preflights comes from the compiled ABI, the same one the bytecode was built with
const compiledAbi = (name: string) => new Interface(artifactJson(name).abi)

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function mirror(pathname: string, init?: RequestInit): Promise<any> {
  const response = await fetchWithTimeout(`${NET.mirror}${pathname}`, init)
  if (!response.ok) throw new Error(`Mirror Node ${response.status} for ${pathname}`)
  return response.json()
}

// Balances come from the Mirror Node: AccountBalanceQuery is deprecated on the network (v0.77+). The
// Mirror Node lags consensus by a few seconds, so reads after a step wait first.
async function balances(ids: string[], settleMs = 0): Promise<bigint> {
  if (settleMs > 0) await sleep(settleMs)
  let total = 0n
  for (const id of ids) total += BigInt((await mirror(`/api/v1/accounts/${id}`)).balance.balance)
  return total
}

async function settle(response: TransactionResponse, client: Client, label: string) {
  const receipt = await response.getReceipt(client)
  const record = await response.getRecord(client)
  const gasUsed = record.contractFunctionResult?.gasUsed
  const out = {
    transactionId: response.transactionId.toString(), status: receipt.status.toString(), feeTinybar: record.transactionFee.toTinybars().toString(),
    ...(gasUsed !== undefined && gasUsed !== null ? { gasUsed: gasUsed.toString() } : {})
  }
  console.log(`${label}: ${out.status} ${out.transactionId} fee ${out.feeTinybar} tinybar`)
  return { receipt, out }
}

// Preflight for every contract call and create: simulated for free on the Mirror Node, so a revert,
// a wrong sender or malformed input stops the step before any fee is paid. The gas limit is the
// estimate plus 20% headroom; per docs.hedera.com (gas and fees) only the gas used is charged.
// A revert stops at once. Other refusals are retried a few times: on Solo the simulation answered
// INVALID_TRANSACTION_BODY right after an upload and succeeded for the same call minutes later.
async function preflightGas(label: string, call: { data: string; to?: string; from?: string; value?: number }): Promise<number> {
  let response: Response
  let body: any
  for (let attempt = 1; ; attempt++) {
    response = await fetchWithTimeout(`${NET.mirror}/api/v1/contracts/call`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...call, estimate: true, block: 'latest' })
    })
    body = await response.json().catch(() => ({}))
    const reverted = JSON.stringify(body).includes('CONTRACT_REVERT_EXECUTED')
    if (response.ok || reverted || attempt === 6) break
    console.log(`${label} preflight answered ${response.status}, retrying (${attempt} of 5)`)
    await sleep(15_000)
  }
  if (!response.ok) throw new Error(`${label} preflight failed, nothing was sent: ${JSON.stringify(body).slice(0, 300)}`)
  const estimated = parseInt(body.result, 16)
  if (!Number.isFinite(estimated) || estimated <= 0) throw new Error(`${label} preflight returned no gas estimate, nothing was sent`)
  const gas = Math.ceil(estimated * 1.2)
  console.log(`${label} preflight ok: gas limit ${gas} (estimate ${estimated} + 20%)`)
  return gas
}

// File contents are read from the ledger, so a resumed upload never trusts local state. The query
// cost is asked for first (free) and printed.
async function fileContents(client: Client, fileId: string): Promise<Uint8Array> {
  const query = new FileContentsQuery().setFileId(FileId.fromString(fileId)).setMaxQueryPayment(Hbar.fromTinybars(CAP.contentsQuery.toString()))
  console.log(`FileContentsQuery ${fileId}: cost ${(await query.getCost(client)).toTinybars().toString()} tinybar`)
  return query.execute(client)
}

async function exchangeRates(): Promise<ExchangeRate[]> {
  const rates = await mirror('/api/v1/network/exchangerate')
  return [rates.current_rate, rates.next_rate]
}

// One planned transaction: its cap from the schedule (plus the record query that follows it) and the
// expected cost, so the plan shows where every number comes from
function planned(label: string, payer: string, shape: FeeShape, rates: ExchangeRate[], valueTinybar?: bigint): PlannedTx & { cap: bigint } {
  const cap = feeCapTinybar(shape, rates)
  const fee = tinycentsToTinybar(scheduleFeeTinycents(shape), rates[0])
  const note = NET.name === 'testnet' ? TESTNET_NOTE[shape.kind] : 'Solo charges the schedule fee'
  return { label, payer, cap, maxFeeTinybar: cap + CAP.recordQuery, valueTinybar, expected: `schedule fee ${hbar(fee)} (${note})` }
}

const hbar = (tinybar: bigint) => `${tinybar / TINYBAR}.${(tinybar % TINYBAR).toString().padStart(8, '0')} HBAR`
const link = (kind: 'contract' | 'account' | 'transaction', id: string) => (NET.hashscan ? `${NET.hashscan}/${kind}/${id}` : null)

// Prints the plan and stops unless its worst case fits the approved budget; --dry-run always stops here
function gate(step: string, plan: PlannedTx[]): void {
  console.log(`plan for ${step} on ${NET.name}${ARGS.dryRun ? ' (dry run: nothing is sent)' : ''}:`)
  for (const tx of plan) {
    console.log(`  - ${tx.label} | payer ${tx.payer} | cap ${hbar(tx.maxFeeTinybar)}${tx.valueTinybar ? ` | moves ${hbar(tx.valueTinybar)}` : ''} | expected: ${tx.expected}`)
  }
  const worst = worstCaseTinybar(plan)
  console.log(`  worst case ${hbar(worst)}; budget ${ARGS.budgetTinybar === null ? 'not given' : hbar(ARGS.budgetTinybar)}`)
  if (ARGS.dryRun) throw new DryRunStop()
  assertWithinBudget(plan, ARGS.budgetTinybar)
}

const contentsQuery = (label: string): PlannedTx =>
  ({ label, payer: 'operator', maxFeeTinybar: CAP.contentsQuery, expected: 'exact cost asked for free before paying' })

type Contract = 'OracleManager' | 'PESEscrowV3' | 'CoorReMandateGate' | 'PESEscrowV3Previous'
const UPLOAD_KEY: Record<Contract, string> = { OracleManager: 'oracleManagerUpload', PESEscrowV3: 'escrowUpload', CoorReMandateGate: 'gateUpload', PESEscrowV3Previous: 'previousEscrowUpload' }

// Same as adminCall, with call data already ABI-encoded (used for tuple arguments)
async function adminCallRaw(step: string, stateKey: string, target: { id: string; evmAddress: string }, contract: Contract, fn: string, data: string): Promise<void> {
  const state = readState()
  if (state[stateKey]) throw new Error(`${step} already done; see the state file`)
  const op = await operator()
  const gas = await preflightGas(fn, { to: target.evmAddress, from: state.accounts.admin.evmAddress, data })
  const call = planned(`ContractExecute ${fn} (paid by the 2-of-3 admin account)`, 'admin', { kind: 'contractCall', gas, signatures: 3, contentBytes: (data.length - 2) / 2 }, await exchangeRates())
  gate(step, [call])
  const payers = [op.id.toString(), state.accounts.admin.id]
  const before = await balances(payers)
  const tx = await new ContractExecuteTransaction().setTransactionId(TransactionId.generate(AccountId.fromString(state.accounts.admin.id)))
    .setContractId(ContractId.fromString(target.id)).setGas(gas).setMaxTransactionFee(Hbar.fromTinybars(call.cap.toString()))
    .setFunctionParameters(Buffer.from(data.slice(2), 'hex')).freezeWith(op.client)
  await tx.sign(envKey('ADMIN_KEY_1'))
  await tx.sign(envKey('ADMIN_KEY_2'))
  const { out } = await settle(await tx.execute(op.client), op.client, fn)
  writeState({ ...readState(), [stateKey]: { signedBy: '2 of 3 admin keys', tx: out } })
  console.log(`spent ${hbar(before - (await balances(payers, 8000)))}`)
  op.client.close()
}

// Calls the admin account makes (2 of the 3 admin keys sign; the operator submits): free preflight
// as the admin, plan with its cap, budget check before anything is sent.
async function adminCall(step: string, stateKey: string, target: { id: string; evmAddress: string }, contract: Contract, fn: string, args: unknown[], params: ContractFunctionParameters): Promise<void> {
  const state = readState()
  if (state[stateKey]) throw new Error(`${step} already done; see the state file`)
  const op = await operator()
  const gas = await preflightGas(fn, { to: target.evmAddress, from: state.accounts.admin.evmAddress, data: compiledAbi(contract).encodeFunctionData(fn, args) })
  const call = planned(`ContractExecute ${fn} (paid by the 2-of-3 admin account)`, 'admin', { kind: 'contractCall', gas, signatures: 3 }, await exchangeRates())
  gate(step, [call])
  const payers = [op.id.toString(), state.accounts.admin.id]
  const before = await balances(payers)
  const tx = await new ContractExecuteTransaction().setTransactionId(TransactionId.generate(AccountId.fromString(state.accounts.admin.id)))
    .setContractId(ContractId.fromString(target.id)).setGas(gas).setMaxTransactionFee(Hbar.fromTinybars(call.cap.toString()))
    .setFunction(fn, params).freezeWith(op.client)
  await tx.sign(envKey('ADMIN_KEY_1'))
  await tx.sign(envKey('ADMIN_KEY_2'))
  const { out } = await settle(await tx.execute(op.client), op.client, fn)
  writeState({ ...readState(), [stateKey]: { args: JSON.parse(JSON.stringify(args, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))), signedBy: '2 of 3 admin keys', tx: out } })
  console.log(`spent ${hbar(before - (await balances(payers, 8000)))}`)
  op.client.close()
}

async function upload(step: string, contract: Contract): Promise<void> {
  const state = readState()
  const key = UPLOAD_KEY[contract]
  // ContractCreate reads the bytecode file as hex text
  const contents = Buffer.from(pinnedBytecode(contract, artifact(contract)), 'utf8')
  const adopt = ARGS.params[0]
  if (adopt && state[key] && state[key].fileId !== adopt) throw new Error(`An upload to ${state[key].fileId} is already recorded`)
  let file = state[key] ?? (adopt ? { fileId: adopt, adopted: 'file left by an interrupted upload', txs: [] } : null)
  if (file?.verified) throw new Error(`${contract} bytecode already uploaded and verified in ${file.fileId}`)

  const rates = await exchangeRates()
  const shapeOf = (start: number, end: number): FeeShape =>
    start === 0 ? { kind: 'fileCreate', contentBytes: end, keys: 1 } : { kind: 'fileAppend', contentBytes: end - start }
  const planFrom = (uploaded: number): PlannedTx[] => {
    const plan: PlannedTx[] = []
    for (let next = nextUploadChunk(contents, uploaded, ARGS.appendBytes); next; next = nextUploadChunk(contents, next.end, ARGS.appendBytes)) {
      const label = next.start === 0 ? `FileCreate 0-${next.end}` : `FileAppend ${next.start}-${next.end}`
      plan.push(planned(label, 'operator', shapeOf(next.start, next.end), rates))
    }
    plan.push(contentsQuery('FileContentsQuery (whole file checked)'))
    return plan
  }
  const readFirst: PlannedTx[] = file ? [contentsQuery('FileContentsQuery (resume point)')] : []
  // Without a recorded size, an existing file is assumed to hold the first FileCreate chunk; the
  // plan is recomputed from the ledger before anything else is sent
  const assumed = file ? (file.ledgerBytes ?? FILE_CREATE_BYTES) : 0
  gate(step, [...readFirst, ...planFrom(assumed)])

  const op = await operator()
  const before = await balances([op.id.toString()])
  let uploaded = 0
  if (file) {
    uploaded = assertUploadedPrefix(contents, await fileContents(op.client, file.fileId))
    if (uploaded === 0) throw new Error(`File ${file.fileId} is empty: start a new upload`)
    file = { ...file, totalBytes: contents.length, ledgerBytes: uploaded }
    writeState({ ...readState(), [key]: file })
    if (uploaded !== assumed) {
      console.log(`the ledger holds ${uploaded} bytes, not ${assumed}: plan recomputed`)
      gate(step, [...readFirst, ...planFrom(uploaded)])
    }
  }
  console.log(`bytecode file: ${uploaded} of ${contents.length} bytes on the ledger`)

  for (let next = nextUploadChunk(contents, uploaded, ARGS.appendBytes); next; next = nextUploadChunk(contents, uploaded, ARGS.appendBytes)) {
    const slice = contents.subarray(next.start, next.end)
    const label = file ? `FileAppend ${next.start}-${next.end}` : `FileCreate 0-${next.end}`
    const tx = file
      ? new FileAppendTransaction().setFileId(FileId.fromString(file.fileId)).setContents(slice).setChunkSize(ARGS.appendBytes).setMaxChunks(1)
      : new FileCreateTransaction().setKeys([op.key.publicKey]).setContents(slice)
    tx.setMaxTransactionFee(Hbar.fromTinybars(feeCapTinybar(shapeOf(next.start, next.end), rates).toString()))
    const { receipt, out } = await settle(await tx.execute(op.client), op.client, label)
    file = file ?? { fileId: receipt.fileId!.toString(), txs: [] }
    uploaded = next.end
    file = { ...file, totalBytes: contents.length, ledgerBytes: uploaded, txs: [...file.txs, { label, ...out }] }
    writeState({ ...readState(), [key]: file })
  }

  // Whole file checked against the pinned bytecode before any contract is created from it
  if (assertUploadedPrefix(contents, await fileContents(op.client, file!.fileId)) !== contents.length) {
    throw new Error('The bytecode file is incomplete')
  }
  writeState({ ...readState(), [key]: { ...file, verified: true } })
  console.log(`file ${file!.fileId} holds the pinned ${contract} bytecode`)
  console.log(`spent ${hbar(before - (await balances([op.id.toString()], 8000)))}`)
  op.client.close()
}

async function deploy(step: string, contract: Contract, stateKey: string, options: {
  constructorTypes?: string[]
  constructorValues?: Array<string | number>
  constructorParams?: ContractFunctionParameters
  adminKeys?: PrivateKey[]
}): Promise<void> {
  const state = readState()
  const file = state[UPLOAD_KEY[contract]]
  if (state[stateKey]) throw new Error(`${contract} already deployed`)
  if (!file?.verified) throw new Error(`Run the ${contract} upload first`)

  // Free preflight first: the gas it returns sizes the fee cap shown in the plan
  const op = await operator()
  const bytecode = pinnedBytecode(contract, artifact(contract))
  const args = options.constructorTypes ? AbiCoder.defaultAbiCoder().encode(options.constructorTypes, options.constructorValues!).slice(2) : ''
  const gas = await preflightGas(`${contract} deploy`, { data: '0x' + bytecode + args, from: op.evmAddress })
  const rates = await exchangeRates()
  const signatures = options.adminKeys ? 3 : 1
  const createShape: FeeShape = { kind: 'contractCreate', gas, keys: options.adminKeys ? options.adminKeys.length : 0, signatures, contentBytes: args.length / 2 }
  const createTx = planned(`ContractCreate ${contract}${options.adminKeys ? ' (2 of 3 admin signatures)' : ''}`, 'operator', createShape, rates)
  const deleteTx = planned(`FileDelete ${file.fileId}`, 'operator', { kind: 'fileDelete' }, rates)
  gate(step, [createTx, deleteTx])

  const before = await balances([op.id.toString()])
  let create = new ContractCreateTransaction().setBytecodeFileId(FileId.fromString(file.fileId)).setGas(gas)
    .setMaxTransactionFee(Hbar.fromTinybars(createTx.cap.toString()))
  if (options.constructorParams) create = create.setConstructorParameters(options.constructorParams)
  if (options.adminKeys) create = create.setAdminKey(new KeyList(options.adminKeys.map(k => k.publicKey), 2))
  const frozen = await create.freezeWith(op.client)
  for (const signer of (options.adminKeys ?? []).slice(0, 2)) await frozen.sign(signer)
  const { receipt, out } = await settle(await frozen.execute(op.client), op.client, contract)
  const id = receipt.contractId!
  writeState({
    ...readState(),
    [stateKey]: {
      id: id.toString(), evmAddress: '0x' + id.toEvmAddress(),
      ...(options.adminKeys ? { adminKey: 'threshold 2-of-3 (same keys as the admin account)' } : { owner: op.id.toString() }),
      ...(options.constructorTypes ? { constructor: options.constructorValues } : {}),
      bytecodeFile: file.fileId, deployTx: out, hashscan: link('contract', id.toString())
    }
  })

  // The bytecode file is no longer needed; a failed delete leaves the deployment intact
  try {
    const deleted = new FileDeleteTransaction().setFileId(FileId.fromString(file.fileId)).setMaxTransactionFee(Hbar.fromTinybars(deleteTx.cap.toString()))
    const { out: deleteOut } = await settle(await deleted.execute(op.client), op.client, 'FileDelete')
    writeState({ ...readState(), [UPLOAD_KEY[contract]]: { ...readState()[UPLOAD_KEY[contract]], deleteTx: deleteOut } })
  } catch (error) {
    console.error(`FileDelete failed, file ${file.fileId} remains:`, error instanceof Error ? error.message : error)
  }

  // Free check: the creation bytecode stored for the contract is the pinned one
  let onchain = ''
  for (let attempt = 0; attempt < 6 && !onchain; attempt++) {
    await sleep(5000)
    onchain = String((await mirror(`/api/v1/contracts/${id.toString()}`).catch(() => ({}))).bytecode ?? '').replace(/^0x/, '')
  }
  const matches = crypto.createHash('sha256').update(Buffer.from(onchain.slice(0, bytecode.length), 'hex')).digest('hex') === PINNED_BYTECODE_SHA256[contract]
  console.log(`creation bytecode on the Mirror Node matches the pinned sha256: ${matches}`)
  writeState({ ...readState(), [stateKey]: { ...readState()[stateKey], bytecodeCheck: { pinnedSha256Matches: matches, mirrorBytecodeBytes: onchain.length / 2 } } })
  console.log(`spent ${hbar(before - (await balances([op.id.toString()], 8000)))}`)
  op.client.close()
}

// ---------------------------------------------------------------------------------------------------
// The previous escrow (v3, commit 1462dfeb) and how it is closed. Reads go through the Mirror Node.
// ---------------------------------------------------------------------------------------------------
const previousIface = new Interface([
  'function admin() view returns (address)',
  'function paused() view returns (bool)',
  'function agreementCount() view returns (uint256)',
  'function totalLiabilities() view returns (uint256)',
  'function getAgreement(uint256 agreementId) view returns (tuple(address producer, address funder, uint256 periodAmount, uint8 scoreThreshold, uint8 mode, bool active, uint256 deposited, uint256 released, uint256 refunded, uint256 committed))',
  'function freeBalance(uint256 agreementId) view returns (uint256)',
  'function pause()',
  'function deactivateAgreement(uint256 agreementId)',
  'function refund(uint256 agreementId, uint256 amount)',
  'function withdrawExcess(uint256 amount)',
  'function createAgreement(address producer, uint256 periodAmount, uint8 scoreThreshold, uint8 mode) returns (uint256)',
  'function deposit(uint256 agreementId) payable'
])

interface PreviousTarget { id: string; evmAddress: string; admin: { id: string; evmAddress: string } }
interface PreviousAgreement { producer: string; funder: string; active: boolean; deposited: bigint; released: bigint; refunded: bigint; committed: bigint; free: bigint }
interface PreviousSnapshot { paused: boolean; balance: bigint; liabilities: bigint; agreements: PreviousAgreement[] }
interface PreviousOp { label: string; fn: string; args: unknown[]; gas: number }

// Testnet: the escrow of the 2026-10-26 record. Solo: the local copy made by seed-previous-escrow.
function previousEscrow(state: State): PreviousTarget {
  if (NET.name === 'testnet') {
    const v3 = JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts', 'deployments', 'hedera-testnet-escrow-v3.json'), 'utf8'))
    return { id: v3.escrow.id, evmAddress: v3.escrow.evmAddress, admin: { id: v3.accounts.admin.id, evmAddress: v3.accounts.admin.evmAddress } }
  }
  if (!state.previousEscrow || !state.accounts) throw new Error('Run seed-previous-escrow first: there is no previous escrow in the Solo state')
  return { id: state.previousEscrow.id, evmAddress: state.previousEscrow.evmAddress, admin: { id: state.accounts.admin.id, evmAddress: state.accounts.admin.evmAddress } }
}

async function ethCall(to: string, data: string, from?: string): Promise<string> {
  const result = await mirror('/api/v1/contracts/call', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ to, data, ...(from ? { from } : {}), estimate: false, block: 'latest' })
  })
  return result.result
}

async function readPrevious(prev: PreviousTarget): Promise<PreviousSnapshot> {
  const view = async (fn: string, args: unknown[] = []) => previousIface.decodeFunctionResult(fn, await ethCall(prev.evmAddress, previousIface.encodeFunctionData(fn, args)))
  const count = Number((await view('agreementCount'))[0])
  const agreements: PreviousAgreement[] = []
  for (let id = 0; id < count; id++) {
    const [a] = await view('getAgreement', [id])
    const [free] = await view('freeBalance', [id])
    agreements.push({ producer: String(a.producer).toLowerCase(), funder: String(a.funder).toLowerCase(), active: a.active, deposited: a.deposited, released: a.released, refunded: a.refunded, committed: a.committed, free })
  }
  return {
    paused: (await view('paused'))[0], liabilities: (await view('totalLiabilities'))[0], agreements,
    balance: BigInt((await mirror(`/api/v1/accounts/${prev.id}`)).balance.balance)
  }
}

const describePrevious = (p: PreviousSnapshot) => ({
  paused: p.paused, balanceTinybar: p.balance.toString(), liabilitiesTinybar: p.liabilities.toString(),
  agreements: p.agreements.map(a => ({ active: a.active, deposited: a.deposited.toString(), released: a.released.toString(), refunded: a.refunded.toString(), committed: a.committed.toString(), free: a.free.toString() }))
})

// What is left to do, read from the ledger: pause, deactivate each active agreement, refund each free balance
// (to its funder; funds committed to an approved period stay and are paid by release), withdraw HBAR no one owns.
// Each call is simulated for free as the admin first (a revert stops everything before any fee), gas = estimate + 20%.
async function previousOps(snapshot: PreviousSnapshot): Promise<PreviousOp[]> {
  const prev = previousEscrow(readState())
  const wanted: Array<Omit<PreviousOp, 'gas'>> = []
  if (!snapshot.paused) wanted.push({ label: 'pause', fn: 'pause', args: [] })
  for (const [id, a] of snapshot.agreements.entries()) {
    if (a.active) wanted.push({ label: `deactivateAgreement #${id}`, fn: 'deactivateAgreement', args: [id] })
    if (a.free > 0n) wanted.push({ label: `refund #${id} (${a.free} tinybar to ${a.funder})`, fn: 'refund', args: [id, a.free] })
  }
  // Refunds lower the balance and the liabilities by the same amount, so the excess read now is the one that remains
  const excess = snapshot.balance > snapshot.liabilities ? snapshot.balance - snapshot.liabilities : 0n
  if (excess > 0n) wanted.push({ label: `withdrawExcess (${excess} tinybar to the admin account)`, fn: 'withdrawExcess', args: [excess] })
  const ops: PreviousOp[] = []
  for (const w of wanted) {
    const gas = await preflightGas(w.label, { to: prev.evmAddress, from: prev.admin.evmAddress, data: previousIface.encodeFunctionData(w.fn, w.args) })
    ops.push({ ...w, gas })
  }
  return ops
}

// One transaction signed by 2 of the 3 admin keys and submitted by the operator; the admin account pays its fee
async function sendAdminRaw(op: { client: Client }, adminId: string, targetId: string, data: string, gas: number, cap: bigint, label: string) {
  const tx = await new ContractExecuteTransaction().setTransactionId(TransactionId.generate(AccountId.fromString(adminId)))
    .setContractId(ContractId.fromString(targetId)).setGas(gas).setMaxTransactionFee(Hbar.fromTinybars(cap.toString()))
    .setFunctionParameters(Buffer.from(data.slice(2), 'hex')).freezeWith(op.client)
  await tx.sign(envKey('ADMIN_KEY_1'))
  await tx.sign(envKey('ADMIN_KEY_2'))
  return (await settle(await tx.execute(op.client), op.client, label)).out
}

const ethers_ZeroHash = '0x' + '00'.repeat(32)

// One transaction sent and paid by the given account (Solo rehearsal), capped from the fee schedule after a free simulation
async function sendAs(label: string, who: { id: string; evmAddress: string; key: PrivateKey }, target: { id: string; evmAddress: string }, data: string, options: { value?: bigint } = {}) {
  const gas = await preflightGas(label, { to: target.evmAddress, from: who.evmAddress, data, ...(options.value ? { value: Number(options.value) } : {}) })
  const cap = planned(label, who.id, { kind: 'contractCall', gas }, await exchangeRates(), options.value).cap
  const client = networkClient(AccountId.fromString(who.id), who.key)
  try {
    let tx = new ContractExecuteTransaction().setContractId(ContractId.fromString(target.id)).setGas(gas)
      .setMaxTransactionFee(Hbar.fromTinybars(cap.toString())).setFunctionParameters(Buffer.from(data.slice(2), 'hex'))
    if (options.value) tx = tx.setPayableAmount(Hbar.fromTinybars(options.value.toString()))
    return (await settle(await tx.execute(client), client, label)).out
  } finally {
    client.close()
  }
}

// The free simulation must revert: a protection that is meant to refuse a call is shown refusing it, with nothing sent
async function expectRevertSim(label: string, call: { to: string; from: string; data: string }): Promise<void> {
  const response = await fetchWithTimeout(`${NET.mirror}/api/v1/contracts/call`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...call, estimate: true, block: 'latest' })
  })
  const body = await response.json().catch(() => ({}))
  if (!JSON.stringify(body).includes('CONTRACT_REVERT_EXECUTED')) throw new Error(`${label}: the simulation did not revert (${response.status}), the protection is not working`)
  console.log(`  ${label}: refused, as expected`)
}

const steps: Record<string, () => Promise<void>> = {
  async check() {
    const op = await operator()
    const account = await mirror(`/api/v1/accounts/${op.id.toString()}`)
    for (const name of ['OracleManager', 'PESEscrowV3', 'CoorReMandateGate']) pinnedBytecode(name, artifact(name))
    console.log(JSON.stringify({
      network: NET.name,
      operator: op.id.toString(),
      operatorEvmAddress: account.evm_address,
      keyType: account.key?._type,
      balanceTinybar: String(account.balance?.balance),
      retiredDeployer: 'not used',
      bytecode: 'PESEscrowV3, OracleManager and CoorReMandateGate match the pinned sha256',
      state: Object.keys(readState())
    }, null, 2))
    op.client.close()
  },

  async accounts() {
    const state = readState()
    if (state.accounts) throw new Error('Accounts already created; see the state file')
    const rates = await exchangeRates()
    const adminTx = planned('AccountCreate admin (threshold 2-of-3)', 'operator', { kind: 'cryptoCreate', keys: 3 }, rates, BigInt(ROLE_FUNDING.admin) * TINYBAR)
    const roleTxs = (['financialManager', 'oracle', 'producer', 'funder'] as const).map(role =>
      planned(`AccountCreate ${role} (ECDSA alias)`, 'operator', { kind: 'cryptoCreate', keys: 1 }, rates, BigInt(ROLE_FUNDING[role]) * TINYBAR))
    gate('accounts', [adminTx, ...roleTxs])
    const op = await operator()
    const before = await balances([op.id.toString()])
    const adminKeys = [PrivateKey.generateED25519(), PrivateKey.generateED25519(), PrivateKey.generateED25519()]
    const roleKeys = {
      financialManager: PrivateKey.generateECDSA(), oracle: PrivateKey.generateECDSA(),
      producer: PrivateKey.generateECDSA(), funder: PrivateKey.generateECDSA()
    }
    // Keys are stored before any account exists, so a failure never leaves a funded account without its key
    storeKeys({
      ADMIN_KEY_1: adminKeys[0], ADMIN_KEY_2: adminKeys[1], ADMIN_KEY_3: adminKeys[2],
      FINANCIAL_MANAGER_KEY: roleKeys.financialManager, ORACLE_KEY: roleKeys.oracle,
      PRODUCER_KEY: roleKeys.producer, FUNDER_KEY: roleKeys.funder
    })
    const accounts: State = {}
    const threshold = new KeyList(adminKeys.map(k => k.publicKey), 2)
    const admin = await settle(await new AccountCreateTransaction().setKeyWithoutAlias(threshold).setMaxTransactionFee(Hbar.fromTinybars(adminTx.cap.toString()))
      .setInitialBalance(new Hbar(ROLE_FUNDING.admin)).setAccountMemo('W.A.T.A. escrow admin (2-of-3, test keys)').execute(op.client), op.client, 'admin')
    const adminId = admin.receipt.accountId!
    accounts.admin = { id: adminId.toString(), evmAddress: '0x' + adminId.toEvmAddress(), key: 'threshold 2-of-3 (ED25519 test keys)', createTx: admin.out }
    for (const [role, key] of Object.entries(roleKeys)) {
      // ECDSA with EVM alias: the account is used like an EVM wallet (msg.sender is the alias)
      const created = await settle(await new AccountCreateTransaction().setECDSAKeyWithAlias(key).setMaxTransactionFee(Hbar.fromTinybars(roleTxs[0].cap.toString()))
        .setInitialBalance(new Hbar(ROLE_FUNDING[role as keyof typeof ROLE_FUNDING])).execute(op.client), op.client, role)
      const id = created.receipt.accountId!
      accounts[role] = { id: id.toString(), evmAddress: '0x' + key.publicKey.toEvmAddress(), key: 'ECDSA (alias)', createTx: created.out }
    }
    assertNotRetiredDeployer(Object.values(accounts).map((a: any) => a.evmAddress))
    writeState({ ...readState(), network: NET.name, chainId: NET.chainId, commit: DEPLOYED_COMMIT, accounts })
    console.log(`spent ${hbar(before - (await balances([op.id.toString()], 8000)))} (including initial balances)`)
    op.client.close()
  },

  async 'upload-oracle-manager'() {
    if (!readState().accounts) throw new Error('Run accounts first')
    if (readState().oracleManager) throw new Error('OracleManager already deployed')
    await upload('upload-oracle-manager', 'OracleManager')
  },

  async 'deploy-oracle-manager'() {
    await deploy('deploy-oracle-manager', 'OracleManager', 'oracleManager', {})
  },

  async 'upload-escrow'() {
    const state = readState()
    if (!state.oracleOwnerAccepted) throw new Error('Run accept-oracle-owner first')
    if (state.escrow) throw new Error('PESEscrowV3 already deployed')
    await upload('upload-escrow', 'PESEscrowV3')
  },

  async 'deploy-escrow'() {
    const state = readState()
    if (!state.oracleManager) throw new Error('Run deploy-oracle-manager first')
    if (!state.oracleOwnerAccepted) throw new Error('Run accept-oracle-owner first: the escrow must point to an OracleManager the admin account owns')
    const values = [state.oracleManager.evmAddress, state.accounts.admin.evmAddress, state.accounts.financialManager.evmAddress, APPROVAL_WINDOW_SECONDS, managerDelay()]
    await deploy('deploy-escrow', 'PESEscrowV3', 'escrow', {
      constructorTypes: ['address', 'address', 'address', 'uint256', 'uint256'],
      constructorValues: values,
      constructorParams: new ContractFunctionParameters()
        .addAddress(state.oracleManager.evmAddress)
        .addAddress(state.accounts.admin.evmAddress)
        .addAddress(state.accounts.financialManager.evmAddress)
        .addUint256(APPROVAL_WINDOW_SECONDS)
        .addUint256(managerDelay()),
      adminKeys: [envKey('ADMIN_KEY_1'), envKey('ADMIN_KEY_2'), envKey('ADMIN_KEY_3')]
    })
  },

  async 'authorize-oracle'() {
    const state = readState()
    if (!state.oracleManager) throw new Error('Run deploy-oracle-manager first')
    if (state.oracleOwnerProposed) throw new Error('The OracleManager owner was already proposed: the operator no longer owns it')
    if (state.oracleAuthorization) throw new Error('Oracle already authorized')
    const op = await operator()
    const gas = await preflightGas('authorizeOracle', {
      to: state.oracleManager.evmAddress, from: op.evmAddress,
      data: compiledAbi('OracleManager').encodeFunctionData('authorizeOracle', [state.accounts.oracle.evmAddress])
    })
    const call = planned('ContractExecute authorizeOracle', 'operator', { kind: 'contractCall', gas }, await exchangeRates())
    gate('authorize-oracle', [call])
    const before = await balances([op.id.toString()])
    const response = await new ContractExecuteTransaction().setContractId(ContractId.fromString(state.oracleManager.id)).setGas(gas)
      .setMaxTransactionFee(Hbar.fromTinybars(call.cap.toString()))
      .setFunction('authorizeOracle', new ContractFunctionParameters().addAddress(state.accounts.oracle.evmAddress)).execute(op.client)
    const { out } = await settle(response, op.client, 'authorizeOracle')
    writeState({ ...readState(), oracleAuthorization: { oracle: state.accounts.oracle.evmAddress, tx: out } })
    console.log(`spent ${hbar(before - (await balances([op.id.toString()], 8000)))}`)
    op.client.close()
  },

  async 'create-agreement'() {
    const state = readState()
    if (!state.oracleAuthorization) throw new Error('Run authorize-oracle first')
    if (state.agreement) throw new Error('Agreement already created')
    const op = await operator()
    const gas = await preflightGas('createAgreement', {
      to: state.escrow.evmAddress, from: state.accounts.admin.evmAddress,
      data: compiledAbi('PESEscrowV3').encodeFunctionData('createAgreement', [state.accounts.producer.evmAddress, state.accounts.funder.evmAddress, PERIOD_AMOUNT_TINYBAR, SCORE_THRESHOLD, GOVERNANCE_HYBRID, PERIOD_COUNT])
    })
    // Signed by 2 admin keys and by the operator that submits it
    const call = planned('ContractExecute createAgreement (paid by the 2-of-3 admin account)', 'admin', { kind: 'contractCall', gas, signatures: 3 }, await exchangeRates())
    gate('create-agreement', [call])
    const payers = [op.id.toString(), state.accounts.admin.id]
    const before = await balances(payers)
    const adminId = AccountId.fromString(state.accounts.admin.id)
    const tx = await new ContractExecuteTransaction().setTransactionId(TransactionId.generate(adminId))
      .setContractId(ContractId.fromString(state.escrow.id)).setGas(gas)
      .setMaxTransactionFee(Hbar.fromTinybars(call.cap.toString()))
      .setFunction('createAgreement', new ContractFunctionParameters()
        .addAddress(state.accounts.producer.evmAddress).addAddress(state.accounts.funder.evmAddress).addUint256(PERIOD_AMOUNT_TINYBAR).addUint8(SCORE_THRESHOLD).addUint8(GOVERNANCE_HYBRID).addUint32(PERIOD_COUNT))
      .freezeWith(op.client)
    await tx.sign(envKey('ADMIN_KEY_1'))
    await tx.sign(envKey('ADMIN_KEY_2'))
    const { out } = await settle(await tx.execute(op.client), op.client, 'createAgreement')
    // The contract counter starts at 0 and this is its first agreement
    writeState({ ...readState(), agreement: { agreementId: 0, mode: 'HYBRID', periodAmountTinybar: String(PERIOD_AMOUNT_TINYBAR), scoreThreshold: SCORE_THRESHOLD, periodCount: PERIOD_COUNT, producer: state.accounts.producer.evmAddress, funder: state.accounts.funder.evmAddress, signedBy: '2 of 3 admin keys', tx: out } })
    console.log(`spent ${hbar(before - (await balances(payers, 8000)))}`)
    op.client.close()
  },

  async deposit() {
    const state = readState()
    if (!state.agreement) throw new Error('Run create-agreement first')
    if (state.deposit) throw new Error('Deposit already made')
    // Mirror Node simulation value is in tinybar (not verified for this endpoint): a wrong unit makes the
    // preflight fail, which stops the step without spending
    const gas = await preflightGas('deposit', {
      to: state.escrow.evmAddress, from: state.accounts.funder.evmAddress, value: DEPOSIT_TINYBAR,
      data: compiledAbi('PESEscrowV3').encodeFunctionData('deposit', [state.agreement.agreementId])
    })
    const call = planned('ContractExecute deposit (paid by the funder)', 'funder', { kind: 'contractCall', gas }, await exchangeRates(), BigInt(DEPOSIT_TINYBAR))
    gate('deposit', [call])
    const funderId = AccountId.fromString(state.accounts.funder.id)
    const funder = networkClient(funderId, envKey('FUNDER_KEY'))
    const before = await balances([state.accounts.funder.id])
    const response = await new ContractExecuteTransaction().setContractId(ContractId.fromString(state.escrow.id)).setGas(gas)
      .setMaxTransactionFee(Hbar.fromTinybars(call.cap.toString()))
      .setPayableAmount(Hbar.fromTinybars(DEPOSIT_TINYBAR))
      .setFunction('deposit', new ContractFunctionParameters().addUint256(state.agreement.agreementId)).execute(funder)
    const { out } = await settle(response, funder, 'deposit')
    writeState({ ...readState(), deposit: { funder: state.accounts.funder.evmAddress, sentTinybar: String(DEPOSIT_TINYBAR), periodsCovered: 3, tx: out } })
    console.log(`funder spent ${hbar(before - (await balances([state.accounts.funder.id], 8000)))} (including the deposit)`)
    funder.close()
  },

  // No HBAR: the v3 test accounts (admin 2-of-3, financial manager, oracle, producer, funder) are reused. The v3
  // OracleManager is not: its owner cannot be transferred, so v3.2 deploys its own.
  async 'import-from-v3'() {
    if (NET.name !== 'testnet') throw new Error('import-from-v3 only applies to testnet')
    const state = readState()
    if (state.accounts) throw new Error('Accounts already present in the v3.2 state')
    const v3 = JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts', 'deployments', 'hedera-testnet-escrow-v3.json'), 'utf8'))
    if (!v3.accounts) throw new Error('The v3 record has no accounts')
    assertNotRetiredDeployer(Object.values(v3.accounts).map((a: any) => a.evmAddress))
    writeState({ network: NET.name, chainId: NET.chainId, accounts: v3.accounts, reusedFrom: 'hedera-testnet-escrow-v3.json' })
    console.log('v3 test accounts imported; no transaction sent')
  },

  async 'upload-gate'() {
    const state = readState()
    if (!state.escrow) throw new Error('Run deploy-escrow first: the gate is bound to the escrow for life')
    if (state.gate) throw new Error('CoorReMandateGate already deployed')
    await upload('upload-gate', 'CoorReMandateGate')
  },

  async 'deploy-gate'() {
    const state = readState()
    if (!state.escrow) throw new Error('Run deploy-escrow first')
    await deploy('deploy-gate', 'CoorReMandateGate', 'gate', {
      constructorTypes: ['address', 'uint64'],
      constructorValues: [state.escrow.evmAddress, GATE_MAX_VALIDITY_SECONDS],
      constructorParams: new ContractFunctionParameters().addAddress(state.escrow.evmAddress).addUint64(GATE_MAX_VALIDITY_SECONDS)
    })
  },

  async 'set-financial-manager'() {
    const state = readState()
    if (!state.gate) throw new Error('Run deploy-gate first')
    await adminCall('set-financial-manager', 'financialManagerSet', state.escrow, 'PESEscrowV3', 'setFinancialManager', [state.gate.evmAddress],
      new ContractFunctionParameters().addAddress(state.gate.evmAddress))
  },

  async 'register-mandate'() {
    const state = readState()
    if (!state.financialManagerSet) throw new Error('Run set-financial-manager first')
    const delegates = ARGS.params.map(d => d.toLowerCase())
    if (delegates.length === 0 || delegates.some(d => !/^0x[0-9a-f]{40}$/.test(d)) || new Set(delegates).size !== delegates.length) {
      throw new Error('Pass one or more distinct delegate EVM addresses: register-mandate 0x... [0x...]')
    }
    assertNotRetiredDeployer(delegates)
    // Each delegate's Hedera account comes from the Mirror Node (free), never typed by hand
    const accounts = []
    for (const address of delegates) accounts.push({ account: String((await mirror(`/api/v1/accounts/${address}`)).account), address })
    const validFrom = Math.floor(Date.now() / 1000)
    const { document, mandateId } = buildMandateDocument({
      chainId: NET.chainId, escrow: state.escrow.evmAddress, gate: state.gate.evmAddress, issuer: state.accounts.admin.evmAddress,
      delegates: accounts, validFrom, validUntil: validFrom + MANDATE_VALIDITY_SECONDS
    })
    // The document is written and read back BEFORE registration: the id sent on-chain must be the hash
    // of the file that is kept, and the terms come from that same file
    const documentPath = path.join(mandateDocumentsDirFor(), `mandate-${mandateId.slice(2)}.json`)
    fs.mkdirSync(path.dirname(documentPath), { recursive: true })
    const args = registerMandateArgs(storeMandateDocument(documentPath, document, mandateId))
    if (args.mandateId !== mandateId) throw new Error('The mandate document read back yields a different id; nothing was registered')
    // The SDK has no tuple builder: the call is sent as raw ABI-encoded parameters
    const data = compiledAbi('CoorReMandateGate').encodeFunctionData('registerMandate', [args.mandateId, args.terms, args.delegates, args.kinds, args.agreements])
    writeState({ ...readState(), mandateDraft: { mandateId, ...mandateDocumentRef(documentPath) } })
    await adminCallRaw('register-mandate', 'mandate', state.gate, 'CoorReMandateGate', 'registerMandate', data)
    writeState({ ...readState(), mandate: { ...readState().mandate, mandateId, ...mandateDocumentRef(documentPath), document } })
  },

  // No keys, no transaction: prices the whole v3.2 redeploy and the closing of the previous escrow. It reads the
  // Mirror Node only (exchange rate, balances, the previous escrow) and the gas used in the Solo rehearsal.
  async plan() {
    const recordPath = ARGS.params.find(p => p.endsWith('.json')) ?? path.join(ROOT, 'contracts', 'deployments', 'solo-rehearsal-escrow-v3-2-2026-11-20.json')
    const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'))
    if (!record.gasUsed) throw new Error(`${recordPath} has no gasUsed: run the Solo rehearsal first`)
    const gasUsed: Record<string, number> = Object.fromEntries(Object.entries(record.gasUsed).map(([k, v]) => [k, Number(v)]))
    const rates = await exchangeRates()
    const prev = previousEscrow(readState())
    const before = await readPrevious(prev)
    const excess = before.balance > before.liabilities ? before.balance - before.liabilities : 0n
    const hexBytes = (name: string) => pinnedBytecode(name, artifact(name)).length
    const ops = await previousOps(before)
    const plan = redeployPlan({
      escrowHexBytes: hexBytes('PESEscrowV3'), gateHexBytes: hexBytes('CoorReMandateGate'), oracleManagerHexBytes: hexBytes('OracleManager'),
      appendBytes: ARGS.appendBytes, reuseOracleManager: false, transferOracleOwnership: true,
      decommission: { agreements: before.agreements.filter(a => a.active || a.free > 0n).length, withdrawExcess: excess > 0n },
      rates, gasUsed
    })
    console.log(`v3.2 redeploy and closing of the previous escrow ${prev.id} (no keys, no transaction; reads the Mirror Node)`)
    console.log(`gas used per operation: ${path.relative(ROOT, recordPath)} (Solo ${record.solo ?? 'rehearsal'}); gas limit = used + 20%`)
    console.log(`exchange rate now: ${rates[0].cent_equivalent} cents per ${rates[0].hbar_equivalent} hbar-equivalent; next ${rates[1].cent_equivalent}/${rates[1].hbar_equivalent}`)
    console.log(`manager change delay (constructor): ${managerDelay()} s`)
    for (const l of plan.lines) {
      console.log(`  - [${l.step}] ${l.label} | payer ${l.payer}${l.sizeBytes ? ` | ${l.sizeBytes} bytes` : ''}${l.gasLimit ? ` | gas ${l.gasLimit}` : ''} | cap ${hbar(l.capTinybar!)} | expected ${hbar(l.expectedTinybar)} (${l.measured ? 'measured' : 'NO MEASURED BASIS'}: ${l.basis})`)
    }
    const byPayer = (payer: string) => plan.lines.filter(l => l.payer === payer).reduce((t, l) => t + l.capTinybar! + RECORD_QUERY_CAP_TINYBAR, 0n)
    console.log(`  transactions: ${plan.lines.length}; expected ${hbar(plan.expectedTinybar)}; caps ${hbar(plan.capTotalTinybar!)}; plus the paid record query after each (${hbar(RECORD_QUERY_CAP_TINYBAR)} cap): worst case ${hbar(plan.worstCaseTinybar!)}`)
    console.log(`  worst case by payer: operator ${hbar(byPayer('operator'))}, admin account ${hbar(byPayer('admin'))}`)
    console.log(`  without a measurement of their own: ${plan.unmeasured.length} (${plan.unmeasured.join('; ')})`)
    console.log('  previous escrow, read from the Mirror Node:')
    console.log(`    paused ${before.paused}; contract balance ${hbar(before.balance)}; liabilities ${hbar(before.liabilities)}; excess ${hbar(excess)}`)
    for (const [i, a] of before.agreements.entries()) {
      console.log(`    agreement ${i}: producer ${a.producer} funder ${a.funder} active ${a.active} deposited ${a.deposited} released ${a.released} refunded ${a.refunded} committed ${a.committed} free ${a.free} tinybar`)
    }
    console.log(`    closing steps from the ledger: ${ops.map(o => o.label).join(' | ') || 'none'}`)
    const refunds = ops.filter(o => o.fn === 'refund').reduce((t, o) => t + BigInt(o.args[1] as bigint), 0n)
    console.log(`    HBAR returned to the funders by the refunds: ${hbar(refunds)}`)
    const accounts = [['operator', String((JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts', 'deployments', 'hedera-testnet-escrow-v3.json'), 'utf8')).oracleManager.owner))],
      ['admin account', JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts', 'deployments', 'hedera-testnet-escrow-v3.json'), 'utf8')).accounts.admin.id]]
    for (const [name, id] of accounts) {
      const balance = BigInt((await mirror(`/api/v1/accounts/${id}`)).balance.balance)
      const need = name === 'operator' ? byPayer('operator') : byPayer('admin')
      console.log(`  ${name} ${id}: balance ${hbar(balance)}; worst case ${hbar(need)}; ${balance >= need ? 'covers it' : 'DOES NOT COVER IT'}`)
    }
    console.log('  stop rule: any failure without a proven cause ends the step; a new paid attempt needs a hypothesis tested for free first (Solo, Mirror Node simulation).')
    console.log('  each step still recomputes its caps and refuses to send above --budget-hbar')
  },

  async 'propose-oracle-owner'() {
    const state = readState()
    if (!state.oracleAuthorization) throw new Error('Run authorize-oracle first: only the owner can authorize, and the owner changes after this step')
    if (state.oracleOwnerProposed) throw new Error('Owner already proposed')
    const op = await operator()
    const gas = await preflightGas('proposeOwner', {
      to: state.oracleManager.evmAddress, from: op.evmAddress,
      data: compiledAbi('OracleManager').encodeFunctionData('proposeOwner', [state.accounts.admin.evmAddress])
    })
    const call = planned('ContractExecute proposeOwner (admin account)', 'operator', { kind: 'contractCall', gas }, await exchangeRates())
    gate('propose-oracle-owner', [call])
    const before = await balances([op.id.toString()])
    const response = await new ContractExecuteTransaction().setContractId(ContractId.fromString(state.oracleManager.id)).setGas(gas)
      .setMaxTransactionFee(Hbar.fromTinybars(call.cap.toString()))
      .setFunction('proposeOwner', new ContractFunctionParameters().addAddress(state.accounts.admin.evmAddress)).execute(op.client)
    const { out } = await settle(response, op.client, 'proposeOwner')
    writeState({ ...readState(), oracleOwnerProposed: { proposed: state.accounts.admin.evmAddress, tx: out } })
    console.log(`spent ${hbar(before - (await balances([op.id.toString()], 8000)))}`)
    op.client.close()
  },

  async 'accept-oracle-owner'() {
    const state = readState()
    if (!state.oracleOwnerProposed) throw new Error('Run propose-oracle-owner first')
    await adminCall('accept-oracle-owner', 'oracleOwnerAccepted', state.oracleManager, 'OracleManager', 'acceptOwnership', [], new ContractFunctionParameters())
    // Free check from the ledger: the admin account owns the OracleManager and nothing is pending
    await sleep(6000)
    const iface = compiledAbi('OracleManager')
    const owner = String(iface.decodeFunctionResult('owner', await ethCall(state.oracleManager.evmAddress, iface.encodeFunctionData('owner')))[0]).toLowerCase()
    const pending = String(iface.decodeFunctionResult('pendingOwner', await ethCall(state.oracleManager.evmAddress, iface.encodeFunctionData('pendingOwner')))[0]).toLowerCase()
    console.log(`OracleManager owner on the ledger: ${owner} (admin account ${state.accounts.admin.evmAddress}); pending ${pending}`)
    if (owner !== state.accounts.admin.evmAddress.toLowerCase()) throw new Error('The OracleManager owner is not the admin account after acceptOwnership')
    writeState({ ...readState(), oracleOwnerAccepted: { ...readState().oracleOwnerAccepted, owner } })
  },

  // The closing of the previous escrow is read from the ledger every time, so a stopped run resumes where it was
  async 'decommission-v3'() {
    const prev = previousEscrow(readState())
    const before = await readPrevious(prev)
    const ops = await previousOps(before)
    if (ops.length === 0) { console.log('Nothing to do: the previous escrow is paused, every agreement is inactive and no free balance is left.'); return }
    const rates = await exchangeRates()
    const plan = ops.map(o => planned(`ContractExecute ${o.label} (paid by the 2-of-3 admin account)`, 'admin', { kind: 'contractCall', gas: o.gas, signatures: 3 }, rates))
    console.log(`previous escrow ${prev.id}: contract balance ${hbar(before.balance)}, liabilities ${hbar(before.liabilities)}, ${before.agreements.length} agreement(s)`)
    gate('decommission-v3', plan)
    const op = await operator()
    const payers = [op.id.toString(), prev.admin.id]
    const spentBefore = await balances(payers)
    const done: any[] = []
    for (const [i, o] of ops.entries()) {
      const out = await sendAdminRaw(op, prev.admin.id, prev.id, previousIface.encodeFunctionData(o.fn, o.args), o.gas, plan[i].cap, o.label)
      done.push({ label: o.label, fn: o.fn, args: o.args.map(a => String(a)), tx: out })
      writeState({ ...readState(), decommission: { previousEscrow: prev.id, steps: [...(readState().decommission?.steps ?? []), done[done.length - 1]] } })
    }
    await sleep(8000)
    const after = await readPrevious(prev)
    const stillOpen = after.agreements.filter(a => a.active || a.free > 0n)
    if (!after.paused || stillOpen.length > 0) throw new Error(`The previous escrow is not closed: paused ${after.paused}, ${stillOpen.length} agreement(s) still active or with free balance`)
    writeState({ ...readState(), decommission: { ...readState().decommission, before: describePrevious(before), after: describePrevious(after) } })
    console.log(`closed: paused true; balance ${hbar(before.balance)} -> ${hbar(after.balance)}; liabilities ${hbar(before.liabilities)} -> ${hbar(after.liabilities)}`)
    console.log(`spent ${hbar(spentBefore - (await balances(payers, 8000)))} (fees only)`)
    op.client.close()
  },

  // ---- Solo only: rehearsal of the closing of the previous escrow and of the whole v3.2 cycle ----
  async 'upload-previous-escrow'() {
    if (NET.name !== 'solo') throw new Error('The previous escrow is only copied on a local Solo network')
    if (!readState().oracleManager) throw new Error('Run deploy-oracle-manager first')
    await upload('upload-previous-escrow', 'PESEscrowV3Previous')
  },

  async 'deploy-previous-escrow'() {
    if (NET.name !== 'solo') throw new Error('The previous escrow is only copied on a local Solo network')
    const state = readState()
    const values = [state.oracleManager.evmAddress, state.accounts.admin.evmAddress, state.accounts.financialManager.evmAddress, APPROVAL_WINDOW_SECONDS]
    await deploy('deploy-previous-escrow', 'PESEscrowV3Previous', 'previousEscrow', {
      constructorTypes: ['address', 'address', 'address', 'uint256'],
      constructorValues: values,
      constructorParams: new ContractFunctionParameters().addAddress(values[0] as string).addAddress(values[1] as string).addAddress(values[2] as string).addUint256(APPROVAL_WINDOW_SECONDS),
      adminKeys: [envKey('ADMIN_KEY_1'), envKey('ADMIN_KEY_2'), envKey('ADMIN_KEY_3')]
    })
  },

  // The same position as testnet 0.0.11177797: one HYBRID agreement funded with three periods, nothing released
  async 'seed-previous-escrow'() {
    if (NET.name !== 'solo') throw new Error('The previous escrow is only copied on a local Solo network')
    const state = readState()
    if (!state.previousEscrow) throw new Error('Run deploy-previous-escrow first')
    if (state.previousDeposit) throw new Error('Previous escrow already seeded')
    // Resumes after a failed deposit: the agreement is created once
    if (!state.previousAgreement) {
      const create = previousIface.encodeFunctionData('createAgreement', [state.accounts.producer.evmAddress, PERIOD_AMOUNT_TINYBAR, SCORE_THRESHOLD, GOVERNANCE_HYBRID])
      await adminCallRaw('seed-previous-escrow', 'previousAgreement', state.previousEscrow, 'PESEscrowV3Previous', 'createAgreement', create)
    }
    const funder = { id: state.accounts.funder.id, evmAddress: state.accounts.funder.evmAddress, key: envKey('FUNDER_KEY') }
    const out = await sendAs('deposit (previous escrow)', funder, state.previousEscrow, previousIface.encodeFunctionData('deposit', [0]), { value: BigInt(DEPOSIT_TINYBAR) })
    writeState({ ...readState(), previousDeposit: { sentTinybar: String(DEPOSIT_TINYBAR), tx: out } })
  },

  // One full pass over the v3.2 escrow through the gate: deposit, scores, approval, release, a reopened period, a
  // rejected one, refund, pause, and the delayed change of the financial manager. Every state is read back from the ledger.
  async cycle() {
    if (NET.name !== 'solo') throw new Error('The full cycle is only run on a local Solo network')
    const state = readState()
    if (!state.mandate || !state.deposit) throw new Error('Run register-mandate, create-agreement and deposit first')
    const escrow = compiledAbi('PESEscrowV3')
    const gateAbi = compiledAbi('CoorReMandateGate')
    const mandateId = state.mandate.mandateId
    const evidence = '0x' + crypto.createHash('sha256').update('rehearsal evidence').digest('hex')
    const digest = (label: string) => '0x' + crypto.createHash('sha256').update(label).digest('hex')
    const role = (name: string) => ({ id: state.accounts[name].id, evmAddress: state.accounts[name].evmAddress, key: envKey(`${name === 'financialManager' ? 'FINANCIAL_MANAGER' : name.toUpperCase()}_KEY`) })
    const oracle = role('oracle'), delegate = role('financialManager'), funder = role('funder')
    const view = async (fn: string, args: unknown[] = []) => escrow.decodeFunctionResult(fn, await ethCall(state.escrow.evmAddress, escrow.encodeFunctionData(fn, args)))
    const periodState = async (p: number) => PERIOD_STATES[Number((await view('getPeriod', [0, p]))[0].state)]
    const expect = async (p: number, wanted: string) => {
      await sleep(5000)
      const got = await periodState(p)
      console.log(`  period ${p}: ${got}`)
      if (got !== wanted) throw new Error(`period ${p} is ${got}, expected ${wanted}`)
    }
    const submit = (p: number, label: string, score: number) => sendAs(`submitBatch period ${p} (${label})`, oracle, state.escrow, escrow.encodeFunctionData('submitBatch', [0, p, digest(label), score, 1]))
    const decide = (p: number, label: string, verdict: number) => sendAs(`gate.decide period ${p} verdict ${verdict}`, delegate, state.gate, gateAbi.encodeFunctionData('decide', [mandateId, 0, p, digest(label), verdict, evidence]))
    const mirrorBalance = async (id: string) => BigInt((await mirror(`/api/v1/accounts/${id}`)).balance.balance)
    const op = await operator()
    const adminSend = async (label: string, fn: string, args: unknown[]) => {
      const data = escrow.encodeFunctionData(fn, args)
      const gas = await preflightGas(label, { to: state.escrow.evmAddress, from: state.accounts.admin.evmAddress, data })
      return sendAdminRaw(op, state.accounts.admin.id, state.escrow.id, data, gas, planned(label, 'admin', { kind: 'contractCall', gas, signatures: 3 }, await exchangeRates()).cap, label)
    }
    // Resumable: a section that finished is not repeated (every period id and audit hash can be used once)
    const done = new Set<number>(state.cycleSections ?? [])
    const section = async (n: number, body: () => Promise<void>) => {
      if (done.has(n)) { console.log(`  section ${n} already done`); return }
      await body()
      done.add(n)
      writeState({ ...readState(), cycleSections: [...done] })
    }
    const log: Record<string, any> = state.cycleTxs ?? {}
    if (state.cycleProducerBefore === undefined) writeState({ ...readState(), cycleProducerBefore: (await mirrorBalance(state.accounts.producer.id)).toString() })
    const producerBefore = BigInt(readState().cycleProducerBefore)

    await section(1, async () => {
      console.log('1. HYBRID period approved through the gate and released')
      log.submit1 = await submit(1, 'p1', 90); await expect(1, 'PendingApproval')
      log.decide1 = await decide(1, 'p1', 1); await expect(1, 'Approved')
      log.release1 = await sendAs('release period 1 (paid by the operator)', { id: op.id.toString(), evmAddress: op.evmAddress, key: op.key }, state.escrow, escrow.encodeFunctionData('release', [0, 1]))
      await expect(1, 'Released')
    })

    await section(2, async () => {
      console.log('2. A zero audit hash is refused (simulated, nothing sent)')
      await expectRevertSim('zero audit hash', { to: state.escrow.evmAddress, from: oracle.evmAddress, data: escrow.encodeFunctionData('submitBatch', [0, 9, ethers_ZeroHash, 90, 1]) })
    })

    await section(3, async () => {
      console.log('3. Below threshold, reopened through the gate, scored again, approved and released')
      log.submit2 = await submit(2, 'p2-low', 10); await expect(2, 'BelowThreshold')
      log.reopen2 = await sendAs('gate.reopen period 2', delegate, state.gate, gateAbi.encodeFunctionData('reopen', [mandateId, 0, 2, digest('p2-low'), digest('station was offline'), evidence])); await expect(2, 'Reopened')
      await submit(2, 'p2-again', 95); await expect(2, 'PendingApproval')
      await decide(2, 'p2-again', 1); await expect(2, 'Approved')
      await sendAs('release period 2', { id: op.id.toString(), evmAddress: op.evmAddress, key: op.key }, state.escrow, escrow.encodeFunctionData('release', [0, 2])); await expect(2, 'Released')
    })

    await section(4, async () => {
      console.log('4. A period rejected by the delegate and closed without payment by the admin')
      if ((await periodState(3)) === 'None') { await submit(3, 'p3', 85); await expect(3, 'PendingApproval') }
        if ((await periodState(3)) === 'PendingApproval') { await decide(3, 'p3', 2); await expect(3, 'Rejected') }
      log.closeNoPay = await adminSend('closeNoPay period 3', 'closeNoPay', [0, 3]); await expect(3, 'ClosedNoPay')
    })

    await section(5, async () => {
      console.log('5. Money: producer paid exactly two periods, the rest refunded to the funder')
      await sleep(5000)
      const producerGain = (await mirrorBalance(state.accounts.producer.id)) - producerBefore
      if (producerGain !== BigInt(2 * PERIOD_AMOUNT_TINYBAR)) throw new Error(`producer received ${producerGain}, expected ${2 * PERIOD_AMOUNT_TINYBAR}`)
      const free = (await view('freeBalance', [0]))[0] as bigint
      if (free !== BigInt(PERIOD_AMOUNT_TINYBAR)) throw new Error(`free balance ${free}, expected ${PERIOD_AMOUNT_TINYBAR}`)
      const funderBefore = await mirrorBalance(state.accounts.funder.id)
      log.refund = await adminSend('refund', 'refund', [0, free])
      await sleep(5000)
      const funderGain = (await mirrorBalance(state.accounts.funder.id)) - funderBefore
      if (funderGain !== free) throw new Error(`funder received ${funderGain}, expected ${free}`)
      const [agreement] = await view('getAgreement', [0])
      const liabilities = (await view('totalLiabilities'))[0] as bigint
      const contractBalance = await mirrorBalance(state.escrow.id)
      console.log(`  deposited ${agreement.deposited} released ${agreement.released} refunded ${agreement.refunded} committed ${agreement.committed} periodsOpened ${agreement.periodsOpened}/${agreement.periodCount}; liabilities ${liabilities}; contract balance ${contractBalance}`)
      if (liabilities !== 0n || contractBalance !== 0n) throw new Error('The escrow should hold nothing after releases and refund')
    })

    await section(6, async () => {
      console.log('6. Pause blocks a new score, unpause restores it')
      log.pause = await adminSend('pause', 'pause', [])
      await sleep(5000)
      await expectRevertSim('score while paused', { to: state.escrow.evmAddress, from: oracle.evmAddress, data: escrow.encodeFunctionData('submitBatch', [0, 4, digest('p4'), 90, 1]) })
      await adminSend('unpause', 'unpause', [])
    })

    await section(7, async () => {
      console.log('7. The financial manager changes only after the delay')
      // Resumes after a stop: the proposal is made once
      if (String((await view('pendingFinancialManager'))[0]).toLowerCase() !== state.accounts.admin.evmAddress.toLowerCase()) {
        log.proposeManager = await adminSend('proposeFinancialManager', 'proposeFinancialManager', [state.accounts.admin.evmAddress])
        await sleep(5000)
      }
      await expectRevertSim('apply before the delay', { to: state.escrow.evmAddress, from: state.accounts.admin.evmAddress, data: escrow.encodeFunctionData('applyFinancialManager') })
      await expectRevertSim('immediate change after the first agreement', { to: state.escrow.evmAddress, from: state.accounts.admin.evmAddress, data: escrow.encodeFunctionData('setFinancialManager', [state.accounts.admin.evmAddress]) })
      // The Mirror Node simulates at its latest block, which trails consensus: wait until the free simulation accepts
      // the call, then send it (the contract checks consensus time, so an early send would only revert)
      console.log(`  waiting for the ${managerDelay()} s delay to pass`)
      for (let attempt = 1; ; attempt++) {
        await sleep(8000)
        // A Solo network writes no record file while it is idle, and the Mirror Node simulates at its latest one: a
        // 1 tinybar transfer between two rehearsal accounts moves that block forward (Solo only, this step never runs on testnet)
        const nudge = await new TransferTransaction().addHbarTransfer(op.id, Hbar.fromTinybars(-1)).addHbarTransfer(AccountId.fromString(state.accounts.admin.id), Hbar.fromTinybars(1))
          .setMaxTransactionFee(Hbar.fromTinybars(CAP.recordQuery.toString())).execute(op.client)
        await nudge.getReceipt(op.client)
        const probe = await fetchWithTimeout(`${NET.mirror}/api/v1/contracts/call`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ to: state.escrow.evmAddress, from: state.accounts.admin.evmAddress, data: escrow.encodeFunctionData('applyFinancialManager'), estimate: true, block: 'latest' })
        })
        if (probe.ok) break
        if (attempt === 10) throw new Error('The delay did not pass on the Mirror Node within 80 s')
      }
      log.applyManager = await adminSend('applyFinancialManager', 'applyFinancialManager', [])
      await sleep(5000)
      const manager = String((await view('financialManager'))[0]).toLowerCase()
      console.log(`  financialManager now ${manager}`)
      if (manager !== state.accounts.admin.evmAddress.toLowerCase()) throw new Error('The financial manager did not change after the delay')
    })

    writeState({ ...readState(), cycleTxs: log, cycle: { at: new Date().toISOString(), result: 'all checks passed', txs: log } })
    console.log('cycle finished: every check passed')
    op.client.close()
  },

  // Gas used by each operation of the rehearsal, read from the state file, for the testnet plan
  async 'rehearsal-record'() {
    if (NET.name !== 'solo') throw new Error('Only a Solo state has a rehearsal record')
    const state = readState()
    const pick = (value: any, label: string) => {
      const gas = value?.gasUsed
      if (!gas) throw new Error(`No gas used recorded for ${label}`)
      return Number(gas)
    }
    const dec = (fn: string) => (state.decommission?.steps ?? []).find((s: any) => s.fn === fn)?.tx
    const gasUsed: Record<string, number> = {
      oracleManagerCreate: pick(state.oracleManager?.deployTx, 'oracleManagerCreate'),
      escrowCreate: pick(state.escrow?.deployTx, 'escrowCreate'),
      gateCreate: pick(state.gate?.deployTx, 'gateCreate'),
      authorizeOracle: pick(state.oracleAuthorization?.tx, 'authorizeOracle'),
      proposeOwner: pick(state.oracleOwnerProposed?.tx, 'proposeOwner'),
      acceptOwnership: pick(state.oracleOwnerAccepted?.tx, 'acceptOwnership'),
      setFinancialManager: pick(state.financialManagerSet?.tx, 'setFinancialManager'),
      registerMandate: pick(state.mandate?.tx, 'registerMandate'),
      createAgreement: pick(state.agreement?.tx, 'createAgreement'),
      deposit: pick(state.deposit?.tx, 'deposit'),
      pause: pick(dec('pause'), 'pause'),
      deactivateAgreement: pick(dec('deactivateAgreement'), 'deactivateAgreement'),
      refund: pick(dec('refund'), 'refund')
    }
    const withdraw = dec('withdrawExcess')
    // The previous escrow has no excess in the rehearsal; its cost is that of a refund (one transfer out)
    gasUsed.withdrawExcess = withdraw ? pick(withdraw, 'withdrawExcess') : gasUsed.refund
    const record = { what: 'Solo rehearsal of the v3.2 redeploy, the OracleManager ownership transfer, the closing of a copy of the previous escrow and the full cycle', date: new Date().toISOString().slice(0, 10), chainId: NET.chainId, gasUsed, cycleResult: state.cycle?.result ?? 'not run', managerChangeDelaySeconds: state.escrow?.constructor?.[4] }
    const out = path.join(path.dirname(PATHS.state), `solo-rehearsal-escrow-v3-2-${record.date}.json`)
    fs.writeFileSync(out, JSON.stringify(record, null, 2) + '\n')
    console.log(`written ${out}`)
  },

  async read() {
    const state = readState()
    if (!state.escrow || !state.agreement) throw new Error('Nothing to read yet')
    const iface = new Interface(ESCROW_ABI)
    // eth_call simulation through the Mirror Node: no transaction, no HBAR
    const result = await mirror('/api/v1/contracts/call', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to: state.escrow.evmAddress, data: iface.encodeFunctionData('getAgreement', [state.agreement.agreementId]), estimate: false, block: 'latest' })
    })
    const [a] = iface.decodeFunctionResult('getAgreement', result.result)
    const onchain = {
      producer: String(a.producer).toLowerCase(), funder: String(a.funder).toLowerCase(), periodAmount: a.periodAmount.toString(),
      scoreThreshold: Number(a.scoreThreshold), mode: Number(a.mode) === 1 ? 'HYBRID' : 'AUTO', active: a.active,
      deposited: a.deposited.toString(), released: a.released.toString(), committed: a.committed.toString()
    }
    const unit = BigInt(onchain.deposited) === BigInt(DEPOSIT_TINYBAR) ? 'tinybar' : BigInt(onchain.deposited) === BigInt(DEPOSIT_TINYBAR) * 10n ** 10n ? 'weibar' : 'unknown'
    writeState({ ...readState(), mirrorRead: { at: new Date().toISOString(), onchain, depositedUnit: unit } })
    console.log(JSON.stringify({ onchain, depositedUnit: unit }, null, 2))
  }
}

if (!ARGS.step || !steps[ARGS.step]) {
  console.error(`usage: testnetDeployEscrow.ts <${Object.keys(steps).join('|')}> --network=<testnet|solo> [--dry-run] [--budget-hbar=N] [--append-bytes=N]`)
  process.exit(2)
}
steps[ARGS.step]().then(() => process.exit(0)).catch(error => {
  if (error instanceof DryRunStop) process.exit(0)
  console.error(`${ARGS.step} failed:`, error instanceof Error ? error.message : error)
  process.exit(1)
})
