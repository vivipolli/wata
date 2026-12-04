/**
 * One read-access rule for agreement data, used by every read route.
 *
 * - MANAGER reads everything.
 * - INVESTOR reads any agreement and the global lists (escrow transparency), but only its own
 *   address-scoped data.
 * - PRODUCER reads only agreements whose producer_address is its own wallet address, and only its
 *   own address-scoped data. The address counts only when proven by a wallet signature: the auth
 *   middleware leaves req.user.address undefined otherwise.
 * - Any other role reads nothing.
 *
 * A refusal is always 403. Agreement ids are sequential and the agreement list is open to
 * investors, so existence is not secret; one status keeps the v2 frontend contract simple.
 */
export interface Viewer {
  role: string
  address?: string
}

export const ACCESS_DENIED_STATUS = 403

const same = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase()

export function canReadAgreement(viewer: Viewer | undefined, agreement: { producer_address: string }): boolean {
  if (!viewer) return false
  if (viewer.role === 'MANAGER' || viewer.role === 'INVESTOR') return true
  return viewer.role === 'PRODUCER' && same(viewer.address, agreement.producer_address)
}

export function canReadAddress(viewer: Viewer | undefined, address: string): boolean {
  if (!viewer) return false
  if (viewer.role === 'MANAGER') return true
  return (viewer.role === 'PRODUCER' || viewer.role === 'INVESTOR') && same(viewer.address, address)
}

export function canReadGlobal(viewer: Viewer | undefined): boolean {
  return !!viewer && (viewer.role === 'MANAGER' || viewer.role === 'INVESTOR')
}

export function viewerOf(req: unknown): Viewer | undefined {
  return (req as { user?: Viewer }).user
}
