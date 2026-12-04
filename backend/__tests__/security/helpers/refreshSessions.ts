// In-memory refresh sessions with the same rules as PrismaDatabase (conditional rotation, family revocation)
export function sessionStore() {
  const rows: any[] = []
  return {
    rows,
    createRefreshSession: async (r: any) => { rows.push({ jti: r.jti, family_id: r.familyId, user_id: r.userId, expires_at: r.expiresAt, rotated_at: null, revoked_at: null }) },
    rotateRefreshSession: async ({ jti, next, now }: any) => {
      const row = rows.find(r => r.jti === jti) ?? null
      if (row && !row.rotated_at && !row.revoked_at && row.expires_at > now) {
        row.rotated_at = now
        rows.push({ jti: next.jti, family_id: row.family_id, user_id: row.user_id, expires_at: next.expiresAt, rotated_at: null, revoked_at: null })
        return { rotated: true, row }
      }
      return { rotated: false, row }
    },
    revokeRefreshFamily: async (fam: string, reason: string, now: Date) => { let n = 0; for (const r of rows) if (r.family_id === fam && !r.revoked_at) { r.revoked_at = now; r.revoked_reason = reason; n++ } return n },
    revokeUserRefreshSessions: async (userId: number, reason: string, now: Date) => { let n = 0; for (const r of rows) if (r.user_id === userId && !r.revoked_at) { r.revoked_at = now; r.revoked_reason = reason; n++ } return n },
    isRefreshFamilyRevoked: async (fam: string) => rows.some(r => r.family_id === fam && r.revoked_at)
  }
}

export const cookieOf = (res: { headers: Record<string, unknown> }) => {
  const set = ([] as string[]).concat((res.headers['set-cookie'] as string[] | undefined) ?? [])
  const found = set.find(c => c.startsWith('__Host-wata_refresh='))
  return found ? found.split(';')[0] : undefined
}
