import { expect, test } from '@playwright/test'
import { CHRISTMAS_CAMPAIGN_HIDDEN_KEY, CHRISTMAS_CAMPAIGN_PAGE } from '../../src/lib/christmas-campaign.js'
import { openChristmasApp } from '../fixtures/christmas-app.js'

const origin = `http://127.0.0.1:${process.env.BAHNSPARER_E2E_PORT ?? 49174}`
const invite = 'Weihnachtsw\u00fcnsche f\u00fcr Kinder in Not \u2013 Spendenaktion ansehen'
const cardTitle = 'Weihnachts\u00adw\u00fcnsche f\u00fcr Kinder in Not'
const supportTitle = 'Bahnsparer unterst\u00fctzen'

test('campaign never auto-opens, exposes Infos and permanent opt-out, thanks through December 24 and restores normal branding', async ({ page }) => {
	await openChristmasApp(page, origin)
	const card = page.getByRole('dialog', { name: cardTitle })
	await expect(card).toHaveCount(0)
	await expect(page.getByRole('progressbar', { name: 'Spendenfortschritt' })).toHaveCount(0)
	await expect(page.locator('.christmas-app-progress')).toContainText('935')
	await expect(page.locator('.christmas-app-progress')).not.toContainText('10.000')

	for (const tab of ['Suche', 'Preise', 'Fahrten', 'Profil']) {
		await page.getByRole('tab', { name: tab, exact: true }).click()
		const link = page.getByRole('link', { name: invite })
		await expect(link).toBeVisible()
		await expect(link).toHaveAttribute('href', 'https://www.betterplace.org/spenden/bahnsparer')
		await expect(link).toHaveAttribute('target', '_blank')
		await expect(page.getByRole('button', { name: 'Infos zur Weihnachtsaktion' })).toBeVisible()
		await expect(page.getByRole('button', { name: 'Weihnachtsaktion dauerhaft ausblenden' })).toBeVisible()
	}

	const headerInfos = page.getByRole('button', { name: 'Infos zur Weihnachtsaktion' })
	await headerInfos.click()
	await expect(card).toBeVisible()
	await card.getByRole('button', { name: 'Schlie\u00dfen', exact: true }).first().click()
	await expect(card).toHaveCount(0)
	await expect(headerInfos).toBeFocused()

	const profileEntry = page.getByRole('button', { name: 'Weihnachtsaktion', exact: true })
	await expect(profileEntry).toBeVisible()
	await expect(page.getByRole('heading', { name: supportTitle })).toHaveCount(0)
	await profileEntry.click()
	await expect(card).toBeVisible()
	await page.context().route(CHRISTMAS_CAMPAIGN_PAGE, route => route.fulfill({
		status: 200, contentType: 'text/html', body: '<h1>Bahnsparer Weihnachtsaktion</h1>',
	}))
	const opened = page.waitForEvent('popup')
	await card.getByRole('link', { name: /Zur Weihnachtsaktion/ }).click()
	const donationPage = await opened
	await expect(donationPage).toHaveURL(CHRISTMAS_CAMPAIGN_PAGE)
	await expect(donationPage.getByRole('heading', { level: 1 })).toContainText('Weihnachtsaktion')
	await donationPage.close()
	await expect(card).toHaveCount(0)
	await expect(profileEntry).toBeFocused()

	await page.clock.setFixedTime(new Date('2026-12-16T00:00:00+01:00'))
	await page.reload()
	await expect(page.getByRole('link', { name: invite })).toHaveCount(0)
	await expect(page.locator('.christmas-app-thanks')).toContainText('935')
	await expect(page.locator('.christmas-app-greeting')).toContainText('Familie und Freunden')
	await page.clock.setFixedTime(new Date('2026-12-25T00:00:00+01:00'))
	await page.clock.runFor(60_000)
	await expect(page.locator('.christmas-app-logo')).toHaveCount(0)
	await expect(page.locator('.christmas-app-greeting')).toHaveCount(0)
	await expect(page.locator('.masthead .wordmark')).toContainText('Bahnsparer')
})

