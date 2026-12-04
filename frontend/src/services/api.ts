import axios, { AxiosInstance, AxiosResponse } from 'axios'
import { registrarFalhaDaApi } from './requestIds'
import { API_BASE_URL } from '../config/ambiente'
import { clearSessionMark, getAccessToken, setAccessToken } from './sessao'

// Fired when a 401 cannot be recovered with a refresh token, so the UI ends the session too.
export const SESSION_ENDED_EVENT = 'wata:session-ended'
const endSession = () => { setAccessToken(null); clearSessionMark(); window.dispatchEvent(new Event(SESSION_ENDED_EVENT)) }

// Public auth endpoints: they never carry the stored session, and their 401 is an answer about
// what was sent (a wrong password, a refused refresh token), not the end of a session. Without
// this, a wrong password typed on one tab would refresh, then wipe, the session of another tab.
const PUBLIC_AUTH = new Set(['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout'])
const isPublicAuth = (url: string | undefined): boolean => {
  if (!url) return false
  const path = url.split(/[?#]/)[0]
  const rel = path.startsWith(API_BASE_URL) ? path.slice(API_BASE_URL.length) : path
  return PUBLIC_AUTH.has(rel.replace(/\/+$/, ''))
}

// The access token after a password change (the backend ends every earlier session and answers with an access
// token for this one; the new refresh token arrives as the HttpOnly cookie).
export function storeSessionTokens(token: string): void {
  setAccessToken(token)
}

// Header the backend requires on the cookie routes (refresh, logout): a cross-site page cannot send it
// without a CORS preflight, which the backend refuses (backend/src/middleware/csrf.ts).
export const SAME_ORIGIN_HEADERS = { 'X-Requested-With': 'wata' }

const apiClient: AxiosInstance = axios.create({
  baseURL: API_BASE_URL,
  timeout: 10000,
  headers: {
    'Content-Type': 'application/json',
  },
})

apiClient.interceptors.request.use(
  (config) => {
    const token = getAccessToken()
    if (token && !isPublicAuth(config.url)) {
      config.headers.Authorization = `Bearer ${token}`
    }
    return config
  },
  (error) => {
    return Promise.reject(error)
  }
)

export interface SessionUser { id: number, email: string, name: string, role: string, address?: string, addressVerified?: boolean }
export type RefreshOutcome = { kind: 'renewed'; token: string; user: SessionUser } | { kind: 'refused' } | { kind: 'unavailable' }

// One refresh at a time: requests that get a 401 together wait for the same refresh. Each refresh rotates the
// cookie, so two in flight would present the same token twice.
let refreshing: Promise<RefreshOutcome> | null = null

async function postRefresh(): Promise<RefreshOutcome> {
  const response = await axios.post(`${API_BASE_URL}/auth/refresh`, null, { headers: SAME_ORIGIN_HEADERS, timeout: 10000, withCredentials: true })
  if (!response.data?.success || typeof response.data.data?.token !== 'string') return { kind: 'refused' }
  setAccessToken(response.data.data.token)
  return { kind: 'renewed', token: response.data.data.token, user: response.data.data.user }
}

async function renewSession(): Promise<RefreshOutcome> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await postRefresh()
    } catch (refreshError) {
      if (!axios.isAxiosError(refreshError)) throw refreshError
      const status = refreshError.response?.status
      // Status and code only: never the error object, which carries the request
      console.error('Token refresh failed:', { status, code: refreshError.code })
      // Another tab rotated the cookie a moment ago; the browser now holds the new one: one retry
      if (status === 409 && attempt === 0) { await new Promise(r => setTimeout(r, 300)); continue }
      // No answer, or a server fault: the session is not known to be over, so it is kept
      if (status === undefined || status >= 500) return { kind: 'unavailable' }
      return { kind: 'refused' }
    }
  }
}

/** Renews the access token with the HttpOnly refresh cookie (also used on page load to restore a session). */
export function refreshSession(): Promise<RefreshOutcome> {
  if (!refreshing) refreshing = renewSession().finally(() => { refreshing = null })
  return refreshing
}

apiClient.interceptors.response.use(
  (response: AxiosResponse) => {
    return response
  },
  async (error) => {
    const originalRequest = error.config
    registrarFalhaDaApi(error.response?.data, Date.now())

    if (error.response?.status === 401 && originalRequest && !originalRequest._retry && !isPublicAuth(originalRequest.url)) {
      originalRequest._retry = true

      // Only a request that carried an access token had a session to renew
      if (!originalRequest.headers?.Authorization) return Promise.reject(error)
      const outcome = await refreshSession()
      if (outcome.kind === 'renewed') {
        originalRequest.headers.Authorization = `Bearer ${outcome.token}`
        return apiClient(originalRequest)
      }
      // Refused by the server: the session is over in the UI as well
      if (outcome.kind === 'refused') endSession()
      return Promise.reject(error)
    }

    return Promise.reject(error)
  }
)

export default apiClient
