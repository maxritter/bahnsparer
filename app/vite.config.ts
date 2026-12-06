import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { dbRelay } from './vite.config.db-relay.js'

// The only way to look inside an iOS WebView. WKWebView has no CDP, so the
// `webview-devtools-ios` MCP server bridges with chii instead - which works by
// the PAGE loading a script from the server, not by the server attaching to the
// page. See `bahnsparer-mobile-tooling.md`.
//
// ⛔ `apply: 'serve'` AND the env gate, both. `apply: 'serve'` keeps the tag out
// of `vite build`, so it can never reach a release; the env gate keeps an
// ordinary `npm run dev` from depending on a bridge that is usually not running,
// which would otherwise cost every dev run a 500 KB 404.
//
//   WEBVIEW_DEVTOOLS=1 npm run dev -- --host
//
// The host is resolved by the WEBVIEW, not by vite: on the iOS simulator
// 127.0.0.1 is already this machine, but a real device needs the LAN IP and the
// server started with --host=0.0.0.0.
const webviewDevtools = (): Plugin => ({
	name: 'webview-devtools-target',
	apply: 'serve',
	transformIndexHtml: () => process.env.WEBVIEW_DEVTOOLS
		? [{
			tag: 'script',
			attrs: { src: `http://${process.env.WEBVIEW_DEVTOOLS_HOST ?? '127.0.0.1'}:9333/target.js` },
			injectTo: 'head-prepend' as const,
		}]
		: [],
})

export default defineConfig({
	plugins: [react({ jsxImportSource: '#bahnsparer-i18n' }), dbRelay(), webviewDevtools()],
	build: {
		outDir: 'dist',
		minify: 'oxc',
		sourcemap: false,
		// The lazily loaded delay table has its own measured 700 KB ceiling in
		// scripts/build-delay-table.py (raised from 600 KB on 2026-12-05 for
		// eleven months of trains). Keep Vite's warning aligned with that
		// contract; the chunk is cached and never delays initial startup.
		chunkSizeWarningLimit: 700,
	},
})