test('permanent hide from the header removes both the header and the Profil entry across reload', async ({ page }) => {
	await openChristmasApp(page, origin)
	const hideButton = page.getByRole('button', { name: 'Weihnachtsaktion dauerhaft ausblenden' })
	await hideButton.click()
	const confirm = page.getByRole('dialog', { name: 'Weihnachtsaktion ausblenden?', exact: true })
	await expect(confirm).toBeVisible()
	await confirm.getByRole('button', { name: 'Abbrechen', exact: true }).click()
	await expect(confirm).not.toBeVisible()
	await expect(hideButton).toBeFocused()

	await hideButton.click()
	await confirm.getByRole('button', { name: 'Dauerhaft ausblenden', exact: true }).click()
	await expect(page.locator('.christmas-app-logo')).toHaveCount(0)
	await expect(page.getByRole('button', { name: 'Infos zur Weihnachtsaktion' })).toHaveCount(0)
	expect(await page.evaluate(key => localStorage.getItem(key), CHRISTMAS_CAMPAIGN_HIDDEN_KEY)).toBe('1')

	await page.getByRole('tab', { name: 'Profil', exact: true }).click()
	await expect(page.getByRole('button', { name: 'Weihnachtsaktion', exact: true })).toHaveCount(0)
	await expect(page.getByRole('heading', { name: supportTitle })).toBeVisible()

	await page.reload()
	await expect(page.locator('.christmas-app-logo')).toHaveCount(0)
	await expect(page.getByRole('dialog', { name: cardTitle })).toHaveCount(0)
})

test('permanent hide inside the full-screen campaign view hides both header and Profil entry', async ({ page }) => {
	await openChristmasApp(page, origin)
	await page.getByRole('button', { name: 'Infos zur Weihnachtsaktion' }).click()
	const card = page.getByRole('dialog', { name: cardTitle })
	await expect(card).toBeVisible()
	await card.getByRole('button', { name: 'Weihnachtsaktion dauerhaft ausblenden', exact: true }).click()
	await card.getByRole('button', { name: 'Abbrechen', exact: true }).click()
	await expect(card.getByRole('button', { name: 'Weihnachtsaktion dauerhaft ausblenden', exact: true })).toBeFocused()

	await card.getByRole('button', { name: 'Weihnachtsaktion dauerhaft ausblenden', exact: true }).click()
	await card.getByRole('button', { name: 'Dauerhaft ausblenden', exact: true }).click()
	await expect(card).toHaveCount(0)
	await expect(page.locator('.christmas-app-logo')).toHaveCount(0)
	await page.getByRole('tab', { name: 'Profil', exact: true }).click()
	await expect(page.getByRole('heading', { name: supportTitle })).toBeVisible()
})

