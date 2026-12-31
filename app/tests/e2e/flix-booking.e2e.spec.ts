import { expect, test, type Page } from '@playwright/test'
import fares from '../fixtures/flix-db-launch.json' with { type: 'json' }

const day = '2026-12-14'
test.use({ timezoneId: 'America/New_York' })
const stations = [
	{ name: 'Berlin Hbf', extId: '8098160', lat: 52.525, lon: 13.3695 },
	{ name: 'Heidelberg Hbf', extId: '8000156', lat: 49.4038, lon: 8.6767 },
	{ name: 'Stuttgart Hbf', extId: '8000096', lat: 48.784, lon: 9.18 },
]
const localOrigin = `http://127.0.0.1:${process.env.BAHNSPARER_E2E_PORT ?? 49174}`
type Scenario = 'direct' | 'mixed'
const selectJourney = async (page: Page, scenario: Scenario, availability = { flix: true, ice: true, cancelled: false }) => {
	const destination = scenario === 'direct' ? stations[1] : stations[2]
	await page.clock.install({ time: new Date('2026-12-07T08:00:00Z') })
	await page.addInitScript(() => localStorage.setItem('bahnsparer.state', JSON.stringify({ onboardedAt: Date.now() })))
	await page.route('**/*', async route => {
		const url = new URL(route.request().url())
		const target = url.pathname === '/__db_relay' ? new URL(url.searchParams.get('url')!) : url
		if (url.origin === localOrigin && url.pathname !== '/__db_relay') return route.continue()
		let body: unknown = {}
		if (target.hostname === 'global.api.flixbus.com' && target.pathname.includes('/search/service/')) {
			body = availability.flix && target.searchParams.get('to_city_id') === '40d9068f-8646-11e6-9066-549f350fcb0c' ? fares.flix : { trips: [] }
		} else if (target.pathname.endsWith('/orte')) {
			const term = target.searchParams.get('suchbegriff') ?? ''
			body = stations.filter(s => s.name.startsWith(term)).map(s => ({ ...s, id: `A=1@O=${s.name}@L=${s.extId}@` }))
		} else if (target.pathname.endsWith('/tagesbestpreis')) {
			const selected = fares.db[scenario]
			const ordinary = { ...selected, ctxRecon: 'ordinary', verbindungsAbschnitte: selected.verbindungsAbschnitte.map(s => ({
				...s, verkehrsmittel: { ...s.verkehrsmittel, name: 'ICE 999', nummer: '999', produktGattung: 'ICE', kategorie: 'ICE', zugattribute: [] },
			})) }
			body = { intervalle: [{ ab: day+'T12:00:00', bis: day+'T16:00:00', preis: {betrag: 89}, bestpreis: true, teilpreis: false,
				verbindungen: [{ klasse: 'KLASSE_2', verbindung: selected }, { klasse: 'KLASSE_2', abPreis: {betrag:89}, teilpreis:false, verbindung: ordinary }] }] }
		} else if (target.pathname.endsWith('/fahrplan')) {
			const request = route.request().postDataJSON()
			body = { verbindungen: [String(request.abfahrtsHalt).includes('8000156') ? fares.db.ice : fares.db[scenario]] }
		} else if (target.pathname.endsWith('/recon')) {
			const key = route.request().postDataJSON().ctxRecon
			const fresh = key === 'ice' && availability.cancelled
				? { ...fares.db.ice, verbindungsAbschnitte: fares.db.ice.verbindungsAbschnitte.map(s => ({ ...s, originCancelled: true })) }
				: fares.db[key as keyof typeof fares.db]
			body = { verbindungen: key === 'ordinary' || (key === 'ice' && !availability.ice)
				? [] : [fresh].filter(Boolean) }
		}
		return route.fulfill({ json:body, headers: { 'access-control-allow-origin':'*', 'x-upstream-status':'200' } })
	})
	await page.route('**/src/data/delays.json*', route => route.fulfill({
		contentType: 'text/javascript',
		body: 'export default ' + JSON.stringify({
			von: '2026-01', bis: '2026-11', quelle: 'DB Timetables', lizenz: 'CC BY 4.0',
			minBeobachtungen: 30, puenktlichUnterMinuten: 6, zuege: {}, basis: {},
			felder: ['ankunftPuenktlich', 'ankunftP90', 'ankunftMedian', 'abfahrtPuenktlich', 'ausfall', 'beobachtungen'],
			nahverkehr: { '8000156': '28.a.2.29.3.2666' },
		}),
	}))
	await page.goto(localOrigin)
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await page.locator('button.when-day-card').first().click()
	await page.locator(`dialog.range-calendar[open] [data-day="${day}"]`).click()
	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByText('Berlin Hbf', {exact:true}).click()
	await page.getByLabel('Zielbahnhof').fill(destination.name.split(' ')[0])
	await page.getByText(destination.name, {exact:true}).click()
	await page.getByRole('button',{name:'Verbindungen am Reisetag zeigen'}).click()
	const selected = page.locator('li.connection').filter({ hasText: 'FLX 1237' })
	await expect(selected).toHaveCount(1)
	if (scenario === 'direct') {
		await expect(selected).toContainText('43,38')
		await expect(selected.locator('.connection-clock')).toHaveText(/13:52.*18:57/)
		await expect(selected.locator('.arrival-compact-summary')).toContainText('Nahverkehr kam hier meist p\u00fcnktlich an')
		await selected.getByRole('button', { name: 'Details anzeigen' }).click()
		await expect(selected.locator('.arrival-clocks strong')).toHaveText(['18:59', '19:10'])
	}
	await selected.getByRole('button', { name: /^(W\u00e4hlen|Gew\u00e4hlt)$/ }).click()
	await page.getByRole('button', { name: /Weiter zur/ }).click()
	return page.getByRole('region', {name:'Preise und Buchung',exact:true})
}

