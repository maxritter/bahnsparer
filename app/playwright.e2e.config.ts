import { defineConfig, devices } from '@playwright/test'
const testPort = Number(process.env.BAHNSPARER_E2E_PORT ?? 49174)

export default defineConfig({
	testDir: './tests/e2e',
	outputDir: '../tmp/playwright/app-e2e-results',
	fullyParallel: false,
	workers: 1,
	retries: process.env.CI ? 1 : 0,
	reporter: process.env.CI ? 'github' : 'list',
	use: {
		browserName: 'chromium',
		locale: 'de-DE',
		timezoneId: 'Europe/Berlin',
		serviceWorkers: 'block',
		screenshot: 'only-on-failure',
		trace: 'retain-on-failure',
	},
	webServer: {
		command: `npm run dev -- --host 127.0.0.1 --port ${testPort} --strictPort`,
		url: `http://127.0.0.1:${testPort}`,
		reuseExistingServer: false,
		stdout: 'pipe',
		stderr: 'pipe',
	},
	projects: [
		{
			name: 'phone',
			use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, colorScheme: 'light' },
		},
		{
			name: 'tablet',
			use: { ...devices['iPad (gen 7)'], viewport: { width: 1024, height: 1366 }, colorScheme: 'light' },
		},
	],
})