test('live totals stay open-goal without fixed targets and retain cached donations offline', async ({ page }) => {
	await openChristmasApp(page, origin)
	await expect(page.locator('.christmas-app-progress')).toContainText('935')
	await page.route('https://api.betterplace.org/de/api_v4/fundraising_events/58225.json', route => route.fulfill({
		json: { id: 58225, donated_amount_in_cents: 250_000, requested_amount_in_cents: 2_000_000 }
	}))
	await page.clock.runFor(5 * 60_000)
	await expect(page.locator('.christmas-app-progress')).toContainText('2.500')
	await expect(page.locator('.christmas-app-progress')).not.toContainText('20.000')
	await expect(page.getByRole('progressbar', { name: 'Spendenfortschritt' })).toHaveCount(0)
	await page.route('https://api.betterplace.org/de/api_v4/fundraising_events/58225.json', route => route.abort())
	await page.clock.runFor(5 * 60_000)
	await expect(page.locator('.christmas-app-progress')).toContainText('2.500')
	await page.reload()
	await expect(page.locator('.christmas-app-progress')).toContainText('2.500')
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

test('English progress formats the open fundraising total cleanly', async ({ page }) => {
	await openChristmasApp(page, origin)
	await page.evaluate(() => {
		const state = JSON.parse(localStorage.getItem('bahnsparer.state') ?? '{}')
		state.settings = { ...state.settings, language: 'en' }
		localStorage.setItem('bahnsparer.state', JSON.stringify(state))
	})
	await page.reload()
	await expect(page.locator('html')).toHaveAttribute('lang', 'en')
	await expect(page.locator('.christmas-app-progress')).toContainText('\u20ac935')
	await expect(page.locator('.christmas-app-progress')).toContainText('raised')
	await expect(page.getByRole('button', { name: 'Christmas fundraiser info' })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Hide Christmas fundraiser permanently' })).toBeVisible()
})

test('history removal persists, undo restores it, and clearing preserves pinned routes', async ({ page }) => {
	await openChristmasApp(page, origin)
	await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click()
	const sheet = page.getByRole('dialog', { name: 'Letzte Suchen', exact: true })
	const remove = sheet.getByRole('button', { name: 'Hamburg Hbf nach K\u00f6ln Hbf entfernen' })
	await remove.click()
	await expect(remove).toHaveCount(0)
	await expect(sheet.getByRole('button', { name: 'R\u00fcckg\u00e4ngig', exact: true })).toBeFocused()
	await page.keyboard.press('Enter')
	await expect(remove).toBeVisible()
	await remove.click()
	await sheet.getByRole('button', { name: 'Fertig', exact: true }).click()
	await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('bahnsparer.state') ?? '{}').routes?.some((route: { origin: { name: string } }) => route.origin.name === 'Hamburg Hbf'))).toBe(false)
	await page.reload()
	await expect(page.getByRole('group', { name: 'Zuletzt gesuchte Strecken' }).getByRole('button', { name: /Hamburg Hbf/ })).toHaveCount(0)
	await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click()
	await sheet.getByRole('button', { name: 'Alle letzten Suchen l\u00f6schen' }).click()
	const confirm = page.getByRole('dialog', { name: 'Letzte Suchen l\u00f6schen?', exact: true })
	await confirm.getByRole('button', { name: 'Abbrechen', exact: true }).click()
	await expect(sheet.locator('.history-row')).toHaveCount(1)
	await sheet.getByRole('button', { name: 'Alle letzten Suchen l\u00f6schen' }).click()
	await confirm.getByRole('button', { name: 'Letzte Suchen l\u00f6schen', exact: true }).click()
	await expect(sheet.getByText('Keine letzten Suchen.', { exact: true })).toBeVisible()
	await sheet.getByRole('button', { name: 'Fertig', exact: true }).click()
	await expect(page.getByRole('group', { name: 'Angeheftete Strecken' })).toContainText('Berlin Hbf')
	await page.getByRole('button', { name: 'R\u00fcckg\u00e4ngig', exact: true }).click()
	await expect(page.getByRole('group', { name: 'Zuletzt gesuchte Strecken' })).toContainText('Leipzig Hbf')
	await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('bahnsparer.state') ?? '{}').routes?.length)).toBe(2)
	await page.reload()
	await expect(page.getByRole('group', { name: 'Zuletzt gesuchte Strecken' })).toContainText('Leipzig Hbf')
})

test('deleting the only recent search leaves a usable empty state and restores keyboard focus', async ({ page }) => {
	await openChristmasApp(page, origin, false, true)
	await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click()
	const sheet = page.getByRole('dialog', { name: 'Letzte Suchen', exact: true })
	await sheet.getByRole('button', { name: /entfernen$/ }).click()
	await expect(sheet.getByText('Keine letzten Suchen.', { exact: true })).toBeVisible()
	await sheet.getByRole('button', { name: 'Fertig', exact: true }).click()
	await expect(page.getByRole('combobox').first()).toBeFocused()
	await page.getByRole('button', { name: 'R\u00fcckg\u00e4ngig', exact: true }).click()
	await expect(page.getByRole('button', { name: 'Bearbeiten', exact: true })).toBeFocused()
})
