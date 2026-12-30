import { expect, test, type Page } from '@playwright/test'
import { emptyAppState } from '../../src/lib/storage.js'

const origin = 'http://127.0.0.1:49174'
const FIXED_NOW = Date.parse('2026-11-14T10:00:00+01:00')

const openHistoryApp = async (page: Page, onlyOneRecent = false): Promise<void> => {
	const state = emptyAppState()
	state.onboardedAt = FIXED_NOW
	state.routes = (onlyOneRecent ? [['Hamburg Hbf', 'K\u00f6ln Hbf']] : [
		['Berlin Hbf', 'M\u00fcnchen Hbf'], ['Hamburg Hbf', 'K\u00f6ln Hbf'], ['Leipzig Hbf', 'Frankfurt Hbf'],
	]).map(([from, to], index) => ({
		id: `history-route-${index}`,
		origin: { id: `from-${index}`, extId: '', name: from },
		destination: { id: `to-${index}`, extId: '', name: to },
		lastUsedAt: FIXED_NOW - index * 60_000,
		pinned: !onlyOneRecent && index === 0,
	}))
	await page.clock.install({ time: FIXED_NOW })
	await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort('blockedbyclient'))
	await page.addInitScript(({ appState }) => {
		if (sessionStorage.getItem('history-fixture')) return
		localStorage.clear()
		localStorage.setItem('bahnsparer.state', JSON.stringify(appState))
		localStorage.setItem('bahnsparer.watches', '[]')
		localStorage.setItem('bahnsparer.journeys', '[]')
		localStorage.setItem('bahnsparer.theme', 'light')
		sessionStorage.setItem('history-fixture', 'true')
	}, { appState: state })
	await page.goto(origin)
	await expect(page.getByRole('tab', { name: 'Suche', exact: true })).toHaveAttribute('aria-selected', 'true')
}

test('history removal persists, undo restores it, and clearing preserves pinned routes', async ({ page }) => {
	await openHistoryApp(page)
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
	await expect(page.getByRole('group', { name: 'Favorisierte Strecken' })).toContainText('Berlin Hbf')
	await page.getByRole('button', { name: 'R\u00fcckg\u00e4ngig', exact: true }).click()
	await expect(page.getByRole('group', { name: 'Zuletzt gesuchte Strecken' })).toContainText('Leipzig Hbf')
	await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('bahnsparer.state') ?? '{}').routes?.length)).toBe(2)
	await page.reload()
	await expect(page.getByRole('group', { name: 'Zuletzt gesuchte Strecken' })).toContainText('Leipzig Hbf')
})

test('starring a recent search hides the onboarding hint and persists the favourite across reloads', async ({ page }) => {
	await openHistoryApp(page, true)
	await expect(page.getByText('Tippe den Stern, um Strecken als Favoriten zu speichern.')).toBeVisible()
	const star = page.getByRole('button', { name: 'Hamburg Hbf nach K\u00f6ln Hbf als Favorit speichern' })
	await expect(star).toHaveAttribute('aria-pressed', 'false')
	await star.click()

	await expect(page.getByText('Tippe den Stern, um Strecken als Favoriten zu speichern.')).toHaveCount(0)
	await expect(page.getByRole('group', { name: 'Favorisierte Strecken' })).toContainText('Hamburg Hbf')
	await expect(page.getByRole('button', { name: 'Hamburg Hbf nach K\u00f6ln Hbf aus Favoriten entfernen' }))
		.toHaveAttribute('aria-pressed', 'true')
	await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('bahnsparer.state') ?? '{}').routes?.some((route: { origin: { name: string }, pinned: boolean }) => route.origin.name === 'Hamburg Hbf' && route.pinned))).toBe(true)
	await page.reload()
	await expect(page.getByRole('group', { name: 'Favorisierte Strecken' })).toContainText('Hamburg Hbf')
})

test('saving a currently entered route directly from Suche creates a persistent favourite', async ({ page }) => {
	await openHistoryApp(page, true)
	await page.getByRole('button', { name: 'Hamburg Hbf \u2192 K\u00f6ln Hbf', exact: true }).click()
	await expect(page.locator('button.route-favorite-action')).toBeVisible()
	await page.locator('button.route-favorite-action').click()

	await expect(page.locator('button.route-favorite-action')).toHaveCount(0)
	await expect(page.getByRole('group', { name: 'Favorisierte Strecken' })).toContainText('Hamburg Hbf')
	await expect(page.getByRole('button', { name: 'Hamburg Hbf nach K\u00f6ln Hbf aus Favoriten entfernen' })).toBeFocused()
	await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('bahnsparer.state') ?? '{}').routes?.some((route: { origin: { name: string }, pinned: boolean }) => route.origin.name === 'Hamburg Hbf' && route.pinned))).toBe(true)
	await page.reload()
	await expect(page.getByRole('group', { name: 'Favorisierte Strecken' })).toContainText('Hamburg Hbf')
})

test('deleting the only recent search leaves a usable empty state and restores keyboard focus', async ({ page }) => {
	await openHistoryApp(page, true)
	await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click()
	const sheet = page.getByRole('dialog', { name: 'Letzte Suchen', exact: true })
	await sheet.getByRole('button', { name: /entfernen$/ }).click()
	await expect(sheet.getByText('Keine letzten Suchen.', { exact: true })).toBeVisible()
	await sheet.getByRole('button', { name: 'Fertig', exact: true }).click()
	await expect(page.getByRole('combobox').first()).toBeFocused()
	await page.getByRole('button', { name: 'R\u00fcckg\u00e4ngig', exact: true }).click()
	await expect(page.getByRole('button', { name: 'Bearbeiten', exact: true })).toBeFocused()
})
