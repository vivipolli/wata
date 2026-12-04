/** The provider answered with a CID that is not the CID of the bytes that were sent. */
export class CidMismatchError extends Error {
  readonly code = 'CID_MISMATCH'
  constructor(
    public readonly correlationId: string,
    public readonly returned: string,
    public readonly expected: Record<string, string>
  ) {
    super(`The IPFS provider returned a CID that does not match the uploaded bytes (correlation id ${correlationId})`)
    this.name = 'CidMismatchError'
  }
}

/** The provider key is valid for some calls but not allowed to do this one (for example removing a pin). */
export class IpfsPermissionError extends Error {
  constructor(public readonly action: 'unpin', public readonly status: number) {
    super(`The IPFS provider key is not allowed to ${action} (HTTP ${status})`)
    this.name = 'IpfsPermissionError'
  }
}
