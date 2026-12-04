import React, { createContext, useCallback, useContext, useState, useEffect, ReactNode } from 'react'
import { authService } from '../services/auth'
import { SESSION_ENDED_EVENT } from '../services/api'
import { clearSessionMark, hasSessionMark, markSession, removeLegacyTokens, SESSION_MARK, setAccessToken } from '../services/sessao'

export interface User {
  id: string
  email: string
  name: string
  role: string
  address?: string
  // True only when the backend holds a signed proof that this account owns `address`
  addressVerified?: boolean
  isAuthenticated: boolean
}

export interface AuthContextType {
  user: User | null
  login: (email: string, password: string) => Promise<void>
  register: (email: string, name: string, password: string, role: string) => Promise<void>
  // Stores a wallet address with the signed ownership challenge (see contexts/walletLink.ts)
  updateUserAddress: (address: string, nonce: string, signature: string) => Promise<void>
  // Applies the name the backend stored (PUT /auth/profile answered it) to the signed-in user
  updateUserName: (name: string) => void
  logout: () => void
  isAuthenticated: boolean
  isLoading: boolean
  hasRole: (role: string) => boolean
  hasAnyRole: (roles: string[]) => boolean
  // Backend unreachable while checking a stored session: nobody is signed in until retryAuth succeeds
  serverUnavailable: boolean
  retryAuth: () => Promise<void>
  // The server ended the session (token expired or rejected and could not be refreshed), as opposed
  // to the user signing out; the sign-in screen says so. Cleared by a new sign-in or a sign-out.
  sessionExpired: boolean
  // The user signed out on purpose. The protected route then keeps no return path, so the next
  // person to sign in on this browser never lands on the page the previous session was viewing.
  signedOut: boolean
}

// Exported for the demo mode (src/v2/demo), which provides an illustrative signed-in user without a backend
export const AuthContext = createContext<AuthContextType | undefined>(undefined)

