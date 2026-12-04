import { PrivateKey } from '@hashgraph/sdk'

/**
 * Hedera portal key formats: 0x-prefixed raw hex is ECDSA; DER (302e/3030...) carries its own type.
 * Raw hex without 0x is refused: it could be ED25519 or ECDSA, and guessing signs with the wrong key.
 * That includes raw hex starting with 30: the SDK's DER parser accepts it and returns an unrelated
 * ED25519 key, so DER is only read when it is longer than a raw key (DER keys are 96+ hex digits).
 * The message never carries the value.
 */
export function parsePrivateKey(raw: string): PrivateKey {
  if (/^0x[0-9a-fA-F]{64}$/.test(raw)) return PrivateKey.fromStringECDSA(raw.slice(2))
  if (/^30[0-9a-fA-F]{94,}$/.test(raw)) return PrivateKey.fromStringDer(raw)
  throw new Error('Private key must be 0x-prefixed hex (ECDSA) or DER hex')
}

/** Operator key of the backend, read from HEDERA_PRIVATE_KEY. */
export function operatorKeyFromEnv(env: NodeJS.ProcessEnv = process.env): PrivateKey {
  const raw = env.HEDERA_PRIVATE_KEY
  if (!raw) throw new Error('HEDERA_PRIVATE_KEY is not set')
  return parsePrivateKey(raw.trim())
}
