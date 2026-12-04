/**
 * Delivery of a minted certificate to the producer, and the signature counter of its scheduled mint.
 *
 * The serial is minted into the token treasury (the server's operator account). The producer receives it
 * only after their account is associated with the token: they sign the HIP-719 associate() call on the
 * token's EVM address in their own wallet and pay for it, or their account has a free automatic
 * association slot (HIP-904). The server then transfers the serial from the treasury (it pays that fee).
 * Every precondition is a free Mirror Node read. The transfer id is recorded before sending, and a call
 * after a lost outcome reconciles that transaction on the ledger before anything is sent again.
 */
import { CertificateError } from './certificate'
import { countSigned, signingRule, tokenEvmAddress, validStartOf, type MirrorTokenReader } from './mirrorTokens'

// HIP-719 (hips.hedera.com/hip/hip-719, table of selectors): associate() on the token address associates msg.sender
export const HIP719_ASSOCIATE_SELECTOR = '0x0a754de6'

// A transaction can reach consensus only inside its valid window (SDK default 120 s, docs.hedera.com
// "transaction valid duration"); past this margin, one not on the Mirror Node never executed.
export const DELIVERY_SETTLE_SECONDS = 180

export type DeliveryErrorCode = 'NOT_MINTED' | 'NOT_ASSOCIATED' | 'NOT_IN_TREASURY' | 'NO_PRODUCER_ACCOUNT' | 'TREASURY_NOT_OPERATOR' | 'TRANSFER_FAILED'

export class DeliveryError extends Error {
  constructor(public readonly code: DeliveryErrorCode, message: string, public readonly data?: Record<string, unknown>) {
    super(message)
    this.name = 'DeliveryError'
  }
}

export interface NftTransferLedger {
  /** Operator account that signs and pays; the treasury must be this account. */
  operatorAccountId(): string
  transferNft(tokenId: string, serialNumber: number, from: string, to: string, onPrepared: (transactionId: string) => Promise<void>):
    Promise<{ transactionId: string; status: string; transactionHash: string | null }>
}

interface DeliveryDatabase {
  getCertificate(id: number): Promise<any>
  getPayment(id: number): Promise<any>
  getAgreement(id: number): Promise<any>
  setCertificateDeliveryTransaction(id: number, transactionId: string): Promise<boolean>
  markCertificateDelivered(id: number, transactionId: string | null): Promise<boolean>
}

type Reader = Pick<MirrorTokenReader, 'getToken' | 'getAccount' | 'isAssociated' | 'autoAssociationsUsed' | 'getNftOwner' | 'getSchedule' | 'transactionOutcome'>

export interface DeliveryState {
  certificateId: number
  tokenId: string
  serialNumber: number
  tokenEvmAddress: string
  producerAddress: string
  producerAccountId: string | null
  autoAssociation: boolean
  associated: boolean
  owner: string | null
  delivered: boolean
  treasuryAccountId: string
  associateCall: { to: string; data: string }
  deliveryTransactionId: string | null
}

export type DeliveryOutcome =
  | { outcome: 'already'; transactionId: string | null }
  | { outcome: 'delivered'; transactionId: string; transactionHash: string | null }
  | { outcome: 'unknown'; transactionId: string }

export class CertificateDeliveryService {
  constructor(
    private readonly database: DeliveryDatabase,
    private readonly mirror: Reader,
    private readonly ledger: NftTransferLedger | null,
    private readonly now: () => number = Date.now
  ) {}

  private async minted(certificateId: number) {
    const certificate = await this.database.getCertificate(certificateId)
    if (!certificate) throw new CertificateError('NOT_FOUND', 'Certificate not found')
    if (certificate.status !== 'minted' || !certificate.token_id || !Number.isSafeInteger(certificate.serial_number)) {
      throw new DeliveryError('NOT_MINTED', `Certificate ${certificateId} is ${certificate.status}, not minted`)
    }
    return certificate
  }

  /** Where the serial is and what the producer still has to do. Free reads only. */
  async state(certificateId: number): Promise<DeliveryState> {
    const certificate = await this.minted(certificateId)
    const payment = await this.database.getPayment(certificate.payment_id)
    const agreement = payment ? await this.database.getAgreement(payment.agreement_id) : null
    if (!agreement) throw new CertificateError('NOT_FOUND', 'Agreement of the certificate not found')
    const tokenId: string = certificate.token_id
    const serialNumber: number = certificate.serial_number
    const producerAddress = String(agreement.producer_address).toLowerCase()

    const [token, account, owner] = await Promise.all([
      this.mirror.getToken(tokenId), this.mirror.getAccount(producerAddress), this.mirror.getNftOwner(tokenId, serialNumber)
    ])
    let associated = false
    let autoAssociation = false
    if (account) {
      associated = await this.mirror.isAssociated(account.accountId, tokenId)
      const max = account.maxAutoAssociations
      // -1: unlimited automatic associations (HIP-904); a positive limit has free slots while unused
      autoAssociation = max === -1 || (typeof max === 'number' && max > 0 && (await this.mirror.autoAssociationsUsed(account.accountId)) < max)
    }
    const evm = tokenEvmAddress(tokenId)
    return {
      certificateId, tokenId, serialNumber, tokenEvmAddress: evm, producerAddress,
      producerAccountId: account?.accountId ?? null, autoAssociation, associated, owner,
      delivered: !!account && owner === account.accountId,
      treasuryAccountId: token.treasuryAccountId,
      associateCall: { to: evm, data: HIP719_ASSOCIATE_SELECTOR },
      deliveryTransactionId: certificate.delivery_transaction_id ?? null
    }
  }

