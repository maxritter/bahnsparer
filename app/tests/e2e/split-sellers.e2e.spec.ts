import { expect, test, type Page } from '@playwright/test'
import { DAY, berlin, breclav, wien, station, journey, dayFares } from './split-seller-fixture.js'

const openSearch = async (page: Page, mode: 'both' | 'mixed' | 'wrong' | 'hidden') => {
	await page.clock.install({ time: new Date('2026-09-10T08:00:00Z') })
	await page.addInitScript(mode => {
		localStorage.clear()
		localStorage.setItem('bahnsparer.state', JSON.stringify({
			onboardedAt: Date.now(), settings: { hiddenTicketSellers: mode === 'hidden' ? ['cd'] : [] },
		}))
		;(globalThis as unknown as Record<string, unknown>).__splitE2e = { mode, calls: [], opened: [] }
	}, mode)
	await page.route('**/*', async route => {
		const url = new URL(route.request().url())
		if (url.origin !== `http://127.0.0.1:${process.env.BAHNSPARER_E2E_PORT ?? 49174}`) return route.abort('blockedbyclient')
		if (url.pathname !== '/__db_relay') return route.continue()
		const target = new URL(url.searchParams.get('url') ?? 'https://invalid.test')
		let body: unknown = {}
		if (target.pathname.endsWith('/orte')) {
			body = [station((target.searchParams.get('suchbegriff') ?? '').includes('Berlin') ? berlin : wien)]
		} else if (target.pathname.endsWith('/tagesbestpreis')) body = dayFares()
		else if (target.pathname.endsWith('/fahrplan')) {
			const request = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
			const second = String(request.abfahrtsHalt ?? '').includes(breclav.extId)
			body = { verbindungen: second && mode === 'mixed' ? [journey(true)] : [] }
		}
		await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'x-upstream-status': '200' }, body: JSON.stringify(body) })
	})
	await page.route(/\/src\/lib\/seller-registry\.ts$/, route => route.fulfill({ contentType: 'text/javascript', body: `
		export * from '/src/lib/seller-registry.ts?actual';
		import { splitSellerFixture, fixtureCheckout } from '/tests/e2e/split-seller-fixture.ts';
		export const createSellerQuoteRegistry = () => ({
			providers: [splitSellerFixture], aliases: () => [], checkout: fixtureCheckout,
			rates: { rates: async () => ({ kind:'success', table: { source:'ECB',baseCurrency:'EUR',observedOn:'2026-09-10',unitsPerEuro:{EUR:1,CZK:24} } }) }
		});
	` }))
	await page.route(/\/src\/lib\/operator-registry\.ts$/, route => route.fulfill({ contentType: 'text/javascript', body: `
		export * from '/src/lib/operator-registry.ts?actual'; export const createOperators = () => [];
	` }))
	await page.route(/\/src\/lib\/reservation-provider-registry\.ts$/, route => route.fulfill({ contentType: 'text/javascript', body: `
		export * from '/src/lib/reservation-provider-registry.ts?actual';
		export const createReservationProviderRegistry = () => ({providers:[],currencyConverter:{toEuro:async()=>null}});
	` }))
	await page.goto(`http://127.0.0.1:${process.env.BAHNSPARER_E2E_PORT ?? 49174}/`)
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await page.locator('button.when-day-card').first().click()
	await page.locator(`dialog.range-calendar[open] .range-calendar-day[data-day="${DAY}"]`).click()
	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByText('Berlin Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('Wien')
	await page.getByText('Wien Hbf', { exact: true }).click()
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()
	await expect(page.getByRole('region', { name: 'Suchergebnis' })).toBeVisible()
	const selected = page.locator('li.connection').filter({ hasText: 'RJ 175' }).first()
	await expect(selected).toContainText('EC 207')
	await expect(selected).toContainText('119,99')
	await selected.getByRole('button', { name: /^(W\u00e4hlen|Gew\u00e4hlt)$/ }).click()
	await page.getByRole('button', { name: /Weiter zur/ }).click()
	await expect(page.getByRole('heading', { name: 'Sparchecks' })).toBeVisible()
}

for (const mode of ['both', 'mixed', 'wrong', 'hidden'] as const) {
	test(`selected Johannes journey checks exact seller segments: ${mode}`, async ({ page }) => {
		await openSearch(page, mode)
		const split = page.locator('.check-line').filter({ has: page.locator('.check-label', { hasText: 'Split-Tickets' }) })
		if (mode === 'wrong' || mode === 'hidden') {
			await expect(split).toContainText('kein Vorteil')
			await expect(split.getByRole('button', { name: /Bei .* buchen/ })).toHaveCount(0)
		} else {
			await expect(split.locator('.check-note')).toContainText(mode === 'both' ? '84,04' : '91,75')
			await expect(split.locator('details.check-more')).not.toHaveAttribute('open', '')
			await expect(split.getByRole('button', { name: /Bei .* buchen/ })).toHaveCount(0)
			await split.locator('summary.check-row').click()
			await expect(split.locator('.split-head')).toContainText(mode === 'both' ? '84,04' : '91,75')
			await expect(split).toContainText('1722,00 CZK')
			await expect(split.getByRole('button', { name: /Bei .* buchen: Ticket/ })).toHaveCount(mode === 'both' ? 2 : 1)
			if (mode === 'mixed') await expect(split.getByRole('link', { name: /Bei DB buchen: Ticket 2/ })).toHaveAttribute('href', /www\.bahn\.de/)
			await split.getByRole('button', { name: /Bei .* buchen: Ticket 1/ }).click()
			await expect.poll(() => page.evaluate(() => (globalThis as unknown as { __splitE2e: { opened: string[] } }).__splitE2e.opened)).toEqual(['bahnsparer-seller://open?state=part-1-3'])
		}
		const requests = await page.evaluate(() => (globalThis as unknown as { __splitE2e: { calls: unknown[] } }).__splitE2e.calls)
		expect(requests).toHaveLength(mode === 'hidden' ? 0 : mode === 'wrong' ? 2 : 3)
	})
}
