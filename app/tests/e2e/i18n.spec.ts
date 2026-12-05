import { expect, test } from '@playwright/test'

const FIXED_NOW = new Date('2026-08-18T08:00:00.000Z').getTime()

test.beforeEach(async ({ page }) => {
	await page.clock.setFixedTime(FIXED_NOW)
	await page.addInitScript(now => {
		if (sessionStorage.getItem('bahnsparer.e2e.i18n-seeded') === 'true') return
		localStorage.clear()
		localStorage.setItem('bahnsparer.state', JSON.stringify({ onboardedAt: now }))
		localStorage.setItem('bahnsparer.watches', '[]')
		localStorage.setItem('bahnsparer.journeys', '[]')
		sessionStorage.setItem('bahnsparer.e2e.i18n-seeded', 'true')
	}, FIXED_NOW)
})

test('the language setting translates the whole app and survives reload', async ({ page }) => {
	await page.goto(`http://127.0.0.1:${process.env.BAHNSPARER_E2E_PORT ?? 49174}/`)
	await expect(page.getByRole('tab', { name: 'Suche' })).toHaveAttribute('aria-selected', 'true')

	await page.getByRole('tab', { name: 'Profil' }).click()
	await page.getByRole('button', { name: /^Sprache/ }).click()
	await page.getByRole('button', { name: 'English' }).click()

	await expect(page.locator('html')).toHaveAttribute('lang', 'en')
	await expect(page.getByRole('tab', { name: 'Search' })).toBeVisible()
	await expect(page.getByRole('tab', { name: 'Prices' })).toBeVisible()
	await expect(page.getByRole('tab', { name: 'Journeys' })).toBeVisible()
	await expect(page.getByRole('tab', { name: 'Profile' })).toBeVisible()

	await page.getByRole('button', { name: 'Done' }).click()
	await page.getByRole('tab', { name: 'Prices' }).click()
	await expect(page.getByRole('heading', { name: 'Price alerts' })).toBeVisible()
	await page.getByRole('tab', { name: 'Journeys' }).click()
	await expect(page.getByRole('heading', { name: 'Journeys' })).toBeVisible()
	await page.getByRole('tab', { name: 'Search' }).click()
	await expect(page.getByRole('button', { name: 'Fixed date' })).toBeVisible()

	await expect.poll(async () => page.evaluate(() => {
		const stored = JSON.parse(localStorage.getItem('bahnsparer.state') ?? '{}') as {
			settings?: { language?: string }
		}
		return stored.settings?.language
	})).toBe('en')
	await page.reload()
	await expect(page.locator('html')).toHaveAttribute('lang', 'en')
	await expect(page.getByRole('tab', { name: 'Search' })).toHaveAttribute('aria-selected', 'true')
})
