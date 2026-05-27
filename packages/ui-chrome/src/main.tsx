import React from 'react'
import { createRoot } from 'react-dom/client'
import './styles/reset.css'
import { App } from './App'
import { PopoverApp } from './PopoverApp'

// Same chrome-extension URL serves both the main chrome (App) and the
// floating bubble popover (PopoverApp). Main process loads the URL with
// `?mode=popover` for the popover window.
const mode = new URLSearchParams(location.search).get('mode')
const container = document.getElementById('root')!
const RootComponent = mode === 'popover' ? PopoverApp : App

if (mode === 'popover') {
  // Popover window is a solid surface-colored frameless BrowserWindow;
  // the OS draws the drop shadow. Match the body to the surface tone
  // so the card extends edge-to-edge with no perimeter artifacts.
  document.documentElement.style.background = '#141422'
  document.body.style.background = '#141422'
}

createRoot(container).render(
  <React.StrictMode>
    <RootComponent />
  </React.StrictMode>,
)
