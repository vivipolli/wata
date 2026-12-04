import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { BASE, SO_DEMO } from './config/ambiente'
import { restaurarRota } from './config/rotaPages'

// Demo-only build on GitHub Pages: an address opened directly arrives as <base>?rota=..., restored here
if (SO_DEMO) restaurarRota(BASE, window.location, url => window.history.replaceState(null, '', url))

const rootElement = document.getElementById('root')
if (!rootElement) {
  throw new Error('Root element not found')
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
