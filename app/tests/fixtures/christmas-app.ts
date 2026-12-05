import { expect, type Page } from '@playwright/test'
import { emptyAppState } from '../../src/lib/storage.js'

export const CHRISTMAS_NOW = Date.parse('2026-11-14T10:00:00+01:00')

export const openChristmasApp = async (page: Page, origin: string, dark = false, onlyOneRecent = false): Promise<void> => {
	const state = emptyAppState()
	state.onboardedAt = CHRISTMAS_NOW
	state.routes = (onlyOneRecent ? [['Hamburg Hbf', 'K\u00f6ln Hbf']] : [
		['Berlin Hbf', 'M\u00fcnchen Hbf'], ['Hamburg Hbf', 'K\u00f6ln Hbf'], ['Leipzig Hbf', 'Frankfurt Hbf'],
	]).map(([from, to], index) => ({
		id: `christmas-route-${index}`,
		origin: { id: `from-${index}`, extId: '', name: from },
		destination: { id: `to-${index}`, extId: '', name: to },
		lastUsedAt: CHRISTMAS_NOW - index * 60_000,
		pinned: !onlyOneRecent && index === 0,
	}))
	await page.clock.install({ time: CHRISTMAS_NOW })
	await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort('blockedbyclient'))
	await page.route('https://api.betterplace.org/de/api_v4/fundraising_events/58225.json', route => route.fulfill({
		json: { id: 58225, donated_amount_in_cents: 10_000, requested_amount_in_cents: 1_000_000 }
	}))
	await page.addInitScript(({ appState, darkMode }) => {
		if (sessionStorage.getItem('christmas-fixture')) return
		localStorage.clear()
		localStorage.setItem('bahnsparer.state', JSON.stringify(appState))
		localStorage.setItem('bahnsparer.watches', '[]')
		localStorage.setItem('bahnsparer.journeys', '[]')
		localStorage.setItem('bahnsparer.theme', darkMode ? 'dark' : 'light')
		sessionStorage.setItem('christmas-fixture', 'true')
	}, { appState: state, darkMode: dark })
	await page.goto(origin)
	await expect(page.getByRole('tab', { name: 'Suche', exact: true })).toHaveAttribute('aria-selected', 'true')
}
