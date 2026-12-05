import { expect, test } from '@playwright/test'
import { openChristmasApp } from '../fixtures/christmas-app.js'

const origin = `http://127.0.0.1:${process.env.BAHNSPARER_E2E_PORT ?? 49174}`
const invite = 'Weihnachtsw\u00fcnsche f\u00fcr Kinder in Not \u2013 Spendenaktion ansehen'

test('campaign links directly from every primary tab, thanks through December 24 and then restores normal branding', async ({ page }) => {
	await openChristmasApp(page, origin)
	await expect(page.getByRole('progressbar', { name: 'Spendenfortschritt' })).toHaveAttribute('value', '10000')
	for (const tab of ['Suche', 'Preise', 'Fahrten', 'Profil']) {
		await page.getByRole('tab', { name: tab, exact: true }).click()
		const link = page.getByRole('link', { name: invite })
		await expect(link).toBeVisible()
		await expect(link).toHaveAttribute('href', 'https://www.betterplace.org/spenden/bahnsparer')
		await expect(link).toHaveAttribute('target', '_blank')
		await expect(page.locator('.christmas-app-sheet')).toHaveCount(0)
	}
	const target = 'https://www.betterplace.org/spenden/bahnsparer'
	await page.context().route(target, route => route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Weihnachtsw\u00fcnsche f\u00fcr Kinder in Not</h1>' }))
	await page.getByRole('link', { name: invite }).focus()
	const opened = page.waitForEvent('popup')
	await page.keyboard.press('Enter')
	const donationPage = await opened
	await expect(donationPage).toHaveURL(target)
	await expect(donationPage.getByRole('heading', { level: 1 })).toContainText('Kinder in Not')
	await donationPage.close()
	await page.clock.setFixedTime(new Date('2026-12-16T00:00:00+01:00'))
	await page.reload()
	await expect(page.getByRole('link', { name: invite })).toHaveCount(0)
	await expect(page.locator('.christmas-app-thanks')).toContainText('100')
	await expect(page.locator('.christmas-app-greeting')).toContainText('Familie und Freunden')
	await page.clock.setFixedTime(new Date('2026-12-25T00:00:00+01:00'))
	await page.clock.runFor(60_000)
	await expect(page.locator('.christmas-app-logo')).toHaveCount(0)
	await expect(page.locator('.christmas-app-greeting')).toHaveCount(0)
	await expect(page.locator('.masthead .wordmark')).toContainText('Bahnsparer')
})

test('live totals adopt a raised goal and retain cached donations offline', async ({ page }) => {
	await openChristmasApp(page, origin)
	const bar = page.getByRole('progressbar', { name: 'Spendenfortschritt' })
	await expect(bar).toHaveAttribute('max', '1000000')
	await page.route('https://api.betterplace.org/de/api_v4/fundraising_events/58225.json', route => route.fulfill({
		json: { id: 58225, donated_amount_in_cents: 250_000, requested_amount_in_cents: 2_000_000 }
	}))
	await page.clock.runFor(5 * 60_000)
	await expect(bar).toHaveAttribute('max', '2000000')
	await expect(bar).toHaveAttribute('value', '250000')
	await expect(page.locator('.christmas-app-progress')).toContainText('20.000')
	await page.route('https://api.betterplace.org/de/api_v4/fundraising_events/58225.json', route => route.abort())
	await page.clock.runFor(5 * 60_000)
	await expect(bar).toHaveAttribute('value', '250000')
	await page.reload()
	await expect(bar).toHaveAttribute('value', '250000')
})

test('a first failed progress request never invents a donation total', async ({ page }) => {
	await openChristmasApp(page, origin)
	await page.evaluate(() => localStorage.removeItem('bahnsparer.christmas-progress.58225'))
	await page.route('https://api.betterplace.org/de/api_v4/fundraising_events/58225.json', route => route.abort())
	await page.reload()
	await expect(page.getByRole('progressbar', { name: 'Spendenfortschritt' })).toHaveCount(0)
	await expect(page.getByRole('link', { name: 'Spendenstand auf betterplace' })).toBeVisible()
	await expect(page.getByRole('link', { name: invite })).toBeVisible()
})

test('English progress preserves thousands separators and currency formatting', async ({ page }) => {
	await openChristmasApp(page, origin)
	await page.evaluate(() => {
		const state = JSON.parse(localStorage.getItem('bahnsparer.state') ?? '{}')
		state.settings = { ...state.settings, language: 'en' }
		localStorage.setItem('bahnsparer.state', JSON.stringify(state))
	})
	await page.reload()
	await expect(page.locator('html')).toHaveAttribute('lang', 'en')
	await expect(page.locator('.christmas-app-progress')).toContainText('\u20ac10,000')
	await expect(page.locator('.christmas-app-progress')).toContainText('of')
})
