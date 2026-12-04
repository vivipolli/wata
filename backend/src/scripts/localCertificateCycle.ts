/**
 * NFT certificate cycle on a LOCAL Hedera network (Solo). Never runs against testnet or mainnet:
 * the node and the Mirror Node must be loopback addresses.
 *
 * Verifies, with real consensus:
 *  - an NFT token whose admin and supply keys are a 2-of-3 threshold;
 *  - the HTS metadata limit for one serial (MAX_NFT_METADATA_BYTES accepted, one byte more refused);
 *  - expiry: a schedule created with a short explicit expiration_time is reported expired by
 *    findScheduledMint once it passes, and the same metadata can be scheduled again (new schedule id);
 *  - the backend path: HederaService.scheduleMint creates a scheduled TokenMint with an explicit expiration,
 *    an identical request (same expiration) returns the same schedule, the signature counter reads 0, 1 and
 *    2 of 2 from the Mirror Node, two signatures execute it, and findScheduledMint / getNftMetadata read
 *    the serial and its ipfs:// pointer;
 *  - delivery: a producer account without association is refused (NOT_ASSOCIATED, nothing sent); after it
 *    associates the token (native TokenAssociate signed by the producer key), the treasury transfers the
 *    serial and the Mirror Node shows the producer as owner; a second deliver answers "already".
 *
 * Environment (values are read, never printed):
 *   LOCAL_NODE_ADDRESS, LOCAL_NODE_ACCOUNT, LOCAL_OPERATOR_ID, LOCAL_OPERATOR_KEY, MIRROR_NODE_URL
 *
 * Run from backend/: npx tsx src/scripts/localCertificateCycle.ts
 */
import {
  AccountCreateTransaction,
  AccountId,
  Client,
  Hbar,
  TokenAssociateTransaction,
  KeyList,
  PrivateKey,
  ScheduleSignTransaction,
  TokenCreateTransaction,
  TokenMintTransaction,
  TokenSupplyType,
  TokenType
} from '@hashgraph/sdk'
import { HederaService } from '../services/hedera'
import { MAX_NFT_METADATA_BYTES, SCHEDULE_LIFETIME_SECONDS, canonicalJson, rawCid } from '../services/certificate'
import { CertificateDeliveryService } from '../services/certificateDelivery'
import { MirrorTokenReader } from '../services/mirrorTokens'
import { parsePrivateKey } from '../services/operatorKey'

const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/
const LOOPBACK_URL = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/?$/

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

