import axios from 'axios'
import apiClient, { refreshSession, SAME_ORIGIN_HEADERS } from './api'
import { API_BASE_URL } from '../config/ambiente'
import type { ApiResponse } from '../types'

export interface LoginCredentials {
  email: string
  password: string
}

export interface RegisterData {
  email: string
  name: string
  password: string
  role: string
  address?: string
}

export interface User {
  id: number
  email: string
  name: string
  role: string
  address?: string
  addressVerified?: boolean
}

export interface AddressChallenge {
  nonce: string
  message: string
  expiresAt: string
}

export interface AuthResponse {
  success: boolean
  user?: User
  token?: string
  error?: string
  message?: string
}

/** A failed sign-in or sign-up, with what the screen needs to tell the causes apart. */
export interface AuthFailure extends Error {
  /** HTTP status of the answer; absent when the server did not answer at all. */
  status?: number
  /** True when the server could not be reached or failed (5xx); the user did nothing wrong. */
  serverUnavailable: boolean
  /** Per-field validation messages from the backend (400 'Validation failed'). */
  details?: { field: string, message: string }[]
}

// Keeps the backend message (the old screens show it) and adds the status, so a wrong password,
// a rate limit, a validation error and an outage are never reported as the same thing.
function authFailure(error: any, fallback: string): AuthFailure {
  const response = axios.isAxiosError(error) ? error.response : undefined
  const failure = new Error(response?.data?.error || error?.message || fallback) as AuthFailure
  failure.status = response?.status
  failure.serverUnavailable = axios.isAxiosError(error) && (!response || response.status >= 500)
  const details = response?.data?.details
  if (Array.isArray(details)) {
    failure.details = details
      .filter((d: any) => d && typeof d.field === 'string' && typeof d.message === 'string')
      .map((d: any) => ({ field: d.field, message: d.message }))
  }
  return failure
}

class AuthService {
  async login(credentials: LoginCredentials): Promise<AuthResponse> {
    try {
      const response = await apiClient.post<ApiResponse<{ user: User, token: string }>>('/auth/login', credentials)
      
      if (response.data.success && response.data.data) {
        return {
          success: true,
          user: response.data.data.user,
          token: response.data.data.token
        }
      } else {
        throw new Error(response.data.error || 'Login failed')
      }
    } catch (error: any) {
      console.error('Login error:', error.response?.data || error.message)
      throw authFailure(error, 'Login failed')
    }
  }

  async register(data: RegisterData): Promise<AuthResponse> {
    try {
      const response = await apiClient.post<ApiResponse<{ user: User, token: string }>>('/auth/register', data)
      
      if (response.data.success && response.data.data) {
        return {
          success: true,
          user: response.data.data.user,
          token: response.data.data.token
        }
      } else {
        throw new Error(response.data.error || 'Registration failed')
      }
    } catch (error: any) {
      console.error('Register error:', error.response?.data || error.message)
      throw authFailure(error, 'Registration failed')
    }
  }

  /** Asks the backend for a one-time message that proves wallet ownership when signed. */
  async requestAddressChallenge(): Promise<AddressChallenge> {
    const response = await apiClient.post<ApiResponse<AddressChallenge>>('/auth/address-challenge')
    const challenge = response.data.data
    if (!response.data.success || !challenge?.nonce || !challenge.message) {
      throw new Error(response.data.error || 'Address challenge failed')
    }
    return challenge
  }

  /** Stores the address with the signed challenge. HTTP errors are rethrown untouched so the caller
   * can tell an expired challenge, an address in use, a locked address and rate limiting apart. */
  async updateAddress(address: string, nonce: string, signature: string): Promise<AuthResponse> {
    const response = await apiClient.put<ApiResponse<{ user: User }>>('/auth/update-address', { address, nonce, signature })
    if (response.data.success && response.data.data) {
      return { success: true, user: response.data.data.user }
    }
    throw new Error(response.data.error || 'Failed to update address')
  }

  /** Restores the session from the HttpOnly refresh cookie (page load, or a sign-in made in another tab).
   * A refusal means there is no session; an outage keeps the cookie for a retry (serverUnavailable). */
  async restoreSession(): Promise<AuthResponse> {
    const outcome = await refreshSession()
    if (outcome.kind === 'renewed') return { success: true, user: outcome.user, token: outcome.token }
    const failure = new Error(outcome.kind === 'unavailable' ? 'Server unavailable' : 'No session') as Error & { serverUnavailable?: boolean }
    failure.serverUnavailable = outcome.kind === 'unavailable'
    throw failure
  }

  /** Ends the session on the server: the backend revokes the refresh family and clears the cookie. */
  async logout(): Promise<void> {
    await axios.post(`${API_BASE_URL}/auth/logout`, null, { headers: SAME_ORIGIN_HEADERS, timeout: 10000, withCredentials: true })
  }
}

export const authService = new AuthService()
