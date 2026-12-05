import { defineConfig, devices } from '@playwright/test'
const visualPort = Number(process.env.BAHNSPARER_VISUAL_PORT ?? 49173)

export default defineConfig({
	testDir: './tests/visual',
	outputDir: '../tmp/playwright/app-results',
	snapshotPathTemplate: '{testDir}/__screenshots__/{testFilePath}/{arg}-{projectName}{snapshotSuffix}{ext}',
	fullyParallel: false,
	workers: 1,
	retries: process.env.CI ? 1 : 0,
	reporter: process.env.CI ? 'github' : 'list',
	expect: {
		toHaveScreenshot: {
			animations: 'disabled',
			caret: 'hide',
			maxDiffPixelRatio: 0.001,
		},
	},
	use: {
		browserName: 'chromium',
		locale: 'de-DE',
		timezoneId: 'Europe/Berlin',
		screenshot: 'only-on-failure',
		trace: 'retain-on-failure',
	},
	webServer: {
		command: `npm run dev -- --host 127.0.0.1 --port ${visualPort} --strictPort`,
		url: `http://127.0.0.1:${visualPort}`,
		reuseExistingServer: false,
		stdout: 'pipe',
		stderr: 'pipe',
	},
	projects: [
		{
			name: 'phone-light',
			use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, colorScheme: 'light' },
		},
		{
			name: 'phone-dark',
			use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, colorScheme: 'dark' },
		},
		{
			name: 'phone-large-text',
			use: { ...devices['Pixel 7'], viewport: { width: 320, height: 900 }, colorScheme: 'light' },
		},
		{
			name: 'tablet-light',
			use: { ...devices['iPad (gen 7)'], viewport: { width: 1024, height: 1366 }, colorScheme: 'light' },
		},
	],
})
