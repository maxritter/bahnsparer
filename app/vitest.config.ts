import { defineConfig } from 'vitest/config'

export default defineConfig({
	oxc: { jsx: { runtime: 'automatic', importSource: '#bahnsparer-i18n' } },
	test: {
		environment: 'jsdom',
		globals: true,
		setupFiles: ['tests/setup.ts'],
		include: ['tests/**/*.test.{ts,tsx}'],
		exclude: ['tests/browser/**', 'tests/electron/**'],
		coverage: {
			provider: 'v8',
			include: ['src/lib/**/*.ts'],
			// The runner entry and transports are exercised on-device, not here:
			// they only exist to bridge to native APIs a test cannot stand in for.
			exclude: ['src/lib/transport.ts', 'src/lib/storage.ts', 'src/lib/notifications.ts'],
			thresholds: {
				statements: 80,
				branches: 80,
				functions: 80,
				lines: 80,
			},
		},
	},
})