async function main(): Promise<void> {
  const node = process.env.LOCAL_NODE_ADDRESS ?? '127.0.0.1:50211'
  if (!LOOPBACK_HOST.test(node) || !LOOPBACK_URL.test(requireEnv('MIRROR_NODE_URL'))) {
    throw new Error('LOCAL_NODE_ADDRESS and MIRROR_NODE_URL must be loopback addresses: this script only runs on a local network')
  }
  const operatorId = AccountId.fromString(requireEnv('LOCAL_OPERATOR_ID'))
  const rawKey = requireEnv('LOCAL_OPERATOR_KEY')
  const operatorKey = parsePrivateKey(rawKey)
  const client = Client.forNetwork({ [node]: AccountId.fromString(process.env.LOCAL_NODE_ACCOUNT ?? '0.0.3') })
    .setOperator(operatorId, operatorKey)
  const report: Record<string, unknown> = {}

  // Token keys: 2-of-3 threshold for both admin and supply (D5); the operator is the treasury.
  const keys = [PrivateKey.generateED25519(), PrivateKey.generateED25519(), PrivateKey.generateED25519()]
  const threshold = new KeyList(keys.map(k => k.publicKey), 2)
  const create = await new TokenCreateTransaction()
    .setTokenName('WATA PSA Certificate (local)')
    .setTokenSymbol('WATACERT')
    .setTokenType(TokenType.NonFungibleUnique)
    .setSupplyType(TokenSupplyType.Infinite)
    .setDecimals(0)
    .setInitialSupply(0)
    .setTreasuryAccountId(operatorId)
    .setAdminKey(threshold)
    .setSupplyKey(threshold)
    .freezeWith(client)
  await create.sign(keys[0])
  await create.sign(keys[1])
  const tokenId = (await (await create.execute(client)).getReceipt(client)).tokenId!.toString()
  report.token = { id: tokenId, keys: 'admin and supply: threshold 2-of-3' }

  // HTS metadata limit for one serial, minted directly with two supply signatures.
  async function directMint(bytes: number): Promise<string> {
    const tx = await new TokenMintTransaction().setTokenId(tokenId).addMetadata(Buffer.alloc(bytes, 0x61)).freezeWith(client)
    await tx.sign(keys[0])
    await tx.sign(keys[1])
    try {
      return (await (await tx.execute(client)).getReceipt(client)).status.toString()
    } catch (error) {
      return (error as Error).message.split('\n')[0]
    }
  }
  report.metadataLimit = {
    [`${MAX_NFT_METADATA_BYTES} bytes`]: await directMint(MAX_NFT_METADATA_BYTES),
    [`${MAX_NFT_METADATA_BYTES + 1} bytes`]: await directMint(MAX_NFT_METADATA_BYTES + 1)
  }

  // Backend path: schedule, re-schedule, sign one by one, read back from the Mirror Node.
  const ledger = new HederaService()
  ;(ledger as any).client = client
  const json = canonicalJson({ name: 'local certificate', image: 'ipfs://bafkreidcsqzr5su356thecwuyzrhsgekfdsqzuyuqxtsu4vh7oc34iv5oy', type: 'image/png', format: 'HIP412@2.0.0', run: Date.now() })
  // raw CIDv1: the same format production accepts from Pinata (DEFAULT_CID_FORMATS, confirmed by the real upload of 2026-11-20)
  const uri = `ipfs://${rawCid(Buffer.from(json))}`
  const mirrorReader = new MirrorTokenReader(requireEnv('MIRROR_NODE_URL').replace(/\/+$/, ''))
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

  // Expiry: a 90-second schedule is left unsigned until it passes, then the same pointer is scheduled again
  const shortExpiry = Math.floor(Date.now() / 1000) + 90
  const short = await ledger.scheduleMint(tokenId, uri, 'WATA certificate local expiry', shortExpiry)
  let shortState: any = await ledger.findScheduledMint(short.scheduleId).catch((error: Error) => ({ status: 'error', message: error.message }))
  const beforeExpiry = shortState.status
  for (let attempt = 0; attempt < 30 && shortState.status !== 'expired'; attempt++) {
    await pause(5000)
    shortState = await ledger.findScheduledMint(short.scheduleId).catch((error: Error) => ({ status: 'error', message: error.message }))
  }
  report.expiry = { scheduleId: short.scheduleId, expiresAt: shortExpiry, beforeExpiry, afterExpiry: shortState.status }

  const expiresAt = Math.floor(Date.now() / 1000) + SCHEDULE_LIFETIME_SECONDS
  const first = await ledger.scheduleMint(tokenId, uri, 'WATA certificate local', expiresAt)
  const second = await ledger.scheduleMint(tokenId, uri, 'WATA certificate local', expiresAt)
  report.schedule = {
    scheduleId: first.scheduleId, identicalRequestReturnsSameSchedule: first.scheduleId === second.scheduleId,
    newScheduleAfterExpiry: first.scheduleId !== short.scheduleId,
    // The Mirror Node lists a new schedule a few seconds after consensus
    mirrorExpiration: await pause(4000).then(() => mirrorReader.getSchedule(first.scheduleId)).then(s => s.expiresAt, (error: Error) => `unreadable: ${error.message}`),
    requestedExpiration: expiresAt
  }

  // Signature counter (GET /api/certificates/:id/signatures) on a fake certificate row bound to this schedule
  const rows: Record<number, any> = { 1: { id: 1, payment_id: 1, status: 'scheduled', token_id: tokenId, schedule_id: first.scheduleId, serial_number: null, delivery_transaction_id: null } }
  const memory = {
    getCertificate: async (id: number) => rows[id] ?? null,
    getPayment: async () => ({ id: 1, agreement_id: 1 }),
    getAgreement: async () => ({ id: 1, producer_address: producerEvm }),
    setCertificateDeliveryTransaction: async (id: number, transactionId: string) => { rows[id].delivery_transaction_id = transactionId; return true },
    markCertificateDelivered: async (id: number) => { rows[id].delivered_at = new Date(); return true }
  }
  const producerKey = PrivateKey.generateECDSA()
  const producerEvm = '0x' + producerKey.publicKey.toEvmAddress()
  const delivery = new CertificateDeliveryService(memory, mirrorReader, ledger)
  const counter = async () => (await delivery.signatures(1).catch((error: Error) => ({ error: error.message }))) as any

  async function sign(key: PrivateKey) {
    const tx = await new ScheduleSignTransaction().setScheduleId(first.scheduleId).freezeWith(client)
    await tx.sign(key)
    return (await (await tx.execute(client)).getReceipt(client)).status.toString()
  }
  async function mirrorState(wait: (s: any) => boolean) {
    let state: any
    for (let attempt = 0; attempt < 30; attempt++) {
      state = await ledger.findScheduledMint(first.scheduleId).catch((error: Error) => ({ status: 'error', message: error.message }))
      if (wait(state)) return state
      await pause(1000)
    }
    return state
  }

  await mirrorState(s => s.status === 'pending')
  report.counterBeforeSigning = await counter()
  report.afterOneSignature = { sign: await sign(keys[2]), mirror: (await mirrorState(s => s.status === 'pending')).status }
  await pause(3000)
  report.counterAfterOne = await counter()
  report.afterTwoSignatures = { sign: await sign(keys[0]), mirror: await mirrorState(s => s.status === 'executed') }
  report.counterAfterTwo = await counter()
  const executed: any = report.afterTwoSignatures as any
  const serial = executed.mirror.serials?.[0]
  const onchainMetadata = serial ? await ledger.getNftMetadata(tokenId, serial) : null
  report.serialMetadata = { serial, matchesPointer: onchainMetadata === uri, pointerBytes: Buffer.byteLength(uri) }

  // Delivery: producer account with no automatic association slot, so it must associate first
  const created = await (await new AccountCreateTransaction()
    .setKey(producerKey.publicKey).setAlias(producerKey.publicKey.toEvmAddress())
    .setInitialBalance(new Hbar(5)).setMaxAutomaticTokenAssociations(0)
    .freezeWith(client).sign(producerKey)).execute(client)
  const producerId = (await created.getReceipt(client)).accountId!.toString()
  await pause(4000)
  Object.assign(rows[1], { status: 'minted', serial_number: serial })
  report.deliveryBeforeAssociation = await delivery.deliver(1).then(r => r, (error: any) => ({ refused: error.code ?? error.message }))
  const associate = await new TokenAssociateTransaction().setAccountId(producerId).setTokenIds([tokenId]).freezeWith(client).sign(producerKey)
  report.associate = (await (await associate.execute(client)).getReceipt(client)).status.toString()
  await pause(4000)
  report.deliveryStateAssociated = await delivery.state(1).then(s => ({ associated: s.associated, owner: s.owner, treasury: s.treasuryAccountId }), (error: Error) => ({ error: error.message }))
  report.deliver = await delivery.deliver(1).then(r => r, (error: any) => ({ error: error.code ?? error.message }))
  await pause(4000)
  report.ownerAfterDelivery = { owner: await mirrorReader.getNftOwner(tokenId, serial), producer: producerId }
  report.deliverAgain = await delivery.deliver(1).then(r => r, (error: any) => ({ error: error.code ?? error.message }))

  console.log(JSON.stringify(report, null, 2))
  client.close()
}

main().catch(error => {
  console.error('Local certificate cycle failed:', error instanceof Error ? error.message : error)
  process.exit(1)
})
