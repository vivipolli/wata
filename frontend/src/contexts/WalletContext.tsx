import React, { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react'
import { useAccount, useSignMessage } from 'wagmi'
import { useAuth } from './AuthContext'
import { authService } from '../services/auth'
import { classificarErroVinculo, statusEndereco, vinculoEmCurso, type EstadoVinculo, type StatusEndereco } from './walletLink'

// Wallet state shared by the v2 screens. Connection, network and signing live in the wallet (wagmi);
// this context only relates the connected wallet to the account and links it on an explicit action.
interface WalletContextType {
  // Address of the wallet connected right now, straight from wagmi
  connectedAddress: string | undefined
  // How the connected wallet relates to the address stored on the account
  addressStatus: StatusEndereco
  // Progress of the explicit "link wallet to account" action
  linkState: EstadoVinculo
  // Links the connected wallet to the account with a signed challenge; only on an explicit user action
  linkWalletToAccount: () => Promise<void>
}

const WalletContext = createContext<WalletContextType | undefined>(undefined)

export const WalletProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { address, isConnected } = useAccount()
  const { user, updateUserAddress } = useAuth()

  // Linking the wallet to the account: never automatic. The backend issues a one-time message, the
  // user signs it exactly as returned in the wallet (no key ever leaves it), and the backend checks
  // the signature. A ref guards against double clicks, so one action makes one attempt.
  const { signMessageAsync } = useSignMessage()
  const [linkState, setLinkState] = useState<EstadoVinculo>({ tipo: 'ocioso' })
  const linking = useRef(false)
  const addressStatus = statusEndereco(user?.address, isConnected ? address : null)

  const linkWalletToAccount = async (): Promise<void> => {
    if (linking.current || !user || !isConnected || !address) return
    linking.current = true
    try {
      setLinkState({ tipo: 'preparando' })
      const challenge = await authService.requestAddressChallenge()
      setLinkState({ tipo: 'assinando' })
      const signature = await signMessageAsync({ message: challenge.message })
      setLinkState({ tipo: 'enviando' })
      await updateUserAddress(address, challenge.nonce, signature)
      setLinkState({ tipo: 'vinculado' })
    } catch (err) {
      console.error('Linking the wallet to the account failed:', err)
      setLinkState({ tipo: 'erro', codigo: classificarErroVinculo(err) })
    } finally {
      linking.current = false
    }
  }

  // A different wallet or account starts from a clean state.
  useEffect(() => { if (!vinculoEmCurso(linkState)) setLinkState({ tipo: 'ocioso' }) }, [address, user?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const value: WalletContextType = {
    connectedAddress: isConnected ? address : undefined,
    addressStatus,
    linkState,
    linkWalletToAccount
  }

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>
}

export const useWallet = (): WalletContextType => {
  const context = useContext(WalletContext)
  if (context === undefined) {
    throw new Error('useWallet must be used within a WalletProvider')
  }
  return context
}
