import './lib/runtime-fallbacks.js'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.js'
import { installNativeTextScale } from './lib/native-text.js'
import { startThemeSync } from './lib/theme.js'
import './styles.css'

installNativeTextScale()

if (import.meta.env.DEV) {
	const qaTitle = new URLSearchParams(globalThis.location.search).get('qaTitle')
	if (qaTitle) {
		document.title = qaTitle
	}
}

const container = document.getElementById('root')
if (!container) {
	throw new Error('#root missing')
}

// The inline head script prevents a first-paint flash, but it cannot reach the
// native status bar. Apply the same preference once the Capacitor bridge exists,
// before the initial tab renders; otherwise native chrome only updates after the
// user happens to open Settings and mounts ThemeToggle.
//
// It also starts following the device from here rather than from that screen -
// a subscription that only exists while Profil is open is a subscription that
// is off for the whole rest of the app.
startThemeSync()

createRoot(container).render(
	<StrictMode>
		<App />
	</StrictMode>,
)