for (const missing of ['flix', 'ice', 'cancelled'] as const) {
	test(`withhold both separate actions when the ${missing} ticket disappears`, async ({ page }) => {
		const availability = { flix: true, ice: true, cancelled: false }
		const panel = await selectJourney(page, 'mixed', availability)
		const action = panel.getByRole('link', { name: 'Bei Flix zur Auswahl' })
		await expect(action).toBeVisible()
		if (missing === 'cancelled') availability.cancelled = true
		else availability[missing] = false
		await panel.getByRole('button', { name: 'Preise aktualisieren' }).click()
		await expect(panel).toContainText('Kein best\u00e4tigter Preis')
		await expect(action).toHaveCount(0)
		await expect(panel.getByRole('link', { name: 'Zug bei DB ausw\u00e4hlen' })).toHaveCount(0)
		await expect(panel.getByRole('link', { name: 'Bei DB pr\u00fcfen' })).toBeVisible()
	})
}

for (const scenario of ['direct','mixed'] as const) {
	test(`FlixTrain selection and official seller handoff: ${scenario}`, async ({page}) => {
		const panel = await selectJourney(page, scenario)
		await expect(panel).toContainText(scenario === 'direct' ? '43,38' : '61,37')
		const link = panel.getByRole('link', {name:'Bei Flix zur Auswahl'})
		await expect(link).toHaveAttribute('href', /shop\.flixbus\.de.*departureStop=.*arrivalStop=/)
		await expect(panel.getByRole('link',{name:'Bei DB pr\u00fcfen'})).toHaveAttribute('href', /www\.bahn\.de/)
		if (scenario === 'mixed') {
			await expect(panel).toContainText('16 Minuten zum Umsteigen in Heidelberg Hbf')
			await expect(panel.getByRole('link',{name:'Zug bei DB ausw\u00e4hlen'})).toHaveAttribute('href',/8000156/)
		}
		await panel.getByRole('button',{name:'Preise aktualisieren'}).click()
		await expect(link).toBeVisible()
	})
}