  /** Transfers the serial from the treasury to the producer (the operator pays), after every free check. */
  async deliver(certificateId: number): Promise<DeliveryOutcome> {
    if (!this.ledger) throw new Error('Delivery needs the operator ledger')
    const s = await this.state(certificateId)
    if (s.delivered) {
      await this.database.markCertificateDelivered(certificateId, s.deliveryTransactionId)
      return { outcome: 'already', transactionId: s.deliveryTransactionId }
    }
    if (!s.producerAccountId) throw new DeliveryError('NO_PRODUCER_ACCOUNT', 'The producer address has no Hedera account yet')

    // An earlier transfer whose outcome was lost: read it on the ledger before sending anything again
    if (s.deliveryTransactionId) {
      const earlier = await this.mirror.transactionOutcome(s.deliveryTransactionId)
      if (earlier.status === 'success') {
        await this.database.markCertificateDelivered(certificateId, s.deliveryTransactionId)
        return { outcome: 'already', transactionId: s.deliveryTransactionId }
      }
      if (earlier.status === 'not_found' && this.now() / 1000 < validStartOf(s.deliveryTransactionId) + DELIVERY_SETTLE_SECONDS) {
        return { outcome: 'unknown', transactionId: s.deliveryTransactionId }
      }
    }

    if (!s.associated && !s.autoAssociation) {
      throw new DeliveryError('NOT_ASSOCIATED', 'The producer account is not associated with the certificate token', { associateCall: s.associateCall })
    }
    if (s.owner !== s.treasuryAccountId) {
      throw new DeliveryError('NOT_IN_TREASURY', 'The serial is not in the token treasury', { owner: s.owner })
    }
    if (s.treasuryAccountId !== this.ledger.operatorAccountId()) {
      throw new DeliveryError('TREASURY_NOT_OPERATOR', 'The token treasury is not the server operator account')
    }

    let prepared: string | null = null
    try {
      const result = await this.ledger.transferNft(s.tokenId, s.serialNumber, s.treasuryAccountId, s.producerAccountId, async transactionId => {
        if (!(await this.database.setCertificateDeliveryTransaction(certificateId, transactionId))) {
          throw new CertificateError('INVALID_STATE', `Certificate ${certificateId} changed state before the transfer`)
        }
        prepared = transactionId
      })
      if (result.status !== 'SUCCESS') {
        throw new DeliveryError('TRANSFER_FAILED', `The transfer failed on the ledger with status ${result.status}`, { ledgerStatus: result.status })
      }
      await this.database.markCertificateDelivered(certificateId, result.transactionId)
      return { outcome: 'delivered', transactionId: result.transactionId, transactionHash: result.transactionHash }
    } catch (error) {
      // Sent (or maybe sent) without a final answer: unknown, reconciled by the next call; never resent blindly
      if (prepared && !(error instanceof DeliveryError)) return { outcome: 'unknown', transactionId: prepared }
      throw error
    }
  }

  /** Signatures collected on the scheduled mint, counted against the token's supply key. Free reads only. */
  async signatures(certificateId: number) {
    const certificate = await this.database.getCertificate(certificateId)
    if (!certificate) throw new CertificateError('NOT_FOUND', 'Certificate not found')
    if (!certificate.schedule_id || !certificate.token_id) {
      throw new CertificateError('INVALID_STATE', `Certificate ${certificateId} has no scheduled mint`)
    }
    const [schedule, token] = await Promise.all([this.mirror.getSchedule(certificate.schedule_id), this.mirror.getToken(certificate.token_id)])
    if (!token.supplyKey) throw new CertificateError('INVALID_STATE', 'The certificate token has no supply key')
    const rule = signingRule(token.supplyKey)
    return {
      scheduleId: certificate.schedule_id as string,
      collected: countSigned(rule, schedule.signatures ?? []),
      required: rule.required,
      executed: !!schedule.executed_timestamp,
      deleted: schedule.deleted === true,
      expiresAt: schedule.expiresAt,
      expired: !schedule.executed_timestamp && this.now() / 1000 > schedule.expiresAt
    }
  }
}