interface AuthProviderProps {
  children: ReactNode
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null)
  const [isLoading, setIsLoading] = useState(true)

  const [serverUnavailable, setServerUnavailable] = useState(false)
  const [sessionExpired, setSessionExpired] = useState(false)
  const [signedOut, setSignedOut] = useState(false)

  // The access token lives in memory (services/sessao.ts); only the non-secret session mark is in storage
  const clearSession = () => {
    setAccessToken(null)
    clearSessionMark()
  }

  const toUser = (u: { id: number, email: string, name: string, role: string, address?: string, addressVerified?: boolean }): User => ({
    id: u.id.toString(), email: u.email, name: u.name, role: u.role, address: u.address,
    addressVerified: u.addressVerified === true, isAuthenticated: true
  })

  // The session and the role always come from the backend, restored from the HttpOnly refresh cookie.
  // If the backend cannot be reached, nobody is signed in and the cookie is kept for a retry.
  const verifySession = useCallback(async () => {
    removeLegacyTokens()
    if (!hasSessionMark()) { setServerUnavailable(false); setIsLoading(false); return }
    setIsLoading(true)
    try {
      const result = await authService.restoreSession()
      if (!result.success || !result.user) throw new Error('Session restore failed')
      setUser(toUser(result.user))
      setServerUnavailable(false)
    } catch (error: any) {
      // Keep the real cause for debugging; the UI shows an explicit state either way.
      console.error('Session check failed:', error)
      setUser(null)
      if (error?.serverUnavailable) {
        setServerUnavailable(true)
      } else {
        setServerUnavailable(false)
        clearSession()
      }
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => { void verifySession() }, [verifySession])

  // The API client signals a 401 it could not recover with a refresh.
  useEffect(() => {
    const end = () => { setUser(null); clearSession(); setSessionExpired(true); setSignedOut(false) }
    window.addEventListener(SESSION_ENDED_EVENT, end)
    return () => window.removeEventListener(SESSION_ENDED_EVENT, end)
  }, [])

  // Tabs share the refresh cookie, not the access token. A sign-out in another tab removes the session mark
  // (the server already revoked the session): this tab drops its user and token too. A sign-in in another tab
  // writes the mark: this tab restores the session quietly, so it never shows one account while the cookie
  // belongs to another.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.storageArea !== localStorage || (e.key !== null && e.key !== SESSION_MARK)) return
      if (!hasSessionMark()) {
        setAccessToken(null); setUser(null); setSessionExpired(false); setSignedOut(true)
        return
      }
      authService.restoreSession().then(result => {
        if (!result.success || !result.user) return
        const u = result.user
        setUser(current => (current && current.id === u.id.toString() && current.role === u.role ? current : toUser(u)))
      }, error => {
        // A refused session is handled by the API client on the next request; only the cause is logged here
        console.error('Session check after a change in another tab failed:', error)
      })
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const login = async (email: string, password: string): Promise<void> => {
    try {
      const result = await authService.login({ email, password })
      
      if (result.success && result.user && result.token) {
        const userData: User = {
          id: result.user.id.toString(),
          email: result.user.email,
          name: result.user.name,
          role: result.user.role,
          address: result.user.address,
          addressVerified: result.user.addressVerified === true,
          isAuthenticated: true
        }

        setUser(userData)
        setServerUnavailable(false)
        setSessionExpired(false)
        setSignedOut(false)
        // The refresh token came as the HttpOnly cookie; the access token stays in memory
        setAccessToken(result.token)
        markSession()
      } else {
        throw new Error(result.error || 'Login failed')
      }
    } catch (error) {
      console.error('Login error:', error)
      throw error
    }
  }

  const register = async (email: string, name: string, password: string, role: string): Promise<void> => {
    try {
      const result = await authService.register({ email, name, password, role })
      
      if (result.success && result.user && result.token) {
        const userData: User = {
          id: result.user.id.toString(),
          email: result.user.email,
          name: result.user.name,
          role: result.user.role,
          address: result.user.address,
          addressVerified: result.user.addressVerified === true,
          isAuthenticated: true
        }

        setUser(userData)
        setServerUnavailable(false)
        setSessionExpired(false)
        setSignedOut(false)
        // The refresh token came as the HttpOnly cookie; the access token stays in memory
        setAccessToken(result.token)
        markSession()
      } else {
        throw new Error(result.error || 'Registration failed')
      }
    } catch (error) {
      console.error('Registration error:', error)
      throw error
    }
  }

  const updateUserAddress = async (address: string, nonce: string, signature: string): Promise<void> => {
    if (!user) {
      throw new Error('User not authenticated')
    }

    try {
      const result = await authService.updateAddress(address, nonce, signature)
      
      if (result.success && result.user) {
        const updatedUser = {
          ...user,
          address: result.user.address,
          addressVerified: result.user.addressVerified === true
        }
        setUser(updatedUser)
      } else {
        throw new Error(result.error || 'Failed to update address')
      }
    } catch (error) {
      console.error('Error updating user address:', error)
      throw error
    }
  }

  const updateUserName = useCallback((name: string): void => {
    setUser(u => (u ? { ...u, name } : u))
  }, [])

  const logout = (): void => {
    // The server revokes the session (refresh family and its access tokens) and clears the cookie. The local
    // sign-out happens either way; a failure is logged with its cause, and the session it may have left on
    // the server still ends when its refresh token expires.
    authService.logout().catch(error => { console.error('Sign-out on the server failed:', error) })
    setUser(null)
    setServerUnavailable(false)
    setSessionExpired(false)
    setSignedOut(true)
    clearSession()
  }

  const hasRole = (role: string): boolean => {
    return user?.role === role
  }

  const hasAnyRole = (roles: string[]): boolean => {
    return user ? roles.includes(user.role) : false
  }

  const value: AuthContextType = {
    user,
    login,
    register,
    updateUserAddress,
    updateUserName,
    logout,
    isAuthenticated: !!user?.isAuthenticated,
    isLoading,
    hasRole,
    hasAnyRole,
    serverUnavailable,
    retryAuth: verifySession,
    sessionExpired,
    signedOut
  }

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}
