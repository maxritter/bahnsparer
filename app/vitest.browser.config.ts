import react from '@vitejs/plugin-react'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

export default defineConfig({
	plugins: [react({ jsxImportSource: '#bahnsparer-i18n' })],
	oxc: { jsx: { runtime: 'automatic', importSource: '#bahnsparer-i18n' } },
	optimizeDeps: {
		include: [
			'@capgo/capacitor-inappbrowser',
			'@capacitor/app', '@capacitor/app-launcher', '@capacitor/background-runner', '@capacitor/core',
			'@capacitor/local-notifications', '@capacitor/preferences', '@capacitor/share',
			'@testing-library/user-event',
		],
	},
	test: {
		include: ['tests/browser/**/*.test.tsx'],
		browser: {
			enabled: true,
			headless: true,
			provider: playwright({
				launchOptions: { channel: 'chrome' },
			}),
			instances: [{
				browser: 'chromium',
				viewport: { width: 320, height: 900 },
			}],
		},
	},
})
