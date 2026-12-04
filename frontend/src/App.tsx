import { lazy, Suspense, useEffect } from 'react'
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider } from './contexts/AuthContext'
import { WalletProvider } from './contexts/WalletContext'
import { WagmiProviderWrapper } from './providers/WagmiProvider'
import { papelDoCaminho } from './v2/demo/caminho'
import { SITE, SO_DEMO } from './config/ambiente'

// The app is the v2 layer only; it loads on demand behind the session and wallet providers.
// The component library is a design tool for the dev server: the production build replaces DEV with
// false, drops this import and ships no gallery (scripts/check-bundle.mjs fails the build otherwise).
const GaleriaV2 = import.meta.env.DEV ? lazy(() => import('./v2/GaleriaV2')) : null
const AppV2 = lazy(() => import('./v2/AppV2'))
// Demo page (/demo/produtor, /demo/financiador, /demo/comite): the same screens on illustrative data, with no
// backend, wallet or network. It is chosen before the real providers mount, so their session check, wallet
// connector and API calls never start on that page.
const DemoApp = lazy(() => import('./v2/demo/DemoApp'))

function VoltarAoSite(): null {
  useEffect(() => { window.location.replace(SITE) }, [])
  return null
}

function App(): React.JSX.Element {
  const papelDemo = papelDoCaminho(window.location.pathname)
  if (papelDemo) return <Suspense fallback={null}><DemoApp papel={papelDemo} /></Suspense>
  // Demo-only build (GitHub Pages): there is no sign-in and no backend. Any other address goes back to the site.
  if (SO_DEMO) return <VoltarAoSite />
  return (
    <Router>
      <WagmiProviderWrapper>
        <AuthProvider>
          <WalletProvider>
            <Routes>
              {GaleriaV2 && <Route path="/v2/galeria" element={<Suspense fallback={null}><GaleriaV2 /></Suspense>} />}
              <Route path="/v2/*" element={<Suspense fallback={null}><AppV2 /></Suspense>} />
              {/* Every other address lands on the v2 app; its gate sends signed-out users to /v2/entrar. */}
              <Route path="*" element={<Navigate to="/v2" replace />} />
            </Routes>
          </WalletProvider>
        </AuthProvider>
      </WagmiProviderWrapper>
    </Router>
  )
}

export default App
