import { regionalBrowserJourney, regionalBrowserRecon, regionalBrowserDay, regionalBrowserLocations } from '../fixtures/regional/browser.js'
import { readFileSync, writeFileSync } from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { RouteEntry } from '../../src/lib/history.js'
import type { TrackedJourney } from '../../src/lib/journeys.js'
import { noFilters, type WatchConfig } from '../../src/lib/types.js'

const E2E_ORIGIN = `http://127.0.0.1:${process.env.BAHNSPARER_E2E_PORT ?? 49174}`
const FIXED_NOW = new Date('2026-08-18T08:00:00.000Z').getTime()
const FARE_FIXTURE = readFileSync(new URL('../fixtures/tagesbestpreis.json', import.meta.url), 'utf8')
const RECON_FIXTURE = readFileSync(new URL('../fixtures/recon.json', import.meta.url), 'utf8')
const FLIX_FIXTURE = readFileSync(new URL('../fixtures/flix-search-berlin-koeln.json', import.meta.url), 'utf8')
const FLIX_FIXTURE_DAY = '2026-08-22'

/** The travel day the recorded fare fixture was captured for. */
const FIXTURE_DAY = '2026-08-20'

/**
 * A recorded first-class day on a route whose first-class fare is an UPGRADE.
 *
 * Captured live from int.bahn.de on 2026-08-20, Bochum Hbf -> Muenster(Westf)Hbf
 * for 2026-09-03: three connections, every one of them 12,90 EUR in first class,
 * and nothing in the day response saying that the fare is
 * `NRWupgrade1.KlasseFahrt` and only valid alongside a second-class ticket. The
 * recon capture beside it is the only place that says so.
 */
const UPGRADE_FIXTURE = readFileSync(
	new URL('../fixtures/tagesbestpreis-first-class-upgrade.json', import.meta.url), 'utf8')
const UPGRADE_LADDER = readFileSync(
	new URL('../fixtures/recon-first-class-upgrade.json', import.meta.url), 'utf8')
const UPGRADE_FIXTURE_DAY = '2026-09-03'

const berlinToday = (): string =>
	new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date())

const addDays = (isoDay: string, days: number): string =>
	new Date(new Date(`${isoDay}T12:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10)

/**
 * A travel day the search can actually spend a request on, wherever the calendar
 * happens to stand.
 *
 * The fare fixture is pinned to one recorded day, and the fare search below has
 * to name a day DB would sell - never today, because no Sparpreis exists for
 * same-day travel, and never the past. Naming the recorded day directly worked
 * until that date arrived and then failed on the calendar rather than on the
 * code. Freezing the clock instead is not the way out either: the request pool
 * paces itself off `Date.now()`, so a frozen clock parks the second request of
 * the scan forever. So the day moves and the fixture is retimed onto it.
 */
const TRAVEL_DAY = addDays(berlinToday(), 2)
const CAMPAIGN_TEST_DAY = '2026-09-12'
const retimed = (fixture: string, recordedDay: string, day: string): string =>
	fixture.split(recordedDay).join(day)
const fareFixtureFor = (day: string): string => retimed(FARE_FIXTURE, FIXTURE_DAY, day)

/**
 * The recorded Flix day, moved onto `day` and stripped of every direct train.
 *
 * What remains are the FlixTrain + nationalexpress itineraries with one change
 * at 36,98 EUR - cheaper than any DB fare in the day fixture - so a direct-only
 * search that lets a provider's change through has one Flix badge per calendar
 * day, and a search that honours the limit has none.
 */
const flixChangesOnlyFor = (day: string): string => {
	const search = JSON.parse(retimed(FLIX_FIXTURE, FLIX_FIXTURE_DAY, day)) as {
		trips?: Array<{ results?: Record<string, { legs?: unknown[] }> }>
	}
	for (const trip of search.trips ?? []) {
		for (const [uid, result] of Object.entries(trip.results ?? {})) {
			if ((result.legs ?? []).length < 2) delete trip.results?.[uid]
		}
	}
	return JSON.stringify(search)
}

const vendoFareFixtureFor = (day: string): string => JSON.stringify({
	tagesbestPreisIntervalle: [{
		intervallAb: `${day}T05:00:00+02:00`,
		intervallBis: `${day}T10:00:00+02:00`,
		angebotsPreis: { waehrung: 'EUR', betrag: 39.99 },
		istBestpreis: true,
		istTeilpreis: false,
		verbindungen: [{
			angebote: {
				preise: {
					istTeilpreis: false,
					gesamt: { klasse: 'KLASSE_2', ab: { waehrung: 'EUR', betrag: 39.99 } },
				},
			},
			verbindung: {
				kontext: '\u00b6HKI\u00b6e2e-vendo',
				reiseDauer: 14_700,
				umstiegeAnzahl: 0,
				serviceDays: [{ planungsZeitraumEnde: '2026-12-12', regular: 't\u00e4glich' }],
				verbindungsAbschnitte: [{
					typ: 'FAHRZEUG',
					abgangsDatum: `${day}T05:36:00+02:00`,
					ankunftsDatum: `${day}T09:41:00+02:00`,
					abgangsOrt: {
						name: 'Berlin Hbf', evaNr: '8098160', locationId: 'A=1@L=8098160@',
					},
					ankunftsOrt: {
						name: 'M\u00fcnchen Hbf', evaNr: '8000261', locationId: 'A=1@L=8000261@',
					},
					produktGattung: 'ICE',
					kurztext: 'ICE',
					mitteltext: 'ICE 1501',
					zugNummer: '1501',
					richtung: 'M\u00fcnchen Hbf',
					halte: [{
						abgangsDatum: `${day}T05:36:00+02:00`,
						gleis: '2',
						ort: { name: 'Berlin Hbf', evaNr: '8098160', locationId: 'A=1@L=8098160@' },
					}, {
						ankunftsDatum: `${day}T09:41:00+02:00`,
						gleis: '12',
						ort: { name: 'M\u00fcnchen Hbf', evaNr: '8000261', locationId: 'A=1@L=8000261@' },
					}],
				}],
			},
		}],
	}],
})

const reservationReference = (day: string): string => JSON.stringify({ verbindungen: [{
	hasTeilpreis: false,
	verbindungsAbschnitte: [{
		startHalt: { extId: '8098160', abfahrt: { sollzeit: `${day}T05:36:00` } },
		zielHalt: { extId: '8000261', ankunft: { sollzeit: `${day}T09:41:00` } },
		verkehrsmittel: { produktGattung: 'ICE', kategorie: 'ICE', nummer: '1501' },
	}],
	reiseAngebote: [{
		name: 'Sitzplatzreservierung', klasse: 'KLASSE_2',
		preis: { betrag: 5.5, waehrung: 'EUR' },
		hinfahrt: { sitzplatzAngebote: [{
			reservierungVerfuegbar: true,
			verbindungAusreserviert: false,
			angebot: {
				angebotsTyp: 'RESERVIERUNGSENTGELT', buchbarkeit: 'BUCHBAR',
				angebotAbgelaufen: false, preis: { betrag: 5.5, waehrung: 'EUR' },
			},
		}] },
	}],
}] })

const cdConnectionHtml = (day: string): string => {
	const [year, month, date] = day.split('-')
	const model = {
		pageType: 0,
		list: [{
			handle: 20534715, id: 170333862,
			trains: [{
				trainNum: '1501', trainTypeAndNum: 'ICE 1501',
				from: 'Berlin Hbf', fromSR70: 8098160,
				to: 'M\u00fcnchen Hbf', toSr70: 8000261,
				depDate: `${Number(date)}.${Number(month)}.${year}`, depTime: '05:36',
				arrDate: `${Number(date)}.${Number(month)}.${year}`, arrTime: '09:41', logos: 0,
			}],
		}],
	}
	return `<input name="__RequestVerificationToken" value="list-token"><script>var model = ${JSON.stringify(model)};\r\n            var isBackNavigation = false; new ConnectionList(model);</script>`
}

const cdJourneyHtml = (): string => {
	const model = {
		onlyReservation: true,
		isBuyOnlyReservation: true,
		serviceReservation: { trainsThere: [{
			id: 0, from: 'Berlin Hbf', to: 'M\u00fcnchen Hbf',
			departure: '05:36', arrival: '09:41', train: 'ICE 1501', price: -1,
			reservationTypeIDs: [2, 4, 5, 0], reservationTypeID: 0,
			passengersCount: 1, seatPositionID: 0, seatCompartmentID: 1,
		}] },
	}
	return `<input name="__RequestVerificationToken" value="journey-token"><script>var model = ${JSON.stringify(model)};\r\n            mainForm = new AddServices.AddServicesForm(model);</script>`
}

const combinedStop = (id: string, extId: string, name: string, departure?: string, arrival?: string) => ({
	id, extId, name,
	...(departure ? { abfahrt: { sollzeit: departure } } : {}),
	...(arrival ? { ankunft: { sollzeit: arrival } } : {}),
})

const combinedSection = (
	from: { id: string, extId: string, name: string, time: string },
	to: { id: string, extId: string, name: string, time: string },
	product: 'REGIONAL' | 'ICE',
) => ({
	startHalt: {
		name: from.name, extId: from.extId, abfahrt: { sollzeit: from.time },
	},
	zielHalt: {
		name: to.name, extId: to.extId, ankunft: { sollzeit: to.time },
	},
	verkehrsmittel: {
		name: product === 'REGIONAL' ? 'RE 1' : 'ICE 1',
		nummer: '1', produktGattung: product, kategorie: product === 'REGIONAL' ? 'RE' : 'ICE',
		richtung: to.name,
	},
	halte: [
		combinedStop(from.id, from.extId, from.name, from.time),
		combinedStop(to.id, to.extId, to.name, undefined, to.time),
	],
	originCancelled: false,
	destinationCancelled: false,
})

const combinedJourney = (
	isoDay: string,
	kind: 'full' | 'regional' | 'onward',
	price: number | null,
	regionalLast = false,
) => {
	const berlin = {
		id: 'A=1@O=Berlin Hbf@L=8098160@', extId: '8098160', name: 'Berlin Hbf',
		time: `${isoDay}T08:00:00`,
	}
	const halleArrival = {
		id: 'A=1@O=Halle(Saale)Hbf@L=8010159@', extId: '8010159', name: 'Halle (Saale) Hbf',
		time: `${isoDay}T09:00:00`,
	}
	const halleDeparture = { ...halleArrival, time: `${isoDay}T09:05:00` }
	const munich = {
		id: 'A=1@O=M\u00fcnchen Hbf@L=8000261@', extId: '8000261', name: 'M\u00fcnchen Hbf',
		time: `${isoDay}T12:00:00`,
	}
	const sections = kind === 'full'
		? regionalLast
			? [
				combinedSection(berlin, halleArrival, 'ICE'),
				combinedSection(halleDeparture, munich, 'REGIONAL'),
			]
			: [
				combinedSection(berlin, halleArrival, 'REGIONAL'),
				combinedSection(halleDeparture, munich, 'ICE'),
			]
		: kind === 'regional'
			? [combinedSection(berlin, halleArrival, 'REGIONAL')]
			: [combinedSection(halleDeparture, munich, 'ICE')]
	return {
		ctxRecon: `combined-${kind}`,
		umstiegsAnzahl: Math.max(0, sections.length - 1),
		verbindungsDauerInSeconds: kind === 'full' ? 4 * 3600 : kind === 'regional' ? 3600 : 2.92 * 3600,
		hasTeilpreis: false,
		...(price === null ? {} : { angebotsPreis: { betrag: price, waehrung: 'EUR' } }),
		verbindungsAbschnitte: sections,
	}
}

const combinedBestPrice = (isoDay: string, price: number, regionalLast = false): string => JSON.stringify({
	intervalle: [{
		ab: `${isoDay}T00:00:00`, bis: `${isoDay}T23:59:59`,
		preis: { betrag: price, waehrung: 'EUR' }, bestpreis: true, teilpreis: false,
		verbindungen: [{
			abPreis: { betrag: price, waehrung: 'EUR' }, klasse: 'KLASSE_2', teilpreis: false,
			verbindung: combinedJourney(isoDay, 'full', price, regionalLast),
		}],
		nachrichten: [],
	}],
})

const combinedJourneyResponse = (
	request: Record<string, unknown>,
	isoDay: string,
	regionalLast = false,
): string => {
	const from = String(request.abfahrtsHalt ?? '')
	const to = String(request.ankunftsHalt ?? '')
	const restricted = request.nurDeutschlandTicketVerbindungen === true
	const ownsTicket = request.deutschlandTicketVorhanden === true
	const travellers = Array.isArray(request.reisende)
		? request.reisende.reduce((sum, entry) => sum + Number((entry as { anzahl?: number }).anzahl ?? 0), 0)
		: 1
	let kind: 'full' | 'regional' | 'onward' | null = null
	if (from.includes('8098160') && to.includes('8000261')) kind = 'full'
	else if (from.includes('8098160') && to.includes('8010159')) kind = 'regional'
	else if (from.includes('8010159') && to.includes('8000261')) kind = 'onward'
	if (kind === null || (regionalLast && kind !== 'full') || (restricted && kind !== 'regional')) {
		return JSON.stringify({ verbindungen: [] })
	}
	const unit = kind === 'full' ? (ownsTicket ? 70 : 80) : kind === 'regional' ? 20 : 40
	const price = restricted ? null : unit * travellers
	return JSON.stringify({ verbindungen: [combinedJourney(isoDay, kind, price, regionalLast)] })
}

const OPTIONS = {
	firstClass: false,
	travellers: [{ type: 'ERWACHSENER' as const, bahncard: null, deutschlandTicket: false }],
	products: ['ICE', 'EC_IC', 'IR', 'REGIONAL', 'SBAHN', 'BUS', 'SCHIFF', 'UBAHN', 'TRAM', 'ANRUFPFLICHTIG'] as const,
	bikeCarriage: false,
	deutschlandTicketOnly: false,
	maxTransfers: null,
	minTransferMinutes: null,
	via: [],
	arriveBy: false,
}

// The older stored shape, without departureBeforeMinutes and
// arrivalAfterMinutes: loading it must still work, so the seed keeps it.
const STORED_FILTERS: Omit<WatchConfig['filters'], 'departureBeforeMinutes' | 'arrivalAfterMinutes'> = {
	maxDurationHours: null,
	maxExtraDurationMinutes: null,
	departureAfterMinutes: null,
	arrivalBeforeMinutes: null,
	excludeBus: false,
	hiddenOperators: [],
	maxOccupancy: null,
	minPunctualPercent: null,
	minScore: null,
	maxTransferWaitMinutes: null,
	overnight: 'any' as const,
	excludeDisrupted: false,
}
const FILTERS = STORED_FILTERS as WatchConfig['filters']

const WATCHES = [{
	id: 'e2e-watch',
	origin: { id: 'A=1@O=Berlin Hbf@', extId: '8098160', name: 'Berlin Hbf' },
	destination: { id: 'A=1@O=München Hbf@', extId: '8000261', name: 'München Hbf' },
	options: { ...OPTIONS, products: [...OPTIONS.products] },
	filters: FILTERS,
	threshold: 49,
	days: 28,
	createdAt: FIXED_NOW,
}] satisfies WatchConfig[]

const JOURNEYS = [{
	id: 'e2e-journey',
	createdAt: Date.parse('2026-08-18T07:00:00+02:00'),
	bookedAt: Date.parse('2026-08-01T09:30:00+02:00'),
	legs: [{
		line: 'ICE 691', category: 'ICE', number: '691',
		from: 'Hamburg Hbf', to: 'Berlin Hbf',
		fromExtId: '8002549', toExtId: '8098160',
		departure: '2026-08-12T09:01:00+02:00', arrival: '2026-08-12T10:55:00+02:00',
		fromPlatform: '14', toPlatform: '6', fromPlatformActual: '13',
		direction: 'Berlin Ostbahnhof', actualArrival: '2026-08-12T11:13:00+02:00',
		cancelled: false,
	}],
	farePaidEur: null,
	lastCheckedAt: Date.parse('2026-08-12T11:13:00+02:00'),
	booking: {
		offerName: 'Sparpreis', travelClass: 'second', travellerCount: 1,
		seatReservation: true,
	},
	source: {
		kind: 'db-account', externalRef: 'e2e-order', fingerprint: 'e2e-fingerprint',
	},
}] satisfies TrackedJourney[]

const CLAIM_JOURNEYS = [{
	...JOURNEYS[0],
	id: 'e2e-claim',
	legs: [{
		...JOURNEYS[0].legs[0],
		arrival: '2026-08-12T10:00:00+02:00',
		actualArrival: '2026-08-12T11:13:00+02:00',
	}],
}] satisfies TrackedJourney[]

const openApp = async (page: Page, data: {
	watches?: WatchConfig[]
	journeys?: TrackedJourney[]
	routes?: RouteEntry[]
	freshDefaults?: boolean
	/** Stored settings instead of the default seed, e.g. a profile Deutschlandticket. */
	settings?: Record<string, unknown>
	journeyRefresh?: { board: unknown, run: unknown, arrivals?: unknown }
} = {}) => {
	const externalRequests: string[] = []
	await page.route('**/*', async route => {
		const requestUrl = new URL(route.request().url())
		if (requestUrl.origin === E2E_ORIGIN) {
			if (requestUrl.pathname === '/__db_relay' && data.journeyRefresh) {
				const target = new URL(requestUrl.searchParams.get('url') ?? 'https://invalid.test')
				const body = target.pathname.includes('/bahnhofstafel/abfahrt')
					? data.journeyRefresh.board
					: target.pathname.includes('/bahnhofstafel/ankunft') ? data.journeyRefresh.arrivals ?? {}
					: target.pathname.includes('/zuglauf/') ? data.journeyRefresh.run : {}
				await route.fulfill({
					status: 200,
					contentType: 'application/json',
					headers: { 'x-upstream-status': '200' },
					body: JSON.stringify(body),
				})
				return
			}
			await route.continue()
			return
		}
		externalRequests.push(requestUrl.href)
		await route.abort('blockedbyclient')
	})
	await page.clock.setFixedTime(FIXED_NOW)
	await page.addInitScript(({ now, watches, journeys, routes, settings }) => {
		if (sessionStorage.getItem('bahnsparer.e2e.seeded') === 'true') return
		localStorage.clear()
		localStorage.setItem('bahnsparer.state', JSON.stringify({ onboardedAt: now, routes, settings }))
		localStorage.setItem('bahnsparer.watches', JSON.stringify(watches))
		localStorage.setItem('bahnsparer.journeys', JSON.stringify(journeys))
		sessionStorage.setItem('bahnsparer.e2e.seeded', 'true')
	}, {
		now: FIXED_NOW,
		watches: data.watches ?? [],
		journeys: data.journeys ?? [],
		routes: data.routes ?? [],
		settings: data.settings ?? (data.freshDefaults ? undefined : { version: 10, defaults: { filters: noFilters() } }),
	})
	await page.goto(`${E2E_ORIGIN}/`)
	await expect(page.getByRole('tab', { name: 'Suche' })).toHaveAttribute('aria-selected', 'true')
	return externalRequests
}

const openFareApp = async (
	page: Page,
	{
		fixedNow, tickingNow, combined = false, emptyFares = false, blockWebFares = false, fareDelayMs = 0,
		flixAnswers = 'nothing', journeys = [], travelDay = TRAVEL_DAY,
	}: {
		fixedNow?: number
		tickingNow?: number
		combined?: boolean | 'regional-last'
		emptyFares?: boolean
		blockWebFares?: boolean
		fareDelayMs?: number
		/** What the Flix search answers: nothing at all, or only itineraries with a change. */
		flixAnswers?: 'nothing' | 'changes-only'
		journeys?: TrackedJourney[]
		travelDay?: string
	} = {},
): Promise<Array<Record<string, unknown>>> => {
	const fareRequests: Array<Record<string, unknown>> = []
	await page.route('**/*', async route => {
		const requestUrl = new URL(route.request().url())
		if (requestUrl.origin !== E2E_ORIGIN) {
			await route.abort('blockedbyclient')
			return
		}
		if (requestUrl.pathname !== '/__db_relay') {
			await route.continue()
			return
		}
		const target = new URL(requestUrl.searchParams.get('url') ?? 'https://invalid.test')
		const upstream = async (body: string, contentType = 'application/json'): Promise<void> => {
			await route.fulfill({
				status: 200,
				contentType,
				headers: { 'x-upstream-status': '200' },
				body,
			})
		}
		const delayFareResponse = async (): Promise<void> => {
			if (fareDelayMs > 0) await new Promise(resolve => setTimeout(resolve, fareDelayMs))
		}
		if (target.hostname === 'data-api.ecb.europa.eu') {
			await upstream([
				'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE',
				`EXR.D.CZK.EUR.SP00.A,D,CZK,EUR,SP00,A,${berlinToday()},24.1`,
			].join('\n'), 'text/csv')
			return
		}
		if (target.hostname === 'www.cd.cz') {
			const method = route.request().method()
			if (target.pathname === '/en/spojeni-a-jizdenka/' && method === 'GET') {
				await upstream('<input name="__RequestVerificationToken" value="bootstrap-token">', 'text/html')
				return
			}
			if (target.pathname === '/en/spojeni-a-jizdenka/' && method === 'POST') {
				await upstream(JSON.stringify({ guid: '772e9880-61bf-4487-9d76-7fff0a3ea66a' }))
				return
			}
			if (target.pathname.includes('/spojeni-tam/')) {
				await upstream(cdConnectionHtml(travelDay), 'text/html')
				return
			}
			if (target.pathname.endsWith('/selectconnection/')) {
				await upstream('')
				return
			}
			if (target.pathname.includes('/cesta/')) {
				await upstream(cdJourneyHtml(), 'text/html')
				return
			}
			if (target.pathname.endsWith('/ServiceReservationComputePrice/')) {
				await upstream(JSON.stringify({ reservation: { price: 7400, error: null }, hasError: false }))
				return
			}
		}
		if (target.hostname === 'global.api.flixbus.com') {
			const requested = target.searchParams.get('departure_date') ?? ''
			const [day, month, year] = requested.split('.')
			fareRequests.push({ endpoint: 'flix', departureDate: requested })
			await upstream(flixAnswers === 'changes-only' ? flixChangesOnlyFor(`${year}-${month}-${day}`) : '{}')
			return
		}
		if (target.pathname.endsWith('/orte')) {
			const query = target.searchParams.get('suchbegriff') ?? ''
			// Coordinates on the two Flix-served stations, because the Flix route
			// gate resolves cities by distance and refuses a station without them.
			const station = query.includes('Berlin')
				? {
					id: 'A=1@O=Berlin Hbf@X=13369549@Y=52525589@U=80@L=8098160@p=1@',
					extId: '8098160', name: 'Berlin Hbf', lat: 52.525589, lon: 13.369549,
				}
				: query.includes('K\u00f6ln')
					? {
						id: 'A=1@O=K\u00f6ln Messe/Deutz@X=6975000@Y=50940800@U=80@L=8003368@p=1@',
						extId: '8003368', name: 'K\u00f6ln Messe/Deutz Bf', lat: 50.9408, lon: 6.975,
					}
					: {
						id: 'A=1@O=M\u00fcnchen Hbf@X=11558339@Y=48140229@U=80@L=8000261@p=1@',
						extId: '8000261', name: 'M\u00fcnchen Hbf',
					}
			await route.fulfill({
				status: 200,
				contentType: 'application/json',
				headers: { 'x-upstream-status': '200' },
				body: JSON.stringify([station]),
			})
			return
		}
		if (target.pathname.endsWith('/tagesbestpreis')) {
			await delayFareResponse()
			const request = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
			fareRequests.push({
				...request,
				endpoint: 'tagesbestpreis',
				source: target.hostname,
			})
			if (blockWebFares && target.hostname === 'int.bahn.de') {
				await route.fulfill({
					status: 200,
					contentType: 'application/json',
					headers: { 'x-upstream-status': '403' },
					body: JSON.stringify({ status: 'ERROR', code: 'OPS_BLOCKED' }),
				})
				return
			}
			if (blockWebFares && target.hostname === 'app.services-bahn.de') {
					await upstream(vendoFareFixtureFor(travelDay))
				return
			}
			if (emptyFares) {
				await route.fulfill({
					status: 200,
					contentType: 'application/json',
					headers: { 'x-upstream-status': '201' },
					body: JSON.stringify({
						intervalle: [],
						nachrichten: [{ textLang: 'Es ist keine Preisauskunft m\u00f6glich' }],
					}),
				})
				return
			}
			// Deliberately return the normal ICE answer for the restricted probe
			// too. This reproduces the untrusted/stale response that shipped ICE
			// 1501 as a zero-euro D-Ticket connection in 1.2.0.
			await route.fulfill({
				status: 200,
				contentType: 'application/json',
				headers: { 'x-upstream-status': '201' },
					body: combined
						? combinedBestPrice(travelDay, 160, combined === 'regional-last')
						: fareFixtureFor(travelDay),
			})
			return
		}
		if (target.pathname.endsWith('/fahrplan')) {
			await delayFareResponse()
			const request = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
			fareRequests.push({ ...request, endpoint: 'fahrplan' })
			const isoDay = typeof request.anfrageZeitpunkt === 'string'
				? request.anfrageZeitpunkt.slice(0, 10)
					: travelDay
			if (combined) {
				await route.fulfill({
					status: 200,
					contentType: 'application/json',
					headers: { 'x-upstream-status': '200' },
					body: combinedJourneyResponse(request, isoDay, combined === 'regional-last'),
				})
				return
			}
			const day = JSON.parse(fareFixtureFor(isoDay)) as {
				intervalle?: Array<{ verbindungen?: Array<{ verbindung?: Record<string, unknown>, abPreis?: unknown }> }>
			}
			const verbindungen = (day.intervalle ?? []).flatMap(interval =>
				(interval.verbindungen ?? []).flatMap(entry =>
					entry.verbindung ? [{ ...entry.verbindung, angebotsPreis: entry.abPreis }] : []))
			await route.fulfill({
				status: 200,
				contentType: 'application/json',
				headers: { 'x-upstream-status': '200' },
				body: JSON.stringify({ verbindungen }),
			})
			return
		}
		if (target.pathname.endsWith('/recon')) {
			const request = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
			if (request.autonomeReservierungOnly === true) {
				await upstream(reservationReference(travelDay))
				return
			}
			await upstream(combined
				? JSON.stringify({ verbindungen: [combinedJourney(travelDay, 'full', 160)] })
				: retimed(RECON_FIXTURE, FIXTURE_DAY, travelDay))
			return
		}
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			headers: { 'x-upstream-status': '200' },
			body: '{}',
		})
	})
	await page.addInitScript(({ now, journeys, filters }) => {
		localStorage.clear()
		localStorage.setItem('bahnsparer.state', JSON.stringify({
			onboardedAt: now,
			settings: { version: 10, defaults: { filters } },
		}))
		localStorage.setItem('bahnsparer.journeys', JSON.stringify(journeys))
	}, { now: FIXED_NOW, journeys, filters: noFilters() })
	if (fixedNow !== undefined) await page.clock.setFixedTime(fixedNow)
	else if (tickingNow !== undefined) await page.clock.install({ time: tickingNow })
	await page.goto(`${E2E_ORIGIN}/`)
	await expect(page.getByRole('tab', { name: 'Suche' })).toHaveAttribute('aria-selected', 'true')
	return fareRequests
}

/**
 * Fester Tag on TRAVEL_DAY, Berlin Hbf -> Muenchen Hbf, searched.
 *
 * `configure` runs between the date and the stations, which is where the
 * option tests below open `Reisende & Tickets` and change the query.
 */
/** Open the current range calendar. */
const openDateCards = async (page: Page): Promise<void> => {
	await page.locator('.when-card').first().click()
	await expect(page.locator('dialog.range-calendar[open]')).toBeVisible()
}

/** A named day uses the same app-owned calendar and closes after one tap. */
const chooseFixedDate = async (page: Page, isoDay: string, legIndex = 0): Promise<void> => {
	await page.locator('button.when-day-card').nth(legIndex).click()
	const dialog = page.locator('dialog.range-calendar[open]')
	await expect(dialog).toBeVisible()
	for (let attempts = 0; attempts < 18; attempts++) {
		const day = dialog.locator(`.range-calendar-day[data-day="${isoDay}"]`)
		if (await day.count() > 0) {
			await day.click()
			await expect(dialog).toHaveCount(0)
			return
		}
		const first = await dialog.locator('.range-calendar-day[data-day]').first().getAttribute('data-day')
		if (!first) throw new Error('Date calendar has no visible day')
		await dialog.getByRole('button', {
			name: first.slice(0, 7) < isoDay.slice(0, 7) ? 'Nächster Monat' : 'Vorheriger Monat',
		}).click()
	}
	throw new Error(`Date calendar did not reach ${isoDay}`)
}

/** The options are a sheet with a draft: open, change, then hand it over. */
const openOptions = async (page: Page): Promise<void> => {
	await page.getByRole('button', { name: /Reisende & Tickets/ }).click()
	await expect(page.getByRole('dialog', { name: 'Reisende & Tickets' })).toBeVisible()
}
const openConnections = async (page: Page): Promise<void> => {
	await page.getByRole('button', { name: /Verbindungen & Filter/ }).click()
	await expect(page.getByRole('dialog', { name: 'Verbindungen & Filter' })).toBeVisible()
}
const applyOptions = async (page: Page): Promise<void> => {
	await page.getByRole('button', { name: '\u00dcbernehmen' }).click()
	await expect(page.getByRole('dialog', { name: 'Reisende & Tickets' })).toHaveCount(0)
	await expect(page.getByRole('dialog', { name: 'Verbindungen & Filter' })).toHaveCount(0)
}

/**
 * A person is a row of chips (2026-09 design): the type chip and the BahnCard
 * chip each open a short list, the D-Ticket chip is a checkbox.
 */
const personChip = (scope: Page | Locator, index: number, which: 'type' | 'card'): Locator =>
	scope.getByRole('group', { name: `Person ${index}` }).locator('button[aria-haspopup]').nth(which === 'type' ? 0 : 1)

const searchFixedDay = async (
	page: Page,
	configure?: () => Promise<void>,
	travelDay: string = TRAVEL_DAY,
): Promise<void> => {
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, travelDay)
	if (configure) await configure()
	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByText('Berlin Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('M\u00fcnchen')
	await page.getByText('M\u00fcnchen Hbf', { exact: true }).click()
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()
}

/**
 * Opens the chosen day's trains. On a phone the Tag step hands over with its
 * own button; from 64 rem the list already stands beside the calendar
 * (2026-08 design, D1) and there is nothing to tap.
 */
const openChosenDay = async (page: Page, label: string | RegExp = /Verbindungen am/): Promise<void> => {
	const forward = page.getByRole('button', { name: label })
	if (await forward.count() > 0) await forward.click()
}

/** Opens the facts behind one Sparcheck line (2026-08 design). */
const openCheck = async (page: Page, label: string): Promise<void> => {
	const line = page.locator('.check-line').filter({
		has: page.locator('.check-label', { hasText: label }),
	})
	// A hit opens its panel by itself; a second tap would close it again.
	if (await line.locator('details[open]').count() > 0) return
	await line.locator('summary').click()
}

/** Chooses ICE 1501 on the open day and continues to the booking summary. */
const openSummaryForIce1501 = async (page: Page): Promise<void> => {
	const direct = page.locator('li.connection').filter({ hasText: 'ICE 1501' })
	await expect(direct).toBeVisible({ timeout: 30_000 })
	await direct.getByRole('button', { name: 'W\u00e4hlen' }).click()
	await page.getByRole('button', { name: 'Weiter zur \u00dcbersicht' }).click()
	await expect(page.getByRole('region', { name: 'Deine Fahrt' })).toContainText('ICE 1501')
}

const optionsRow = (page: Page) => page.getByRole('button', { name: /Reisende & Tickets/ })

test('the redesigned person list adds six, removes a person and preserves personal tickets', async ({ page }) => {
	const external = await openApp(page)
	await openOptions(page)
	const sheet = page.getByRole('dialog', { name: 'Reisende & Tickets' })
	for (let count = 1; count < 6; count++) await sheet.getByRole('button', { name: 'Person hinzuf\u00fcgen' }).click()
	await expect(sheet.getByRole('button', { name: 'Person hinzuf\u00fcgen' })).toBeDisabled()
	await sheet.getByLabel('BahnCard f\u00fcr Person 1').selectOption('BC50_1')
	await sheet.getByLabel('D-Ticket vorhanden f\u00fcr Person 1').check()
	await sheet.getByRole('button', { name: 'Person 2 entfernen' }).click()
	await expect(sheet.getByRole('group', { name: /^Person \d+$/ })).toHaveCount(5)
	await applyOptions(page)
	await expect(optionsRow(page)).toContainText('5 Erwachsene')
	await expect(optionsRow(page)).toContainText('1 mit D-Ticket')
	await openOptions(page)
	await expect(sheet.getByLabel('BahnCard f\u00fcr Person 1')).toHaveValue('BC50_1')
	await expect(sheet.getByLabel('D-Ticket vorhanden f\u00fcr Person 1')).toBeChecked()
	for (let count = 5; count > 1; count--) await sheet.getByRole('button', { name: `Person ${count} entfernen` }).click()
	await expect(sheet.getByRole('button', { name: 'Person 1 entfernen' })).toHaveCount(0)
	await expect(sheet.getByLabel('Alter / Reisender f\u00fcr Person 1').locator('option[value="HUND"]')).toHaveJSProperty('disabled', true)
	await applyOptions(page)
	await expect(optionsRow(page)).toContainText('1 Erwachsener')
	expect(external).toEqual([])
})

test('fresh defaults and connection resets retain the profile and validate time windows', async ({ page }) => {
	await openApp(page, { freshDefaults: true })
	const entry = page.getByRole('button', { name: /Verbindungen & Filter/ })
	await expect(entry).toContainText('Umweg bis 1 h')
	await page.getByRole('tab', { name: 'Profil' }).click()
	await page.getByRole('button', { name: /^Z\u00fcge & Umstiege/ }).click()
	const defaults = page.getByRole('dialog', { name: 'Z\u00fcge & Umstiege' })
	await defaults.getByLabel('Umstiege h\u00f6chstens').selectOption('1')
	await defaults.getByLabel('Mindest-Umsteigezeit').selectOption('15')
	await defaults.getByRole('button', { name: 'Fertig' }).click()
	await page.getByRole('tab', { name: 'Suche' }).click()
	await openConnections(page)
	const sheet = page.getByRole('dialog', { name: 'Verbindungen & Filter' })
	await sheet.getByRole('button', { name: 'Ohne Einschr\u00e4nkungen' }).click()
	await sheet.getByRole('button', { name: 'Meine Standards' }).click()
	await expect(sheet.getByLabel('Umstiege h\u00f6chstens')).toHaveValue('1')
	await expect(sheet.getByLabel('Mindest-Umsteigezeit')).toHaveValue('15')
	await expect(sheet.getByLabel('Maximale zus\u00e4tzliche Fahrzeit gegen\u00fcber der schnellsten passenden Verbindung')).toHaveValue('60')
	await sheet.getByLabel('Abfahrt fr\u00fchestens').fill('09:00')
	await expect(sheet.getByLabel('Abfahrt fr\u00fchestens')).toHaveValue('09:00')
	await sheet.getByLabel('Abfahrt fr\u00fchestens').press('Tab')
	await sheet.getByLabel('Abfahrt sp\u00e4testens').fill('08:00')
	await expect(sheet.getByLabel('Abfahrt fr\u00fchestens')).toHaveValue('09:00')
	await expect(sheet.getByLabel('Abfahrt sp\u00e4testens')).toHaveValue('08:00')
	await sheet.getByLabel('Abfahrt sp\u00e4testens').press('Tab')
	await expect(sheet.getByRole('button', { name: '\u00dcbernehmen' })).toBeDisabled()
	await sheet.getByRole('button', { name: 'Ohne Einschr\u00e4nkungen' }).click()
	await sheet.getByRole('button', { name: '\u00dcbernehmen' }).click()
	await expect(entry).not.toContainText('Umweg')
	await page.getByRole('tab', { name: 'Profil' }).click()
	await expect(page.getByRole('button', { name: /^Standardfilter/ })).toContainText('Umweg bis 1 h')
	await expect(page.getByRole('button', { name: /^Z\u00fcge & Umstiege/ })).toContainText('max. 1 Umstieg')
})

test('desktop Profil opens DB-Gutscheine with the voucher form already open', async ({ page }) => {
	await openApp(page)
	await page.getByRole('tab', { name: 'Profil' }).click()
	const row = page.getByRole('button', { name: /^DB-Gutscheine/ })
	await expect(row).toContainText('Gutscheine verwalten')
	await expect(row).not.toContainText('Verbinden')
	await row.click()
	const sheet = page.getByRole('dialog', { name: 'DB-Gutscheine', exact: true })
	await expect(sheet.getByLabel('Gutscheinbetrag in Euro')).toBeVisible()
	const groups = await page.locator('.settings-group h2').allTextContents()
	expect(groups.indexOf('Benachrichtigungen')).toBeGreaterThan(groups.indexOf('Daten'))
})

test('regional-only travel is discoverable and survives applying the options', async ({ page }) => {
	await openApp(page)
	await expect(page.getByRole('button', { name: /Verbindungen & Filter/ })).toContainText('Alle Zugarten')
	await openConnections(page)
	await page.getByRole('button', { name: 'Nahverkehr', exact: true }).click()
	await applyOptions(page)
	await expect(page.getByRole('button', { name: /Verbindungen & Filter/ })).toContainText('Nur Nahverkehr')
	await openConnections(page)
	await expect(page.getByRole('button', { name: 'Nahverkehr', exact: true })).toHaveAttribute('aria-pressed', 'true')
})

test('Today returns to the current month and preserves an unfinished range', async ({ page }) => {
	const external = await openApp(page)
	const selection = await page.locator('.when-card').first().textContent()
	await openDateCards(page)
	const calendar = page.getByRole('dialog', { name: 'Hinfahrt ausw\u00e4hlen' })
	await calendar.locator('[data-day="2026-08-20"]').click()
	await calendar.getByRole('button', { name: 'N\u00e4chster Monat' }).click()
	await calendar.getByRole('button', { name: 'Heute', exact: true }).click()
	await expect(calendar.getByRole('grid', { name: 'August 2026' })).toBeVisible()
	await expect(calendar.getByText(/Endtag w\u00e4hlen/)).toBeVisible()
	await expect(page.locator('.when-card').first()).toHaveText(selection!)
	await calendar.locator('[data-day="2026-08-22"]').click()
	await expect(calendar).toHaveCount(0)
	await expect(page.locator('.when-card').first()).toContainText('20.\u201322. Aug.')
	expect(external).toEqual([])
})

test('the reliability percentage opens an explanation and Escape restores its focus', async ({ page }) => {
	await openFareApp(page)
	await searchFixedDay(page)
	const trigger = page.locator('.reliability-trigger').first()
	await expect(trigger).toBeVisible({ timeout: 30_000 })
	await trigger.click()
	const dialog = page.getByRole('dialog', { name: 'Zuverl\u00e4ssigkeit', exact: true })
	await expect(dialog.getByText(/Unter 6 min Versp\u00e4tung gilt als p\u00fcnktlich/)).toBeVisible()
	await dialog.getByText('Berechnung und Datenbasis').click()
	await expect(dialog.getByText(/mindestens 5 Minuten/)).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(dialog).toHaveCount(0)
	await expect(trigger).toBeFocused()
})

test('the current verified BahnCard campaign reaches the live fare recommendation', async ({ page }) => {
	await openFareApp(page, {
			tickingNow: Date.parse('2026-09-10T10:00:00+02:00'),
		travelDay: CAMPAIGN_TEST_DAY,
	})
	await searchFixedDay(page, undefined, CAMPAIGN_TEST_DAY)

	const row = page.locator('li.connection').first()
	await expect(row).toBeVisible({ timeout: 30_000 })
	await row.getByRole('button', { name: 'Details anzeigen' }).click()
	await row.getByRole('button', { name: 'Alle Tarife' }).click()

	const recommendation = row.locator('.hint').filter({ hasText: 'BahnCard 25:' })
	await expect(recommendation).toContainText('29,99 \u20ac f\u00fcr 12 Monate')
	await expect(recommendation).toContainText('ab Fahrt 2')
	await expect(recommendation).toContainText('bestehende Karte nicht anrechenbar')
	await expect(recommendation.getByRole('link', { name: 'DB-Details' }))
		.toHaveAttribute('href', 'https://www.bahn.de/angebot/bahncard/bahncard25/bahncard25aktion')
})

test('Favoriten restores the saved outbound and return dates', async ({ page }) => {
	const outbound = '2026-09-10'
	const inbound = '2026-09-15'
	await openApp(page, { routes: [{
		id: 'berlin>muenchen',
		origin: { id: 'berlin', extId: '8011160', name: 'Berlin Hbf' },
		destination: { id: 'muenchen', extId: '8000261', name: 'M\u00fcnchen Hbf' },
		lastUsedAt: FIXED_NOW,
		pinned: true,
		lastSearch: {
			outbound: { kind: 'day', day: outbound },
			inbound: { kind: 'day', day: inbound },
		},
	}] })

	const pinned = page.getByRole('group', { name: 'Favorisierte Strecken' })
	await pinned.getByRole('button', { name: 'Berlin Hbf \u2192 M\u00fcnchen Hbf' }).click()

	await expect(page.getByRole('button', { name: 'Fester Tag' })).toHaveAttribute('aria-pressed', 'true')
	await expect(page.getByRole('button', { name: 'R\u00fcckfahrt entfernen' })).toBeVisible()
	const dates = page.locator('button.when-day-card')
	await expect(dates).toHaveCount(2)
	await expect(dates.nth(0)).toHaveAttribute('aria-label', /10\. Sep\./)
	await expect(dates.nth(1)).toHaveAttribute('aria-label', /15\. Sep\./)
})

test('Suche keeps its mode and return-trip state across Preise and Fahrten', async ({ page }) => {
	await openApp(page)

	await page.getByRole('button', { name: 'Zeitraum', exact: true }).click()
	await expect(page.getByRole('button', { name: 'Zeitraum', exact: true })).toHaveAttribute('aria-pressed', 'true')
	await page.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' }).click()
	await expect(page.getByRole('button', { name: 'Preise für Hin- und Rückfahrt suchen' })).toBeVisible()

	await page.getByRole('tab', { name: 'Preise' }).click()
	await expect(page.getByRole('heading', { name: 'Preisalarme' })).toBeVisible()
	await page.getByRole('tab', { name: 'Fahrten' }).click()
	await expect(page.getByRole('heading', { name: 'Fahrten' })).toBeVisible()
	await page.getByRole('tab', { name: 'Suche' }).click()

	await expect(page.getByRole('button', { name: 'Zeitraum', exact: true })).toHaveAttribute('aria-pressed', 'true')
	await expect(page.getByRole('button', { name: 'R\u00fcckfahrt entfernen' })).toBeVisible()
	await expect(page.getByText('Hinfahrt', { exact: true })).toBeVisible()
	await expect(page.getByText('Rückfahrt', { exact: true })).toBeVisible()
})

test('first-use Preise and Fahrten explain their value and lead into search', async ({ page }) => {
	await openApp(page)

	await page.getByRole('tab', { name: 'Preise' }).click()
	await expect(page.getByRole('heading', {
		name: 'Preise automatisch im Blick.',
	})).toBeVisible()
	await expect(page.getByRole('region', { name: 'Beispiel f\u00fcr einen Preisalarm' })).toContainText(
		'12,00\u00a0\u20ac seit letzter Woche',
	)
	await expect(page.locator('.product-empty-direct')).toContainText(
		/Oder \u00fcber \+ Neu einen bahn\.de-Link \u00fcbernehmen/,
	)
	await page.getByRole('button', { name: 'Verbindung suchen' }).click()
	await expect(page.getByRole('tab', { name: 'Suche' })).toHaveAttribute('aria-selected', 'true')

	await page.getByRole('tab', { name: 'Fahrten' }).click()
	await expect(page.getByRole('heading', {
		name: 'Begleitet bis zur Ankunft.',
	})).toBeVisible()
	// Before the first journey the ledger is a heading and one sentence.
	await expect(page.getByText('F\u00fcllt sich mit deiner ersten Fahrt.')).toBeVisible()
	await expect(page.getByText(/m\u00f6gliche Entsch\u00e4digung ab 60 Minuten/)).toBeVisible()
	await page.getByRole('button', { name: 'Verbindung suchen' }).click()
	await expect(page.getByRole('tab', { name: 'Suche' })).toHaveAttribute('aria-selected', 'true')
})

test('Suche, Preise and Fahrten reject incomplete forms without network calls', async ({ page }) => {
	const externalRequests = await openApp(page)

	await expect(page.getByText(/bahn\.de-Link einf\u00fcgen/)).toHaveCount(0)
	await page.getByRole('button', { name: /Preise .* suchen/ }).click()
	await expect(page.getByRole('alert')).toHaveText('Bitte Start- und Zielbahnhof aus der Liste auswählen.')

	await page.getByRole('tab', { name: 'Preise' }).click()
	await page.getByRole('button', { name: 'Preisalarm hinzufügen' }).click()
	const watchDialog = page.getByRole('dialog')
	await expect(watchDialog.getByRole('heading', { name: 'Preisalarm hinzufügen' })).toBeVisible()
	await expect(watchDialog.getByText(/bahn\.de-Link übernehmen/)).toBeVisible()
	await watchDialog.getByRole('button', { name: 'Preisalarm anlegen' }).click()
	await expect(watchDialog.getByRole('alert')).toHaveText('Bitte Start- und Zielbahnhof aus der Liste auswählen.')
	await watchDialog.getByRole('button', { name: 'Abbrechen' }).click()

	await page.getByRole('tab', { name: 'Fahrten' }).click()
	await page.getByRole('button', { name: 'Fahrt hinzufügen' }).click()
	const journeyDialog = page.getByRole('dialog')
	await expect(journeyDialog.getByLabel('Buchungs-Link einfügen')).toBeVisible()
	await journeyDialog.getByText('Ohne Link').click()
	await journeyDialog.getByRole('button', { name: 'Verbindungen anzeigen' }).click()
	await expect(journeyDialog.getByRole('alert')).toHaveText('Bitte Start- und Zielbahnhof aus der Liste auswählen.')
	expect(externalRequests).toEqual([])
})

test('typed stations still search when no suggestion list ever loaded', async ({ page }) => {
	// Report, 2026-09-21: no suggestions appeared, and the button then asked
	// for stations "aus der Liste" the traveller never saw. Every lookup fails
	// while typing here; pressing the button must still search.
	test.setTimeout(90_000)
	await openFareApp(page)
	let lookupsFail = true
	let failedLookups = 0
	await page.route('**/__db_relay?**', async route => {
		const target = new URL(new URL(route.request().url()).searchParams.get('url') ?? 'https://invalid.test')
		const lookup = target.pathname.endsWith('/orte') || target.pathname.endsWith('/location/search')
		if (lookup && lookupsFail) {
			failedLookups++
			await route.abort('failed')
			return
		}
		await route.fallback()
	})

	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByLabel('Zielbahnhof').fill('München')
	await expect.poll(() => failedLookups, { timeout: 30_000 }).toBeGreaterThanOrEqual(4)
	await expect(page.getByRole('listbox')).toHaveCount(0)

	lookupsFail = false
	await page.getByRole('button', { name: /Preise für \d+ Tage suchen/ }).click()
	const result = page.getByRole('region', { name: 'Suchergebnis' })
	await expect(result).toBeVisible({ timeout: 30_000 })
	await expect(result).toContainText('Berlin Hbf')
	await expect(result).toContainText('München Hbf')
})

test('a tapped station suggestion wins over the top match', async ({ page }, testInfo) => {
	// Play review, 1.22.0 on a Galaxy S23 Ultra: tapping a suggestion kept
	// selecting a different station. A touch tap sends pointerup before the
	// mousedown that moves focus, so the field blurred with no finger "on the
	// list" and settled on the top row; the tapped row never got its click.
	test.skip(!testInfo.project.use.hasTouch, 'the order under test is a touch tap')
	await openApp(page)
	await page.route('**/__db_relay?**', async route => {
		const target = new URL(new URL(route.request().url()).searchParams.get('url') ?? 'https://invalid.test')
		if (!target.pathname.endsWith('/orte')) { await route.abort('blockedbyclient'); return }
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			headers: { 'x-upstream-status': '200' },
			body: JSON.stringify([
				{ id: 'A=1@O=Frankfurt(Main)Hbf@L=8000105@', extId: '8000105', name: 'Frankfurt(Main)Hbf' },
				{ id: 'A=1@O=Frankfurt(Main)Süd@L=8002041@', extId: '8002041', name: 'Frankfurt(Main)Süd' },
			]),
		})
	})
	const from = page.getByLabel('Startbahnhof')
	await from.fill('Frankfurt')
	await page.getByRole('option', { name: 'Frankfurt(Main)Süd' }).tap()
	await expect(from).toHaveValue('Frankfurt(Main)Süd')
	await expect(page.getByRole('listbox')).toHaveCount(0)
})

test('a traveller can add a manual Flex ticket and confirm the selected train', async ({ page }) => {
	await openFareApp(page)
	await page.getByRole('tab', { name: 'Fahrten' }).click()
	await page.getByRole('button', { name: 'Fahrt hinzufügen' }).click()
	const add = page.getByRole('dialog', { name: 'Fahrt hinzufügen' })
	await add.getByText('Vorhandenes Ticket', { exact: true }).click()
	await add.getByLabel('Startbahnhof').fill('Berlin')
	await add.getByRole('option', { name: 'Berlin Hbf' }).click()
	await add.getByLabel('Zielbahnhof').fill('München')
	await add.getByRole('option', { name: 'München Hbf' }).click()
	await add.getByLabel('Reisetag für vorhandenes Ticket').fill(TRAVEL_DAY)
	await add.getByLabel('Gezahlter Fahrpreis').fill('89,90')
	await add.getByRole('checkbox', { name: 'Bei DB gekauft' }).check()
	await add.getByRole('button', { name: 'Verbindungen für Ticket anzeigen' }).click()

	const picker = page.getByRole('dialog', { name: 'Zug für dein Flex-Ticket' })
	await expect(picker.getByText('selbst prüfen').first()).toBeVisible()
	await expect(picker.getByRole('button', { name: /Sortiert nach/ })).toHaveCount(0)
	const confirmation = picker.getByRole('checkbox', { name: /Mein Ticket gilt für/ })
	await expect(confirmation).toBeVisible()
	const submit = picker.getByRole('button', { name: 'Ticket zur Fahrt hinzufügen' })
	await expect(submit).toBeDisabled()
	await confirmation.check()
	await submit.click()

	await expect(picker).toHaveCount(0)
	const card = page.locator('.journey-card').filter({ hasText: 'Berlin Hbf → München Hbf' })
	await expect(card).toContainText('Flex-Ticket')
	await expect(card).toContainText('89,90 €')
	await expect(card).toContainText(/BahnBonus.*nicht verrechnet/)
	await expect.poll(() => page.evaluate(() => {
		const stored = JSON.parse(localStorage.getItem('bahnsparer.journeys') ?? '[]') as TrackedJourney[]
		return stored[0] && {
			fare: stored[0].farePaidEur,
			ticket: stored[0].existingTicket,
		}
	})).toEqual({
		fare: 89.9,
		ticket: { kind: 'flex', source: 'manual', validity: 'self-confirmed', boughtWithDb: true },
	})
})

test('a DB Flex booking can replace its planned train without changing the paid ticket', async ({ page }) => {
	const flexJourney = [{
		id: 'e2e-flex-ticket',
		createdAt: FIXED_NOW,
		legs: [{
			line: 'ICE alt', category: 'ICE', number: '999',
			from: 'Berlin Hbf', to: 'München Hbf',
			fromExtId: '8098160', toExtId: '8000261',
			departure: `${TRAVEL_DAY}T07:00:00+02:00`, arrival: `${TRAVEL_DAY}T11:30:00+02:00`,
			actualArrival: null, cancelled: false,
		}],
		farePaidEur: 89.9,
		fareSource: 'db-account' as const,
		fareUpdatedAt: FIXED_NOW,
		lastCheckedAt: null,
		existingTicket: {
			kind: 'flex' as const, source: 'db-account' as const,
			validity: 'db-booking' as const, boughtWithDb: true,
		},
		booking: { offerName: 'Flexpreis', travelClass: 'second' as const },
		source: {
			kind: 'db-account' as const, externalRef: 'order-flex', fingerprint: 'fingerprint-flex',
		},
	}] satisfies TrackedJourney[]
	await openFareApp(page, { journeys: flexJourney })
	await page.getByRole('tab', { name: 'Fahrten' }).click()
	await page.getByRole('button', { name: 'Passenden Zug wählen' }).click()

	const picker = page.getByRole('dialog', { name: 'Passenden Zug wählen' })
	await expect(picker.getByText('Ticket gilt laut DB-Buchung')).toBeVisible()
	await expect(picker.getByText('Ticket gilt').first()).toBeVisible()
	const submit = picker.getByRole('button', { name: 'Diesen Zug begleiten' })
	await expect(submit).toBeEnabled()
	await submit.click()

	await expect(picker).toHaveCount(0)
	await expect.poll(() => page.evaluate(() => {
		const stored = JSON.parse(localStorage.getItem('bahnsparer.journeys') ?? '[]') as TrackedJourney[]
		const journey = stored[0]
		return journey && {
			line: journey.legs[0].line,
			fare: journey.farePaidEur,
			bookedLegs: journey.bookedLegs,
			routeChangeKind: journey.routeChangeKind,
			ticketSource: journey.existingTicket?.source,
			accountRef: journey.source?.externalRef,
		}
	})).toEqual({
		line: expect.not.stringMatching('ICE alt'),
		fare: 89.9,
		bookedLegs: undefined,
		routeChangeKind: 'ticket-choice',
		ticketSource: 'db-account',
		accountRef: 'order-flex',
	})
})

test('the journey balance subtracts only a reimbursement the traveller records as received', async ({ page }) => {
	const delayed = [{
		...CLAIM_JOURNEYS[0],
		farePaidEur: 89.9,
		fareSource: 'manual' as const,
		fareUpdatedAt: FIXED_NOW,
	}] satisfies TrackedJourney[]
	await openApp(page, { journeys: delayed })
	await page.getByRole('tab', { name: 'Fahrten' }).click()
	const row = page.locator('.journey-row').filter({ hasText: 'Hamburg Hbf → Berlin Hbf' })
	await row.locator('> summary').click()

	await expect(row.getByRole('region', { name: 'Deine Reisebilanz' })).toHaveCount(0)
	await row.getByRole('button', { name: 'Erstattung eintragen' }).click()
	await row.getByLabel('Tatsächlich erhaltene Erstattung').fill('44,95')
	await row.getByRole('button', { name: 'Erstattung speichern' }).click()

	const balance = row.getByRole('region', { name: 'Deine Reisebilanz' })
	await expect(balance).toContainText('Ticket89,90 €')
	await expect(balance).toContainText('Erhaltene Erstattung−44,95 €')
	await expect(balance).toContainText('Effektiver Reisepreis44,95 €')
	await expect.poll(() => page.evaluate(() => {
		const stored = JSON.parse(localStorage.getItem('bahnsparer.journeys') ?? '[]') as TrackedJourney[]
		return {
			amount: stored[0]?.compensationReceivedEur,
			updatedAt: stored[0]?.compensationUpdatedAt,
		}
	})).toEqual({ amount: 44.95, updatedAt: expect.any(Number) })
})

/*
 * A fixed Termin prices exactly one day and opens straight on its trains -
 * comparing days is what "Zeitraum" is for. The answered Tag question
 * disappears from the rail, and changing the date returns to the date field.
 */
test('a fixed day never renders the Tag screen, including while its request is running', async ({ page }) => {
	test.setTimeout(60_000)
	const fareRequests = await openFareApp(page, { fareDelayMs: 700 })
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await expect(page.getByRole('button', { name: 'Tag', exact: true })).toHaveCount(0)
	await chooseFixedDate(page, TRAVEL_DAY)

	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByText('Berlin Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('M\u00fcnchen')
	await page.getByText('M\u00fcnchen Hbf', { exact: true }).click()
	await page.evaluate(() => {
		const state = window as Window & {
			__fixedDayFeedbackPainted?: boolean
			__fixedDayUiAtFirstFareRequest?: {
				button: string | null, progress: boolean, painted: boolean
			} | null
		}
		state.__fixedDayFeedbackPainted = false
		state.__fixedDayUiAtFirstFareRequest = null
		const observeFeedback = (): void => {
			const visible = document.querySelector('.search-submit')?.textContent?.trim() ===
				'Suche l\u00e4uft ...' && document.querySelector('[role="progressbar"]') !== null
			if (visible) {
				requestAnimationFrame(() => { state.__fixedDayFeedbackPainted = true })
				return
			}
			requestAnimationFrame(observeFeedback)
		}
		requestAnimationFrame(observeFeedback)
		const originalFetch = window.fetch.bind(window)
		window.fetch = (input, init) => {
			const url = typeof input === 'string' ? input
				: input instanceof URL ? input.href : input.url
			if (state.__fixedDayUiAtFirstFareRequest === null && url.includes('/__db_relay')) {
				state.__fixedDayUiAtFirstFareRequest = {
					button: document.querySelector('.search-submit')?.textContent?.trim() ?? null,
					progress: document.querySelector('[role="progressbar"]') !== null,
					painted: state.__fixedDayFeedbackPainted === true,
				}
			}
			return originalFetch(input, init)
		}
	})
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()
	await expect.poll(() => page.evaluate(() => (
		window as Window & {
			__fixedDayUiAtFirstFareRequest?: {
				button: string | null, progress: boolean, painted: boolean
			} | null
		}
	).__fixedDayUiAtFirstFareRequest)).toEqual({
		button: 'Suche l\u00e4uft ...',
		progress: true,
		painted: true,
	})
	const feedbackGeometry = await page.locator('form.search').evaluate(form => {
		const button = form.querySelector('.search-submit')?.getBoundingClientRect()
		const progress = form.querySelector('.search-progress')?.getBoundingClientRect()
		return button && progress ? {
			gap: Math.round(progress.top - button.bottom),
			progressTop: progress.top,
			buttonBottom: button.bottom,
		} : null
	})
	expect(feedbackGeometry).not.toBeNull()
	expect(feedbackGeometry?.progressTop).toBeGreaterThanOrEqual(feedbackGeometry?.buttonBottom ?? 0)
	expect(feedbackGeometry?.gap).toBeLessThanOrEqual(24)

	// The request is deliberately held open. Keep the populated search as the
	// stable context until the trains are ready; no blank Zug step or flexible
	// calendar may flash in between.
	await expect(page.getByLabel('Startbahnhof')).toHaveValue('Berlin Hbf')
	await expect(page.getByLabel('Zielbahnhof')).toHaveValue('M\u00fcnchen Hbf')
	await expect(page.getByRole('button', { name: 'Suche l\u00e4uft ...' })).toBeDisabled()
	await expect(page.getByRole('progressbar', { name: 'Verbindungen werden geladen' })).toBeVisible()
	const indeterminateMotion = await page.locator('.progress.is-indeterminate > span').evaluate(element => {
		const trackWidth = element.parentElement?.getBoundingClientRect().width ?? 0
		const animation = element.getAnimations()[0]
		const transforms = animation?.effect instanceof KeyframeEffect
			? animation.effect.getKeyframes().map(frame => String(frame.transform ?? ''))
			: []
		return {
			animationName: getComputedStyle(element).animationName,
			segmentRatio: trackWidth > 0 ? element.getBoundingClientRect().width / trackWidth : 0,
			transforms,
		}
	})
	expect(indeterminateMotion.animationName).toBe('search-progress-indeterminate')
	expect(indeterminateMotion.segmentRatio).toBeGreaterThan(0.35)
	expect(indeterminateMotion.segmentRatio).toBeLessThan(0.5)
	expect(indeterminateMotion.transforms.some(transform => transform.includes('translateX'))).toBe(true)
	expect(new Set(indeterminateMotion.transforms).size).toBeGreaterThan(1)
	await page.emulateMedia({ reducedMotion: 'reduce' })
	await expect.poll(() => page.locator('.progress.is-indeterminate > span').evaluate(element => ({
		animationName: getComputedStyle(element).animationName,
		transform: getComputedStyle(element).transform,
	}))).toEqual({ animationName: 'none', transform: 'none' })
	await page.emulateMedia({ reducedMotion: 'no-preference' })
	await expect(page.getByRole('region', { name: 'Suchergebnis' })).toHaveCount(0)
	await expect(page.locator('.fare-grid')).toHaveCount(0)
	await expect(page.getByRole('button', { name: 'Tag', exact: true })).toHaveCount(0)

	// Straight onto the Zug step: trains on screen, no day grid to tap first.
	await expect(page.getByRole('region', { name: 'Suchergebnis' })).toBeVisible({ timeout: 30_000 })
	await expect(page.getByLabel('Startbahnhof')).toHaveCount(0)
	await expect(page.locator('li.connection').first()).toBeVisible({ timeout: 30_000 })
	await expect(page.getByText(/Tippe den Tag/)).toHaveCount(0)
	await expect(page.getByRole('button', { name: 'Tag', exact: true })).toHaveCount(0)
	// Detail and first-class requests may finish before or after this assertion,
	// but every one must stay on the fixed day. The contract is zero neighbour
	// dates, not a race-dependent count of same-day request layers.
	const requestedDays = new Set(fareRequests.flatMap(request => {
		const departure = request.anfrageZeitpunkt
		return typeof departure === 'string' ? [departure.slice(0, 10)] : []
	}))
	expect(requestedDays).toEqual(new Set([TRAVEL_DAY]))

	await page.getByRole('button', { name: 'Datum \u00e4ndern' }).click()
	await expect(page.getByRole('button', { name: /Reisetag ausw\u00e4hlen/ })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Suche', exact: true })).toHaveAttribute('aria-pressed', 'true')
})

test('the connection overview names its order on one menu button and re-sorts from the sheet', async ({ page }) => {
	test.setTimeout(60_000)
	await openFareApp(page)
	await searchFixedDay(page)
	await expect(page.locator('li.connection').first()).toBeVisible({ timeout: 30_000 })
	const rows = page.locator('li.connection')
	const revealMoreSorts = async (dialog: Locator) => {
		const more = dialog.locator('details.sort-more')
		if (await more.getAttribute('open') === null) {
			await more.getByText('Weitere Sortierungen', { exact: true }).click()
		}
	}
	await expect(page.getByRole('button', { name: /Sortiert nach Empfohlen/ })).toBeVisible()
	await expect(page.getByRole('dialog', { name: 'Sortieren' })).toHaveCount(0)

	await page.getByRole('button', { name: /Sortiert nach Empfohlen/ }).click()
	await revealMoreSorts(page.getByRole('dialog', { name: 'Sortieren' }))
	await page.getByRole('radio', { name: /^Früh/ }).click()
	await expect(page.getByRole('dialog', { name: 'Sortieren' })).toHaveCount(0)
	await expect(page.getByRole('button', { name: /Sortiert nach Früh/ })).toBeVisible()
	const departures = (await rows.locator('.connection-clock').allTextContents()).map(value => {
		const [hour, minute] = value.trim().slice(0, 5).split(':').map(Number)
		return hour * 60 + minute
	})
	expect(departures).toEqual([...departures].sort((a, b) => a - b))

	await page.getByRole('button', { name: /Sortiert nach/ }).click()
	await page.getByRole('radio', { name: /^Schnell/ }).click()
	await expect(page.getByRole('button', { name: /Sortiert nach Schnell/ })).toBeVisible()
	const durations = (await rows.locator('.connection-duration').allTextContents()).map(value => {
		const hours = /^(\d+) h/.exec(value.trim())
		const minutes = /(?:h\s+|^)(\d+)(?:\s+min)?$/.exec(value.trim())
		return Number(hours?.[1] ?? 0) * 60 + Number(minutes?.[1] ?? 0)
	})
	expect(durations).toEqual([...durations].sort((a, b) => a - b))

	await page.getByRole('button', { name: /Sortiert nach/ }).click()
	await page.getByRole('radio', { name: /^G\u00fcnstig/ }).click()
	await expect(page.getByRole('button', { name: /Sortiert nach G\u00fcnstig/ })).toBeVisible()
	const prices = (await rows.locator('.connection-price').allTextContents()).map(value =>
		Number(value.replace(/[^\d,]/g, '').replace(',', '.')))
	expect(prices).toEqual([...prices].sort((a, b) => a - b))

	await page.getByRole('button', { name: /Sortiert nach/ }).click()
	await page.getByRole('radio').filter({
		has: page.getByText('Zuverl\u00e4ssig', { exact: true }),
	}).click()
	await expect(page.getByRole('button', { name: /Sortiert nach Zuverl\u00e4ssig/ })).toBeVisible()
	const reliabilities = (await rows.locator('.connection-reliability').allTextContents())
		.map(value => Number(/\d+/.exec(value)?.[0]))
		.filter(Number.isFinite)
	expect(reliabilities.length).toBeGreaterThan(1)
	expect(reliabilities).toEqual([...reliabilities].sort((a, b) => b - a))

	const identities = await rows.evaluateAll(items => items.map(row => [
		row.querySelector('.connection-clock')?.textContent,
		row.querySelector('.connection-duration')?.textContent,
		row.querySelector('.connection-price')?.textContent,
		row.querySelector('.connection-trains')?.textContent,
		row.querySelector('.travel-class-tag')?.textContent,
	].join('|')))
	expect(new Set(identities).size).toBe(identities.length)

	// Comparison rows stay beside their matching train by design. The ordinary
	// searched-class rows are the list the explicit DB sorts rank globally.
	const searchedClassRows = rows.filter({ hasNot: page.locator('.travel-class-tag') })
	await page.getByRole('button', { name: /Sortiert nach/ }).click()
	await revealMoreSorts(page.getByRole('dialog', { name: 'Sortieren' }))
	await page.getByRole('radio').filter({
		has: page.getByText('Wenig ausgelastet', { exact: true }),
	}).click()
	const loadRank: Record<string, number> = {
		gering: 1, mittel: 2, hoch: 3, 'sehr hoch': 4, unbekannt: Number.POSITIVE_INFINITY,
	}
	const loads = (await searchedClassRows.locator('.connection-load').allTextContents()).map(value => {
		const label = value.replace(/^.*Auslastung\s*/, '').trim()
		return loadRank[label] ?? Number.POSITIVE_INFINITY
	})
	expect(loads.length).toBeGreaterThan(1)
	expect(loads).toEqual([...loads].sort((a, b) => a - b))

	await page.getByRole('button', { name: /Sortiert nach/ }).click()
	await revealMoreSorts(page.getByRole('dialog', { name: 'Sortieren' }))
	await page.getByRole('radio').filter({
		has: page.getByText('P\u00fcnktlicher Zug', { exact: true }),
	}).click()
	const punctualities: number[] = []
	for (let index = 0; index < await searchedClassRows.count(); index += 1) {
		const row = searchedClassRows.nth(index)
		await row.getByRole('button', { name: 'Details anzeigen' }).click()
		// The detail can lead with a recent window. The sort contract is the
		// long comparison window used by weakestLeg, which every arrival block
		// states on its element rather than in whichever sentence leads.
		const values = await row.locator('.arrival-profile').evaluateAll(blocks =>
			blocks.map(block => Number(block.getAttribute('data-season-punctual'))))
		punctualities.push(values.length > 0 ? Math.min(...values) : -1)
		await row.getByRole('button', { name: 'Details schlie\u00dfen' }).click()
	}
	expect(punctualities.filter(value => value >= 0).length).toBeGreaterThan(1)
	expect(punctualities).toEqual([...punctualities].sort((a, b) => b - a))

	// The remaining advanced orders still cross the full browser interaction
	// boundary on phone and tablet; their numeric ranking contracts are covered
	// exhaustively in filters.test.ts and with rendered rows in the picker tests.
	for (const label of ['Sp\u00e4t', 'Sicherer Anschluss', 'Empfohlen']) {
		await page.getByRole('button', { name: /Sortiert nach/ }).click()
		const dialog = page.getByRole('dialog', { name: 'Sortieren' })
		if (label !== 'Empfohlen') await revealMoreSorts(dialog)
		await dialog.getByRole('radio').filter({
			has: page.getByText(label, { exact: true }),
		}).click()
		await expect(page.getByRole('button', { name: /Sortiert nach/ }).locator('strong')).toHaveText(label)
	}
})

test('a persistent web fare block falls back to DB Navigator', async ({ page }) => {
	test.setTimeout(60_000)
	const fareRequests = await openFareApp(page, { blockWebFares: true })
	await searchFixedDay(page)

	await expect(page.getByRole('region', { name: 'Suchergebnis' })).toBeVisible({ timeout: 30_000 })
	await expect(page.locator('li.connection').filter({ hasText: 'ICE 1501' })).toBeVisible({ timeout: 30_000 })
	await expect(page.getByRole('alert')).toHaveCount(0)
	expect(fareRequests.some(request => request.source === 'int.bahn.de')).toBe(true)
	expect(fareRequests.some(request => request.source === 'app.services-bahn.de')).toBe(true)
})

test('an unpriced fixed day explains the result and returns to the search', async ({ page }) => {
	test.setTimeout(60_000)
	await openFareApp(page, { emptyFares: true })
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, TRAVEL_DAY)
	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByText('Berlin Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('M\u00fcnchen')
	await page.getByText('M\u00fcnchen Hbf', { exact: true }).click()
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()

	await expect(page.getByRole('heading', { name: 'Keine Preise f\u00fcr diesen Reisetag' }))
		.toBeVisible({ timeout: 30_000 })
	await expect(page.getByText('Es ist keine Preisauskunft m\u00f6glich')).toBeVisible()
	await expect(page.getByText(/W\u00e4hle zuerst einen Tag mit Preis/)).toHaveCount(0)
	await expect(page.getByRole('button', { name: 'Weiter zur \u00dcbersicht' })).toHaveCount(0)

	await page.getByRole('button', { name: 'Suche \u00e4ndern' }).click()
	await expect(page.getByRole('button', { name: /Reisetag ausw\u00e4hlen/ })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Suche', exact: true })).toHaveAttribute('aria-pressed', 'true')
})

test('a flexible search can compare the remaining departures today', { tag: '@release-smoke' }, async ({ page }) => {
	test.setTimeout(60_000)
	const fareRequests = await openFareApp(page, { fixedNow: FIXED_NOW })
	const today = '2026-08-18'
	await openDateCards(page)
	await page.locator(`.range-calendar-day[data-day="${today}"]`).click()
	await page.locator(`.range-calendar-day[data-day="${today}"]`).click()
	await expect(page.locator('dialog.range-calendar[open]')).toHaveCount(0)
	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByText('Berlin Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('München')
	await page.getByText('München Hbf', { exact: true }).click()
	await page.getByRole('button', { name: 'Preis für einen Tag suchen' }).click()

	await expect(page.getByRole('region', { name: 'Suchergebnis' })).toBeVisible({ timeout: 30_000 })
	await expect(page.getByText('Heute \u00b7 ab jetzt')).toBeVisible()
	const selectedCheapest = page.locator('.fare-grid td.is-selected.is-cheapest .fare-cell')
	await expect(selectedCheapest).toHaveAttribute('aria-pressed', 'true')
	await expect(selectedCheapest).toHaveAttribute('aria-label', /ausgew\u00e4hlt, g\u00fcnstigster Tag/)
	await openChosenDay(page, 'Verbindungen am Di, 18. Aug. zeigen')
	await expect(page.locator('li.connection').first()).toBeVisible({ timeout: 30_000 })
	expect(fareRequests.some(request => request.endpoint === 'fahrplan' &&
		String(request.anfrageZeitpunkt).startsWith(today))).toBe(true)
	expect(fareRequests.some(request => request.endpoint === 'tagesbestpreis')).toBe(false)
	await page.getByRole('button', { name: 'Weiter zur \u00dcbersicht' }).click()
	await expect(page.getByRole('region', { name: 'Deine Fahrt' })).toBeVisible()
	await expect(page.getByRole('link', { name: /Bei bahn\.de buchen/ }))
		.toHaveAttribute('href', /^https:\/\//)
})

/**
 * The reported path (2026-09-02): Coburg -> Berlin Suedkreuz, ten days, "nur
 * Direktverbindungen". DB answered three direct ICEs, Flix answered a "DB Regio
 * + FlixTrain" itinerary with one change at 27,98 EUR, and that fare priced
 * every day of the calendar - under a "DB" badge, since the brand running the
 * first leg was DB Regio. Here Flix sells nothing BUT itineraries with a
 * change, so a direct-only search must show no provider fare on either step.
 */
test('a direct-only search never shows a provider itinerary with a change', async ({ page }) => {
	test.setTimeout(60_000)
	const fareRequests = await openFareApp(page, { flixAnswers: 'changes-only' })
	await page.getByRole('checkbox', { name: 'Nur direkt' }).check()
	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByText('Berlin Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('K\u00f6ln')
	await page.getByText('K\u00f6ln Messe/Deutz Bf', { exact: true }).click()
	await page.getByRole('button', { name: /Preise f\u00fcr \d+ Tage suchen/ }).click()

	await expect(page.getByRole('region', { name: 'Suchergebnis' })).toBeVisible({ timeout: 30_000 })
	await expect(page.locator('.fare-grid td.is-cheapest .fare-cell').first()).toBeVisible({ timeout: 30_000 })
	// Flix WAS asked - the corridor resolves - and every day it answered with a
	// change. The calendar keeps DB's own fares and carries no provider badge.
	await expect.poll(() => fareRequests.filter(request => request.endpoint === 'flix').length)
		.toBeGreaterThan(0)
	await expect(page.locator('.fare-grid .fare-alt')).toHaveCount(0)
	await expect(page.locator('.fare-grid .fare-cell[aria-label*="bei FlixTrain"]')).toHaveCount(0)

	// Every day of the fixture costs the same, so every day is the cheapest.
	await page.locator('.fare-grid td.is-cheapest .fare-cell').first().click()
	await openChosenDay(page)
	const picker = page.locator('.picker')
	await expect(picker.locator('li.connection').first()).toBeVisible({ timeout: 30_000 })
	await expect(picker).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
	await expect(picker.locator('li.connection.is-alt')).toHaveCount(0)
	await expect(picker.getByText(/FlixTrain/)).toHaveCount(0)
})

test('a fixed search can open the remaining departures today', async ({ page }) => {
	test.setTimeout(60_000)
	const fareRequests = await openFareApp(page, { fixedNow: FIXED_NOW })
	const today = '2026-08-18'
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, today)
	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByText('Berlin Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('M\u00fcnchen')
	await page.getByText('M\u00fcnchen Hbf', { exact: true }).click()
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()

	await expect(page.getByRole('region', { name: 'Suchergebnis' })).toBeVisible({ timeout: 30_000 })
	await expect(page.locator('li.connection').first()).toBeVisible({ timeout: 30_000 })
	expect(fareRequests.some(request => request.endpoint === 'fahrplan' &&
		String(request.anfrageZeitpunkt).startsWith(today))).toBe(true)
	expect(fareRequests.some(request => request.endpoint === 'tagesbestpreis')).toBe(false)
})

test('a same-day return starts only after the selected outbound arrives', { tag: '@release-smoke' }, async ({ page }) => {
	test.setTimeout(60_000)
	const early = new Date('2026-08-18T00:00:00.000Z').getTime()
	const fareRequests = await openFareApp(page, { fixedNow: early })
	const today = '2026-08-18'
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await page.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' }).click()
	await chooseFixedDate(page, today, 0)
	await chooseFixedDate(page, today, 1)
	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByText('Berlin Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('M\u00fcnchen')
	await page.getByText('M\u00fcnchen Hbf', { exact: true }).click()
	await page.getByRole('button', { name: 'Preise f\u00fcr Hin- und R\u00fcckfahrt suchen' }).click()
	// Two same-day directions share the paced request pool. `setFixedTime`
	// freezes Date.now but not timers, so move the clock past the second lane's
	// spacing after the paint-first search has actually dispatched its first
	// request instead of parking that lane forever.
	await expect.poll(() => fareRequests.length).toBeGreaterThan(0)
	await page.clock.setFixedTime(early + 10_000)

	await expect(page.locator('li.connection').first()).toBeVisible({ timeout: 30_000 })
	await page.getByRole('button', { name: 'Weiter zur R\u00fcckfahrt' }).click()
	await expect(page.getByText(/R\u00fcckfahrt \u00b7 M\u00fcnchen Hbf/)).toBeVisible()
	const returnRows = page.locator('.picker:visible li.connection')
	await expect(returnRows.first()).toBeVisible({ timeout: 30_000 })
	const usable = returnRows.filter({ hasText: '11:37' })
	await expect(usable).toBeVisible()
	await expect(usable).not.toContainText('vor der Ankunft')
	for (const time of ['05:36', '06:36', '07:36', '08:36']) {
		const tooEarly = returnRows.filter({ hasText: time })
		await expect(tooEarly).toHaveCount(0)
	}
	await expect(page.getByText('vor der Ankunft', { exact: true })).toHaveCount(0)
	await expect(page.getByRole('button', { name: 'Weiter zur \u00dcbersicht' })).toBeEnabled()
})

test('an explicitly saved alarm for today is checked immediately', async ({ page }) => {
	test.setTimeout(60_000)
	const fareRequests = await openFareApp(page, { tickingNow: FIXED_NOW })
	const today = '2026-08-18'
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, today)
	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByText('Berlin Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('M\u00fcnchen')
	await page.getByText('M\u00fcnchen Hbf', { exact: true }).click()
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()
	await expect(page.locator('li.connection').first()).toBeVisible({ timeout: 30_000 })

	const before = fareRequests.filter(request => request.endpoint === 'fahrplan').length
	await page.getByRole('button', { name: 'Diese Fahrt beobachten' }).click()
	await expect(page.locator('p.summary-line:visible').filter({ hasText: /wurde sofort gepr\u00fcft/ }))
		.toBeVisible({ timeout: 30_000 })
	await expect.poll(() => fareRequests.filter(request => request.endpoint === 'fahrplan').length)
		.toBeGreaterThan(before)
	await page.getByRole('tab', { name: 'Preise' }).click()
	await expect(page.getByRole('button', { name: 'Jetzt pr\u00fcfen' })).toBeVisible()
})

test('a manually added alarm can start today and is checked immediately', async ({ page }) => {
	test.setTimeout(60_000)
	const fareRequests = await openFareApp(page, { fixedNow: FIXED_NOW })
	await page.getByRole('tab', { name: 'Preise' }).click()
	await page.getByRole('button', { name: 'Preisalarm hinzuf\u00fcgen' }).click()
	const dialog = page.getByRole('dialog', { name: 'Preisalarm hinzuf\u00fcgen' })
	await dialog.getByLabel('Startbahnhof').fill('Berlin')
	await dialog.getByText('Berlin Hbf', { exact: true }).click()
	await dialog.getByLabel('Zielbahnhof').fill('M\u00fcnchen')
	await dialog.getByText('M\u00fcnchen Hbf', { exact: true }).click()
	await dialog.getByRole('textbox', { name: 'Reisetag', exact: true }).fill('2026-08-18')
	await dialog.getByLabel('Preislimit in Euro, optional').fill('22.99')

	const before = fareRequests.filter(request => request.endpoint === 'fahrplan').length
	await dialog.getByRole('button', { name: 'Preisalarm anlegen' }).click()
	await expect(page.locator('p.summary-line:visible').filter({ hasText: /wurde sofort gepr\u00fcft/ }))
		.toBeVisible({ timeout: 30_000 })
	await expect.poll(() => fareRequests.filter(request => request.endpoint === 'fahrplan').length)
		.toBeGreaterThan(before)
	await expect(page.locator('.watch-row, .watch-pick').filter({ hasText: 'Berlin Hbf' }))
		.toContainText(/22,99/)
})

test('an ICE never becomes a zero-euro D-Ticket connection when the probe mirrors the normal response', async ({ page }) => {
	test.setTimeout(60_000)
	const fareRequests = await openFareApp(page)
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, TRAVEL_DAY)
	await openOptions(page)
	await page.getByLabel('D-Ticket vorhanden f\u00fcr Person 1').check()
	await applyOptions(page)

	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByText('Berlin Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('M\u00fcnchen')
	await page.getByText('M\u00fcnchen Hbf', { exact: true }).click()
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()

	// A fixed Termin lands straight on the day's trains, probe included.
	await expect(page.getByRole('region', { name: 'Suchergebnis' })).toBeVisible({ timeout: 30_000 })
	await expect.poll(() => fareRequests.some(request =>
		request.nurDeutschlandTicketVerbindungen === true)).toBe(true)

	const iceRows = page.locator('li.connection').filter({ hasText: 'ICE' })
	await expect(iceRows.first()).toBeVisible()
	const rowTexts = await iceRows.allTextContents()
	expect(rowTexts.length).toBeGreaterThan(0)
	expect(rowTexts.every(text => !text.includes('0,00 \u20ac'))).toBe(true)
	expect(rowTexts.every(text => !text.includes('mit D-Ticket'))).toBe(true)

	const reportedConnection = iceRows.filter({ hasText: 'ICE 1501' })
	await expect(reportedConnection).toBeVisible()
	await expect(reportedConnection.locator('.connection-price')).not.toHaveText('0,00 \u20ac')
})

test('web keeps a session-bound reservation provider hidden without an automatic checkout runtime', async ({ page }) => {
	test.setTimeout(60_000)
	await openFareApp(page)
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, TRAVEL_DAY)
	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByText('Berlin Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('M\u00fcnchen')
	await page.getByText('M\u00fcnchen Hbf', { exact: true }).click()
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()

	const direct = page.locator('li.connection').filter({ hasText: 'ICE 1501' })
	await expect(direct).toBeVisible({ timeout: 30_000 })
	await direct.getByRole('button', { name: 'W\u00e4hlen' }).click()
	await page.getByRole('button', { name: 'Weiter zur \u00dcbersicht' }).click()

	await expect(page.getByText('Sitzplatz', { exact: true })).toBeVisible()
	await expect(page.getByText('5,50 \u20ac').first()).toBeVisible()
	await openCheck(page, 'Sitzplatz')
	await expect(page.getByText('F\u00fcr diese Fahrt ist noch kein alternativer Anbieter im Live-Check.')).toBeVisible()
	await expect(page.getByText(/74 CZK/)).toHaveCount(0)
	await expect(page.getByRole('button', { name: 'Jetzt pr\u00fcfen' })).toHaveCount(0)
	await expect(page.getByRole('button', { name: 'Bei \u010cD reservieren' })).toHaveCount(0)
})

test('a mixed group combines one confirmed D-Ticket share with the ICE ticket', async ({ page }) => {
	test.setTimeout(90_000)
	await openFareApp(page, { combined: true })
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, TRAVEL_DAY)
	await openOptions(page)
	await page.getByRole('button', { name: 'Person hinzuf\u00fcgen' }).click()
	await page.getByLabel('D-Ticket vorhanden f\u00fcr Person 1').check()
	await applyOptions(page)
	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByText('Berlin Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('M\u00fcnchen')
	await page.getByText('M\u00fcnchen Hbf', { exact: true }).click()
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()

	await expect(page.locator('li.connection').first()).toBeVisible({ timeout: 30_000 })
	await page.getByRole('button', { name: 'Weiter zur \u00dcbersicht' }).click()

	await expect(page.locator('.dticket-fare .sparcheck-offer-price')).toHaveText('150,00\u00a0\u20ac', {
		timeout: 60_000,
	})
	await expect(page.getByRole('button', {
		name: 'D-Ticket-Kauf f\u00fcr diese Fahrt pr\u00fcfen',
	})).toHaveCount(0)
	await openCheck(page, 'Deutschlandticket')
	await expect(page.getByText(/D-Ticket kaufen:/)).toBeVisible()
	await expect(page.locator('.split-head')).toContainText(/100,00.*Halle \(Saale\) Hbf/, { timeout: 60_000 })
	await openCheck(page, 'Split-Tickets')
	await expect(page.locator('.split-purchase').first()).toContainText(/Eigenanteil.*20,00/)
	await expect(page.getByText(/regul\u00e4r 40,00/)).toBeVisible()
	await expect(page.getByText(/1 Person mit D-Ticket/)).toBeVisible()
	await expect(page.getByRole('link', { name: /Bei DB buchen: Ticket \d/ })).toHaveCount(2)
	await expect(page.getByText(/Fahrgastrechte pro Ticket/)).toBeVisible()
})

test('a D-Ticket-only search keeps regular ICE alternatives outside the filter', async ({ page }) => {
	test.setTimeout(60_000)
	const fareRequests = await openFareApp(page)
	// A flexible range, so the D-Ticket-only CALENDAR is what renders - a
	// fixed Termin skips the grid entirely.
	await openOptions(page)
	const owned = page.getByLabel('D-Ticket vorhanden f\u00fcr Person 1')
	await expect(owned).not.toBeChecked()
	await owned.check()
	await page.getByLabel(/^Nur D-Ticket-Verbindungen/).check()
	await applyOptions(page)

	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByText('Berlin Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('M\u00fcnchen')
	await page.getByText('M\u00fcnchen Hbf', { exact: true }).click()
	await page.getByRole('button', { name: /Preise f\u00fcr \d+ Tage suchen/ }).click()

	await expect(page.getByRole('region', { name: 'Suchergebnis' })).toBeVisible({ timeout: 30_000 })
	await expect(page.getByText('Typischer Preis')).toHaveCount(0)
	expect((await page.locator('.fare-grid .fare-price').allTextContents()).join(' ')).not.toContain('\u20ac')
	const day = page.getByRole('button', { name: /D-Ticket-Verbindungen pr\u00fcfen/ }).first()
	await day.click()
	await openChosenDay(page)

	await expect.poll(() => fareRequests.some(request =>
		request.nurDeutschlandTicketVerbindungen === true)).toBe(true)
	const picker = page.locator('.picker')
	await expect(picker).toBeVisible({ timeout: 30_000 })
	await expect(picker).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
	const alternative = page.locator('li.connection.is-dticket-alternative')
	await expect(alternative).toBeVisible()
	await expect(alternative).toContainText('Alternative ohne D-Ticket')
	await expect(alternative).toContainText('ICE')
	await expect(alternative).toContainText('70,99 \u20ac')
	await expect(alternative).toContainText('Au\u00dferhalb des D-Ticket-Filters')
	await expect(page.getByText('0,00 \u20ac')).toHaveCount(0)
})

/**
 * The reported summary (2026-08-27): nobody in the party had ticked a D-Ticket,
 * and the booking summary still opened on "D-Ticket kaufen: ... Lohnt sich fuer
 * diese Fahrt allein nicht." The whole Deutschlandticket check hangs on the
 * boxes in Reisende - no box, no panel, no purchase arithmetic, no request.
 */
test('a party without a D-Ticket gets no Deutschlandticket offer on the summary', { tag: '@release-smoke' }, async ({ page }) => {
	test.setTimeout(120_000)
	const fareRequests = await openFareApp(page)
	await searchFixedDay(page, async () => {
		await openOptions(page)
		await expect(page.getByLabel('D-Ticket vorhanden f\u00fcr Person 1')).not.toBeChecked()
		await page.getByRole('button', { name: 'Schlie\u00dfen' }).click()
		await expect(page.getByLabel('D-Ticket vorhanden f\u00fcr Person 1')).toBeHidden()
	})
	await openSummaryForIce1501(page)

	const booked = page.getByRole('region', { name: 'Deine Fahrt' })
	await expect(booked).toContainText('74,99')

	// Berlin -> Muenchen always carries the seat reservation check, so the
	// automatic audit exists; wait for it to finish before reading what it holds.
	const savings = page.locator('section.trip-checks').filter({
		has: page.getByRole('heading', { name: 'Sparchecks' }),
	})
	// The card is plain rows without a head line (2026-09 audit, 2b): settled
	// means no row still reads "wird geprueft".
	await expect(savings.locator('.check-line').first()).toBeVisible({ timeout: 90_000 })
	await expect(savings.locator('.check-result', { hasText: /wird gepr\u00fcft/ })).toHaveCount(0, { timeout: 90_000 })
	await expect(savings.locator('.check-label', { hasText: 'Deutschlandticket' })).toHaveCount(0)
	await expect(page.locator('.check-label', { hasText: 'Deutschlandticket' })).toHaveCount(0)
	await expect(page.getByText(/D-Ticket kaufen/)).toHaveCount(0)
	await expect(page.getByText(/Lohnt sich/)).toHaveCount(0)
	await expect(page.locator('.dticket-purchase')).toHaveCount(0)
	expect(fareRequests.filter(request => request.nurDeutschlandTicketVerbindungen === true)).toEqual([])
	expect(fareRequests.filter(request => request.deutschlandTicketVorhanden === true)).toEqual([])
})

/**
 * The positive twin: one ticked box, and the summary prices the party with it.
 * The selected ICE cannot be covered, so the summary asks only for the exact
 * remainder; the fixture returns the regular fare. Nobody is missing a ticket,
 * so no purchase hint appears either.
 */
test('a single D-Ticket holder is priced on the summary', async ({ page }) => {
	test.setTimeout(120_000)
	const fareRequests = await openFareApp(page)
	await searchFixedDay(page, async () => {
		await openOptions(page)
		await page.getByLabel('D-Ticket vorhanden f\u00fcr Person 1').check()
		await applyOptions(page)
	})
	await openSummaryForIce1501(page)

	const dticket = page.locator('.check-line').filter({
		has: page.locator('.check-label', { hasText: 'Deutschlandticket' }),
	})
	await expect(dticket).toBeVisible()
	// The facts stay one tap away behind the line (2026-08 design).
	await dticket.locator('summary').click()
	await expect(dticket.locator('.dticket-fare .sparcheck-offer-price')).toHaveText('74,99\u00a0\u20ac', { timeout: 60_000 })
	await expect(page.getByText(/D-Ticket kaufen/)).toHaveCount(0)
	await expect(page.locator('.dticket-purchase')).toHaveCount(0)
	expect(fareRequests.some(request => request.endpoint === 'fahrplan' &&
		request.nurDeutschlandTicketVerbindungen === true)).toBe(false)
	expect(fareRequests.some(request => request.endpoint === 'fahrplan' &&
		request.deutschlandTicketVorhanden === true)).toBe(true)
})

/**
 * The connection most travellers actually choose: RE to the ICE. DB prices
 * only the ICE for a holder (70 against the day's 160 in the fixture), and
 * the row says so instead of "deckt diese Zuege nicht" (2026-09-06).
 */
test('a D-Ticket holder sees the regional part covered and the ICE rest on a combined connection', async ({ page }) => {
	test.setTimeout(120_000)
	await openFareApp(page, { combined: true })
	await searchFixedDay(page, async () => {
		await openOptions(page)
		await page.getByLabel('D-Ticket vorhanden für Person 1').check()
		await applyOptions(page)
	})
	const combined = page.locator('li.connection').filter({ hasText: 'RE 1' })
	await expect(combined.first()).toBeVisible({ timeout: 30_000 })
	await expect(combined.first()).toContainText('ICE 1')
	const choose = combined.first().getByRole('button', { name: 'Wählen' })
	if (await choose.count() > 0) await choose.click()
	await page.getByRole('button', { name: 'Weiter zur Übersicht' }).click()
	await expect(page.getByRole('region', { name: 'Deine Fahrt' })).toContainText('ICE 1')

	const dticket = page.locator('.check-line').filter({
		has: page.locator('.check-label', { hasText: 'Deutschlandticket' }),
	})
	await expect(dticket.locator('.check-saving')).toHaveText('−90,00 €', { timeout: 60_000 })
	await expect(dticket.locator('.check-note'))
		.toHaveText('Nahverkehr mit D-Ticket · Restpreis 70,00 € statt 160,00 €')
	await expect(dticket).not.toContainText('deckt diese Züge nicht')
})

test('a D-Ticket holder pays only the ICE before a final regional leg', async ({ page }) => {
	test.setTimeout(120_000)
	const fareRequests = await openFareApp(page, { combined: 'regional-last' })
	await searchFixedDay(page, async () => {
		await openOptions(page)
		await page.getByLabel('D-Ticket vorhanden für Person 1').check()
		await applyOptions(page)
	})
	const combined = page.locator('li.connection').filter({ hasText: 'ICE 1' })
	await expect(combined.first()).toBeVisible({ timeout: 30_000 })
	await expect(combined.first()).toContainText('RE 1')
	const choose = combined.first().getByRole('button', { name: 'Wählen' })
	if (await choose.count() > 0) await choose.click()
	await page.getByRole('button', { name: 'Weiter zur Übersicht' }).click()

	await expect(page.locator('.trip-total-value')).toHaveText('70,00 €', { timeout: 60_000 })
	const dticket = page.locator('.check-line').filter({
		has: page.locator('.check-label', { hasText: 'Deutschlandticket' }),
	})
	await expect(dticket.locator('.check-saving')).toHaveText('−90,00 €')
	await expect(dticket.locator('.check-note'))
		.toHaveText('Nahverkehr mit D-Ticket · Restpreis 70,00 € statt 160,00 €')
	const summaryRequests = fareRequests.filter(request => request.endpoint === 'fahrplan')
	expect(summaryRequests.some(request => request.deutschlandTicketVorhanden === true)).toBe(true)
	expect(summaryRequests.some(request => request.nurDeutschlandTicketVerbindungen === true)).toBe(false)
})

/**
 * Every control under Reisende & Tickets, read back from the request DB gets.
 * The day fixture answers second class whatever is asked, so the day step is
 * not the evidence here - the recorded body is.
 */
test('every search option reaches the DB request', async ({ page }) => {
	test.setTimeout(60_000)
	const fareRequests = await openFareApp(page)
	await searchFixedDay(page, async () => {
		await page.getByRole('checkbox', { name: 'Nur direkt' }).check()
		await openOptions(page)
		await page.getByRole('button', { name: '1. Klasse', exact: true }).click()
		await page.getByRole('button', { name: 'Person hinzuf\u00fcgen' }).click()
		await page.getByLabel('BahnCard f\u00fcr Person 1').selectOption('BC25_2')
		await page.getByLabel('Alter / Reisender f\u00fcr Person 2').selectOption('SENIOR')
		await page.getByRole('checkbox', { name: 'Fahrradmitnahme' }).check()
		await applyOptions(page)
		await openConnections(page)
		await page.getByRole('combobox', { name: 'Mindest-Umsteigezeit', exact: true }).selectOption('30')
		await page.getByRole('checkbox', { name: /DB-Suche nach Ankunft/ }).check()
		await page.getByRole('button', { name: 'Fernverkehr', exact: true }).click()
		await applyOptions(page)

		const summary = optionsRow(page)
		await expect(summary).toContainText('1 Erwachsener, 1 Senior')
		await expect(summary).toContainText('BC 25')
		await expect(summary).toContainText('1. Klasse')
		await expect(page.getByRole('button', { name: /Verbindungen & Filter/ })).toContainText('direkt')
		await expect(summary).toContainText('Fahrrad')
		await expect(page.getByRole('checkbox', { name: 'Nur ICE' })).not.toBeChecked()
		await expect(page.getByRole('checkbox', { name: 'Nur direkt' })).toBeChecked()
	})

	await expect.poll(() => fareRequests.filter(request => request.endpoint === 'tagesbestpreis').length)
		.toBeGreaterThan(0)
	const request = fareRequests.find(entry => entry.endpoint === 'tagesbestpreis')
	expect(request).toMatchObject({
		klasse: 'KLASSE_1',
		produktgattungen: ['ICE', 'EC_IC', 'IR'],
		maxUmstiege: 0,
		minUmstiegszeit: 30,
		ankunftSuche: 'ANKUNFT',
		bikeCarriage: true,
		nurDeutschlandTicketVerbindungen: false,
		deutschlandTicketVorhanden: false,
	})
	expect(request?.reisende).toEqual([
		{ typ: 'ERWACHSENER', ermaessigungen: [{ art: 'BAHNCARD25', klasse: 'KLASSE_2' }], alter: [], anzahl: 1 },
		{ typ: 'SENIOR', ermaessigungen: [{ art: 'KEINE_ERMAESSIGUNG', klasse: 'KLASSENLOS' }], alter: [], anzahl: 1 },
	])
})

/**
 * Profil's Suchstandards seed the next search: the form reads them, the day
 * request carries them, and they survive in storage. The day request never
 * carries the Deutschlandticket itself - only the summary's probe does.
 */
test('profile defaults seed the next search and its request', async ({ page }) => {
	test.setTimeout(60_000)
	const fareRequests = await openFareApp(page)
	await page.getByRole('tab', { name: 'Profil' }).click()
	// Scoped: the Suche tab stays mounted behind Profil with the same traveller
	// controls, so an unscoped label would match both.
	const profil = page.getByRole('region', { name: 'Profil' })
	await expect(profil.getByRole('heading', { name: 'Profil' })).toBeVisible()

	// PR2: Reisende & Klasse is one sheet below the overview row that names
	// the current value.
	await profil.getByRole('button', { name: /^Reisende & Klasse/ }).click()
	const reisende = page.getByRole('dialog', { name: 'Reisende & Klasse' })
	const standardklasse = reisende.getByRole('group', { name: 'Standardklasse' })
	await standardklasse.getByRole('button', { name: '1. Klasse' }).click()
	await expect(standardklasse.getByRole('button', { name: '1. Klasse' })).toHaveAttribute('aria-pressed', 'true')
	await reisende.getByLabel('D-Ticket vorhanden f\u00fcr Person 1').check()
	await personChip(reisende, 1, 'card').click()
	await reisende.getByRole('option', { name: 'BahnCard 50, 1. Kl.' }).click()
	await reisende.getByRole('checkbox', { name: 'Fahrradmitnahme als Standard' }).check()
	await reisende.getByRole('button', { name: 'Fertig' }).click()
	await expect(profil.getByRole('button', { name: /^Reisende & Klasse/ }))
		.toContainText('1 Erwachsener \u00b7 BC 50 \u00b7 D-Ticket \u00b7 Fahrrad \u00b7 1. Klasse')

	const standardfilter = profil.getByRole('button', { name: /^Standardfilter/ })
	// Night trains show by default since 1.18.0; no filter ships active.
	await expect(standardfilter).toContainText('keine')
	await standardfilter.click()
	const filters = page.getByRole('dialog', { name: 'Standardfilter' })
	await expect(filters.getByRole('group', { name: 'Fahrt über Mitternacht' }).getByRole('button', { name: 'egal' }))
		.toHaveAttribute('aria-pressed', 'true')
	await filters.getByRole('checkbox', { name: 'Ohne Bus und SEV' }).check()
	await filters.getByRole('button', { name: 'Fertig' }).click()
	await expect(standardfilter).toContainText('ohne Bus und SEV')

	await page.getByRole('tab', { name: 'Suche' }).click()
	const summary = optionsRow(page)
	await expect(summary).toContainText('BC 50')
	await expect(summary).toContainText('1. Klasse')
	await expect(summary).toContainText('1 mit D-Ticket')
	await expect(summary).toContainText('Fahrrad')
	await openOptions(page)
	await expect(page.getByLabel('D-Ticket vorhanden f\u00fcr Person 1')).toBeChecked()
	await expect(page.getByLabel('BahnCard f\u00fcr Person 1')).toHaveValue('BC50_1')
	await expect(page.getByRole('button', { name: '1. Klasse', exact: true })).toHaveAttribute('aria-pressed', 'true')
	await expect(page.getByRole('checkbox', { name: 'Fahrradmitnahme' })).toBeChecked()
	await page.getByRole('button', { name: 'Schlie\u00dfen' }).click()

	await searchFixedDay(page)
	// The holder's day probe is a second-class request; the search itself is the
	// first-class one, and that is the body the defaults must have reached.
	await expect.poll(() => fareRequests.some(request =>
		request.endpoint === 'tagesbestpreis' && request.klasse === 'KLASSE_1')).toBe(true)
	const request = fareRequests.find(entry => entry.endpoint === 'tagesbestpreis' && entry.klasse === 'KLASSE_1')
	expect(request).toMatchObject({
		bikeCarriage: true,
		nurDeutschlandTicketVerbindungen: false,
		deutschlandTicketVorhanden: false,
	})
	expect(request?.reisende).toEqual([
		{ typ: 'ERWACHSENER', ermaessigungen: [{ art: 'BAHNCARD50', klasse: 'KLASSE_1' }], alter: [], anzahl: 1 },
	])

	// Stored, not just held in React state. `openFareApp` clears storage on every
	// load, so persistence is read from the key itself rather than via a reload.
	await expect.poll(() => page.evaluate(() => {
		const state = JSON.parse(localStorage.getItem('bahnsparer.state') ?? '{}') as {
			settings?: { defaults?: {
				firstClass?: boolean
				bikeCarriage?: boolean
				travellers?: Array<{ bahncard?: string | null, deutschlandTicket?: boolean }>
				filters?: { excludeBus?: boolean, overnight?: string }
			} }
		}
		const defaults = state.settings?.defaults
		return defaults === undefined ? null : {
			firstClass: defaults.firstClass,
			bikeCarriage: defaults.bikeCarriage,
			bahncard: defaults.travellers?.[0]?.bahncard,
			deutschlandTicket: defaults.travellers?.[0]?.deutschlandTicket,
			excludeBus: defaults.filters?.excludeBus,
			overnight: defaults.filters?.overnight,
		}
	})).toEqual({
		firstClass: true,
		bikeCarriage: true,
		bahncard: 'BC50_1',
		deutschlandTicket: true,
		excludeBus: true,
		// Night trains show by default since 1.18.0; the profile never wrote it.
		overnight: 'any',
	})
})

test('day views stay out of Suche, reuse fares and load only additional selected weekdays', async ({ page }) => {
	test.setTimeout(120_000)
	await openFareApp(page, { tickingNow: new Date('2026-09-30T08:00:00Z').getTime(), travelDay: '2026-10-01' })
	const requested: string[] = []
	await page.route('**/__db_relay?**', async route => {
		const target = new URL(new URL(route.request().url()).searchParams.get('url') ?? 'https://invalid.test')
		if (!target.pathname.endsWith('/tagesbestpreis')) { await route.fallback(); return }
		const body = JSON.parse(route.request().postData() ?? '{}') as { anfrageZeitpunkt?: string, klasse?: string }
		const day = body.anfrageZeitpunkt?.slice(0, 10) ?? '2026-10-01'
		if (body.klasse === 'KLASSE_2') requested.push(day)
		await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'x-upstream-status': '201' }, body: fareFixtureFor(day) })
	})
	await page.getByRole('tab', { name: 'Profil' }).click()
	await page.getByRole('button', { name: /^Tagesansicht/ }).click()
	await page.getByRole('dialog', { name: 'Tagesansicht' }).getByRole('button', { name: 'Liste', exact: true }).click()
	await page.getByRole('button', { name: 'Fertig', exact: true }).click()
	await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('bahnsparer.state') ?? '{}').settings?.dayView)).toBe('list')
	await page.getByRole('tab', { name: 'Suche' }).click()
	await expect(page.locator('.day-view-switch')).toHaveCount(0)
	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByText('Berlin Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('M\u00fcnchen')
	await page.getByText('M\u00fcnchen Hbf', { exact: true }).click()
	await page.getByRole('button', { name: /Preise f\u00fcr 7 Tage suchen/ }).click()
	await expect(page.getByRole('button', { name: 'Ansicht und Reisetage: Liste' })).toBeVisible({ timeout: 45_000 })
	await expect(page.locator('.fare-list-row')).toHaveCount(7)
	const before = requested.length
	await page.getByRole('button', { name: 'Ansicht und Reisetage: Liste' }).click()
	let sheet = page.getByRole('dialog', { name: 'Ansicht', exact: true })
	await sheet.getByRole('button', { name: 'Kalender', exact: true }).click()
	await sheet.getByRole('button', { name: '\u00dcbernehmen', exact: true }).click()
	await page.getByRole('tab', { name: 'Profil' }).click()
	await expect(page.getByRole('button', { name: /^Tagesansicht/ })).toContainText('Liste')
	await page.getByRole('tab', { name: 'Suche' }).click()
	await page.getByRole('button', { name: 'Ansicht und Reisetage: Kalender' }).click()
	sheet = page.getByRole('dialog', { name: 'Ansicht', exact: true })
	await sheet.getByRole('button', { name: 'Liste', exact: true }).click()
	await sheet.getByRole('button', { name: 'Sa & So' }).click()
	await sheet.getByRole('button', { name: '\u00dcbernehmen', exact: true }).click()
	await expect(page.locator('.fare-list-row')).toHaveCount(2)
	expect(requested.length).toBe(before)
	await page.getByRole('button', { name: 'Weitere Tage laden', exact: true }).click()
	await page.getByRole('button', { name: '7 Reisetage laden', exact: true }).click()
	await expect(page.locator('.fare-list-row')).toHaveCount(9)
	await expect(page.getByRole('button', { name: 'Weitere Tage laden', exact: true })).toHaveCount(0)
	await expect.poll(() => requested.length).toBe(before + 7)
	await expect(page.locator('.day-load-status')).toHaveCount(0, { timeout: 45_000 })
	expect(requested.slice(before)).toEqual(expect.arrayContaining([
		'2026-10-10', '2026-10-11', '2026-10-17', '2026-10-18', '2026-10-24', '2026-10-25', '2026-10-31',
	]))
	await page.getByRole('button', { name: /Preis f\u00fcr diesen Zeitraum beobachten/ }).click()
	await page.getByRole('dialog', { name: 'Preis beobachten' }).getByRole('button', { name: 'Beobachten', exact: true }).click()
	await expect.poll(() => page.evaluate(() => {
		const watches = JSON.parse(localStorage.getItem('bahnsparer.watches') ?? '[]') as Array<{ dates?: string[] }>
		return watches[0]?.dates
	})).toEqual(['2026-10-03', '2026-10-04', '2026-10-10', '2026-10-11', '2026-10-17', '2026-10-18', '2026-10-24', '2026-10-25', '2026-10-31'])
	await page.getByRole('button', { name: 'Suche', exact: true }).click()
	await expect(page.getByRole('button', { name: /Preise f\u00fcr 7 Tage suchen/ })).toBeVisible()
	await expect(page.locator('.day-view-switch')).toHaveCount(0)
	await page.getByRole('button', { name: /Preise f\u00fcr 7 Tage suchen/ }).click()
	await expect(page.getByRole('button', { name: 'Ansicht und Reisetage: Liste' })).toBeVisible({ timeout: 45_000 })
	await expect(page.locator('.fare-list-row')).toHaveCount(7)
})

/**
 * A filter is instant and free: the day list narrows from the fares already in
 * memory, and DB is not asked again. The fixture departs at 05:36, 06:36,
 * 07:36, 08:36, 11:37 and 12:37. The symmetric departure/arrival windows keep
 * exactly the two afternoon arrivals.
 */
test('a search filter narrows the day list without a new request', async ({ page }) => {
	test.setTimeout(60_000)
	const fareRequests = await openFareApp(page)
	await searchFixedDay(page)

	const rows = page.locator('li.connection')
	await expect(rows.filter({ hasText: '05:36' })).toBeVisible({ timeout: 30_000 })
	await expect(rows.filter({ hasText: '08:36' })).toBeVisible()
	// The opened day is still completing its comparison layers; count requests
	// only once the picker reports itself settled.
	await expect(page.locator('.picker')).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
	const before = fareRequests.length

	// No filter ships active (night trains show by default since 1.18.0).
	const filterButton = page.getByRole('button', { name: /^Filter/ })
	await expect(filterButton).toHaveAttribute('aria-label', 'Filter')
	await filterButton.click()
	const sheet = page.getByRole('dialog', { name: 'Filter' })
	await expect(sheet).toBeVisible()
	const earliest = sheet.getByLabel('Abfahrt fr\u00fchestens')
	await earliest.fill('08:00')
	await earliest.blur()
	const arrivalFrom = sheet.getByLabel('Ankunft fr\u00fchestens')
	const arrivalTo = sheet.getByLabel('Ankunft sp\u00e4testens')
	await arrivalFrom.fill('14:00')
	await arrivalFrom.blur()
	await arrivalTo.fill('20:00')
	await arrivalTo.blur()
	// A draft: the sheet's primary counts what it would show, and the list
	// changes only once it is tapped (2026-08 design).
	await expect(sheet.getByRole('button', { name: /Verbindungen? zeigen/ })).toContainText(/^\d+ Verbindung/)
	await expect(rows.filter({ hasText: '05:36' })).toHaveCount(1)
	await sheet.getByRole('button', { name: /Verbindungen? zeigen/ }).click()
	await expect(sheet).toBeHidden()
	await expect(rows.filter({ hasText: '05:36' })).toHaveCount(0)
	await expect(filterButton).toHaveAttribute('aria-label', 'Filter (2)')
	// The active filters stand above the list as chips, each removable on its own.
	await expect(page.getByRole('button', { name: 'Abfahrt ab 08:00 entfernen' })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Ankunft 14:00–20:00 entfernen' })).toBeVisible()
	for (const hidden of ['05:36', '06:36', '07:36']) {
		await expect(rows.filter({ hasText: hidden })).toHaveCount(0)
	}
	await expect(rows.filter({ hasText: '08:36' })).toHaveCount(0)
	await expect(rows.filter({ hasText: '11:37' })).toHaveCount(2)
	await expect(rows.filter({ hasText: '12:37' })).toBeVisible()
	expect(fareRequests.length).toBe(before)

	await filterButton.click()
	await sheet.getByRole('button', { name: 'Zur\u00fccksetzen', exact: true }).click()
	await sheet.getByRole('button', { name: /Verbindungen? zeigen/ }).click()
	await expect(sheet).toBeHidden()
	await expect(filterButton).toHaveAttribute('aria-label', 'Filter')
	await expect(rows.filter({ hasText: '05:36' })).toBeVisible()
	expect(fareRequests.length).toBe(before)
})

/**
 * The Tag step carries the Zug step's filter trigger and chips. Applying
 * recomputes the loaded days in place: DB is not asked again, the quality
 * fields (a day cell has no delay data) are not offered, and a filter that
 * matches nothing says so instead of leaving a calendar of dashes.
 */
test('the Tag step filters the loaded days without a new request', async ({ page }) => {
	test.setTimeout(90_000)
	const fareRequests = await openFareApp(page, { tickingNow: new Date('2026-09-30T08:00:00Z').getTime(), travelDay: '2026-10-01' })
	await page.getByLabel('Startbahnhof').fill('Berlin')
	await page.getByText('Berlin Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('M\u00fcnchen')
	await page.getByText('M\u00fcnchen Hbf', { exact: true }).click()
	await page.getByRole('button', { name: /Preise f\u00fcr 7 Tage suchen/ }).click()
	const dayFilters = page.locator('.day-filters')
	const trigger = dayFilters.getByRole('button', { name: /^Filter/ })
	await expect(trigger).toBeVisible({ timeout: 45_000 })
	await expect(page.locator('.day-load-status')).toHaveCount(0, { timeout: 45_000 })
	// Side by side the opened day's trains and its comparison layers load too;
	// count requests only once that picker has settled.
	await expect(page.locator('.picker[aria-busy="true"]')).toHaveCount(0, { timeout: 45_000 })
	const before = fareRequests.length

	await trigger.click()
	const sheet = page.getByRole('dialog', { name: 'Filter' })
	await expect(sheet).toBeVisible()
	await expect(sheet.getByText(/Zuverl\u00e4ssigkeit mind|P\u00fcnktlichkeit je Zug/)).toHaveCount(0)
	const earliest = sheet.getByLabel('Abfahrt fr\u00fchestens')
	await earliest.fill('12:00')
	await earliest.blur()
	await sheet.getByRole('button', { name: 'Anwenden', exact: true }).click()
	await expect(sheet).toBeHidden()
	await expect(dayFilters.getByRole('button', { name: 'Abfahrt ab 12:00 entfernen' })).toBeVisible()
	await expect(trigger).toHaveAttribute('aria-label', 'Filter (1)')
	await expect(page.getByText('Keine Verbindung im Zeitraum passt zu den gew\u00e4hlten Filtern.')).toHaveCount(0)
	// The calendar recomputed from the loaded days; DB heard nothing.
	expect(fareRequests.length).toBe(before)

	// Pick a day explicitly before filtering everything away, so we prove pickedDay
	// is revalidated and forward navigation cannot stay enabled for an unavailable day.
	await page.locator('button.fare-cell.is-tappable').first().click()
	const forwardButton = page.locator('.trip-nav button')
	await expect(forwardButton).toBeEnabled()

	await trigger.click()
	await earliest.fill('23:00')
	await earliest.blur()
	await sheet.getByRole('button', { name: 'Anwenden', exact: true }).click()
	await expect(page.getByText('Keine Verbindung im Zeitraum passt zu den gew\u00e4hlten Filtern.')).toBeVisible()
	await expect(forwardButton).toBeDisabled()

	await dayFilters.getByRole('button', { name: 'Abfahrt ab 23:00 entfernen' }).click()
	await expect(trigger).toHaveAttribute('aria-label', 'Filter')
	await expect(page.getByText('Keine Verbindung im Zeitraum passt zu den gew\u00e4hlten Filtern.')).toHaveCount(0)
	await expect(forwardButton).toBeEnabled()
})

/**
 * A price alarm's filter sheet leaves out what the background run cannot
 * check (punctuality, reliability) and its card names every filter it keeps -
 * the detour limit and a switched-off provider included.
 */
test('Preise names detour and provider filters and edits them without quality fields', async ({ page }, testInfo) => {
	const wide = testInfo.project.name === 'tablet'
	await openApp(page, {
		watches: [{
			...WATCHES[0],
			filters: { ...FILTERS, maxExtraDurationMinutes: 60, hiddenOperators: ['flix'] },
		}],
	})
	await page.getByRole('tab', { name: /Preise/ }).click()
	const row = page.locator(wide ? '.watch-pick' : 'details.watch-row.is-active')
		.filter({ hasText: 'Berlin Hbf \u2192 M\u00fcnchen Hbf' })
	if (wide) await row.click()
	else await row.locator('> summary').click()
	const card = wide ? page.locator('.watch-pane') : row
	await expect(card.getByLabel('Filter dieses Preisalarms')).toContainText('Umweg bis 1 h')
	await expect(card.getByLabel('Filter dieses Preisalarms')).toContainText('ohne FlixTrain')
	await card.getByRole('button', { name: 'Filter bearbeiten' }).click()
	const sheet = page.getByRole('dialog', { name: 'Filter' })
	await expect(sheet.getByLabel(/zus\u00e4tzliche Fahrzeit/)).toBeVisible()
	await expect(sheet.getByText(/Zuverl\u00e4ssigkeit mind|P\u00fcnktlichkeit je Zug/)).toHaveCount(0)
})

/**
 * A first-class SEARCH, where the app has no comparison row to hang the warning
 * on and DB marks the upgrade in no way at all.
 *
 * Verified against int.bahn.de on 2026-08-20: an upgrade fare and a genuine
 * first-class ICE fare both arrive as `{abPreis, klasse: KLASSE_1,
 * teilpreis: false}`, byte for byte. Before the fare ladder was consulted here,
 * the day rendered twelve rows of "12,90 EUR - 1. Klasse" and the traveller was
 * short a second-class ticket (6,99-17,99 EUR on that route) at the checkout.
 */
test('a first-class search says when the fare is only an upgrade', async ({ page }) => {
	test.setTimeout(60_000)
	const ladderRequests: string[] = []
	await page.route('**/*', async route => {
		const requestUrl = new URL(route.request().url())
		if (requestUrl.origin !== E2E_ORIGIN) {
			await route.abort('blockedbyclient')
			return
		}
		if (requestUrl.pathname !== '/__db_relay') {
			await route.continue()
			return
		}
		const target = new URL(requestUrl.searchParams.get('url') ?? 'https://invalid.test')
		const json = (body: string) => route.fulfill({
			status: 200,
			contentType: 'application/json',
			headers: { 'x-upstream-status': '200' },
			body,
		})
		if (target.pathname.endsWith('/orte')) {
			const bochum = target.searchParams.get('suchbegriff')?.includes('Bochum') === true
			return json(JSON.stringify([bochum
				? { id: 'A=1@O=Bochum Hbf@L=8000041@p=1@', extId: '8000041', name: 'Bochum Hbf' }
				: { id: 'A=1@O=M\u00fcnster(Westf)Hbf@L=8000263@p=1@', extId: '8000263', name: 'M\u00fcnster(Westf)Hbf' }]))
		}
		if (target.pathname.endsWith('/tagesbestpreis')) {
			return json(retimed(UPGRADE_FIXTURE, UPGRADE_FIXTURE_DAY, TRAVEL_DAY))
		}
		if (target.pathname.endsWith('/recon')) {
			ladderRequests.push(route.request().postData() ?? '')
			return json(retimed(UPGRADE_LADDER, UPGRADE_FIXTURE_DAY, TRAVEL_DAY))
		}
		return json('{}')
	})
	await page.addInitScript(now => {
		localStorage.clear()
		localStorage.setItem('bahnsparer.state', JSON.stringify({
			onboardedAt: now,
		}))
	}, FIXED_NOW)
	await page.goto(`${E2E_ORIGIN}/`)
	await expect(page.getByRole('tab', { name: 'Suche' })).toHaveAttribute('aria-selected', 'true')

	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, TRAVEL_DAY)
	await openOptions(page)
	await page.getByRole('button', { name: '1. Klasse', exact: true }).click()
	await applyOptions(page)
	// Keep every fixture train in this fare-completeness test.
	await openConnections(page)
	await page.getByRole('button', { name: 'Umweg bis 1 h aufheben' }).click()
	await applyOptions(page)
	await page.getByLabel('Startbahnhof').fill('Bochum')
	await page.getByText('Bochum Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('M\u00fcnster')
	await page.getByText('M\u00fcnster(Westf)Hbf', { exact: true }).click()
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()

	await expect(page.getByRole('region', { name: 'Suchergebnis' })).toBeVisible({ timeout: 30_000 })

	const flagged = page.locator('li.connection.is-upgrade-only').filter({ hasText: 'Nur Aufpreis' })
	await expect(flagged).toHaveCount(1)
	await expect(flagged.getByText('Nur Aufpreis')).toBeVisible()
	await expect(flagged.getByText(/Ein Ticket der 2\. Klasse ist zus\u00e4tzlich n\u00f6tig/)).toBeVisible()
	// The row still states DB's own price - the app adds the condition, it does
	// not invent a total it cannot know.
	await expect(flagged.locator('.connection-price')).toHaveText('12,90 \u20ac')
	// Other rows have not been matched to a recon fare and therefore fail closed
	// instead of being presented as confirmed first-class tickets.
	await expect(page.locator('li.connection.is-upgrade-only').filter({
		hasText: 'Nicht best\u00e4tigt',
	})).toHaveCount(2)

	// One recon identifies the upgrade; one exact second-class recon tries to
	// complete its total. This remains bounded to the row the trip would use,
	// rather than one request for every connection on the day.
	expect(ladderRequests).toHaveLength(2)
	expect(ladderRequests.map(body => JSON.parse(body).klasse)).toEqual(['KLASSE_1', 'KLASSE_2'])
})

for (const complete of [true, false]) {
	test(`a flexible first-class calendar ${complete ? 'compares complete totals automatically' : 'keeps unknown totals selectable'}`, async ({ page }, testInfo) => {
		test.setTimeout(90_000)
		const errors: string[] = []
		page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
		await openFareApp(page)
		await page.route('**/__db_relay?**', async route => {
			const url = new URL(route.request().url())
			const target = new URL(url.searchParams.get('url') ?? 'https://invalid.test')
			const body = JSON.parse(route.request().postData() ?? '{}')
			const day = String(body.anfrageZeitpunkt ?? body.reiseDatum ?? TRAVEL_DAY).slice(0, 10)
			const json = (value: unknown) => route.fulfill({ status: 200, contentType: 'application/json',
				headers: { 'x-upstream-status': '200' }, body: JSON.stringify(value) })
			if (target.pathname.endsWith('/orte')) return json([target.searchParams.get('suchbegriff')?.includes('Bochum')
				? { id: 'A=1@O=Bochum Hbf@L=8000041@', extId: '8000041', name: 'Bochum Hbf' }
				: { id: 'A=1@O=M\u00fcnster(Westf)Hbf@L=8000263@', extId: '8000263', name: 'M\u00fcnster(Westf)Hbf' }])
			if (target.pathname.endsWith('/tagesbestpreis')) {
				const result = JSON.parse(retimed(UPGRADE_FIXTURE, UPGRADE_FIXTURE_DAY, day))
				const interval = result.intervalle[0]
				interval.verbindungen = [interval.verbindungen[0]]
				if (complete) {
					// A distinct synthetic ICE must also have distinct scheduled times:
					// samePhysicalConnection deliberately recognizes provider aliases.
					const ice = JSON.parse(JSON.stringify(interval.verbindungen[0]), (_key, value) =>
						typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)
							? new Date(Date.parse(value) + 3_600_000).toISOString() : value)
					ice.verbindung.tripId = 'synthetic-complete-ice'
					ice.abPreis.betrag = 17.99
					ice.verbindung.ctxRecon = 'complete-first-class-ice'
					for (const section of ice.verbindung.verbindungsAbschnitte) {
						section.verkehrsmittel.produktGattung = 'ICE'
						section.verkehrsmittel.name = 'ICE 100'
						section.verkehrsmittel.nummer = '100'
						section.verkehrsmittel.kategorie = 'ICE'
					}
					interval.verbindungen.push(ice)
				}
				return json(result)
			}
			if (target.pathname.endsWith('/recon')) {
				if (body.klasse === 'KLASSE_2' && !complete) return json({ verbindungen: [] })
				const result = JSON.parse(retimed(UPGRADE_LADDER, UPGRADE_FIXTURE_DAY, day))
				if (body.klasse === 'KLASSE_2' || body.ctxRecon === 'complete-first-class-ice') {
					for (const journey of result.verbindungen) for (const offer of journey.reiseAngebote) {
						offer.name = body.klasse === 'KLASSE_2' ? 'EinzelTicket NRW' : 'Super Sparpreis'
						offer.klasse = body.klasse
						offer.preis.betrag = body.klasse === 'KLASSE_2' ? 25.8 : 17.99
						offer.konditionsAnzeigen = []
						for (const fare of offer.hinfahrt.fahrtAngebote) {
							fare.name = body.klasse === 'KLASSE_2' ? 'EinzelTicket NRW' : 'Super Sparpreis'
							fare.klasse = body.klasse
							fare.preis.betrag = body.klasse === 'KLASSE_2' ? 25.8 : 17.99
							fare.konditionsAnzeigen = []
						}
					}
				}
				return json(result)
			}
			await route.fallback()
		})
		await openOptions(page)
		await page.getByRole('button', { name: '1. Klasse', exact: true }).click()
		await applyOptions(page)
		await page.getByLabel('Startbahnhof').fill('Bochum')
		await page.getByText('Bochum Hbf', { exact: true }).click()
		await page.getByLabel('Zielbahnhof').fill('M\u00fcnster')
		await page.getByText('M\u00fcnster(Westf)Hbf', { exact: true }).click()
		await page.getByRole('button', { name: /Preise f\u00fcr \d+ Tage suchen/ }).click()
		const cell = complete ? page.getByRole('button', { name: /17,99 Euro/ }).first()
			: page.getByRole('button', { name: /Gesamtpreis nicht ermittelbar/ }).first()
		await expect(cell).toBeVisible({ timeout: 60_000 })
		await cell.click()
		await expect(page.locator('.scan-progress')).toHaveCount(0, { timeout: 60_000 })
		if (testInfo.project.name === 'phone') await expect(page.getByRole('button', { name: /Verbindungen am .* zeigen/ })).toBeVisible({ timeout: 60_000 })
		await expect(page.getByRole('button', { name: /12,90 Euro/ })).toHaveCount(0)
		await page.locator('.fare-grid').evaluate(element => Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))))
		if (testInfo.project.name === 'tablet' && complete) await expect(page.locator('li.connection').filter({ hasText: '25,80' }).getByText('1. Klasse gesamt')).toBeVisible({ timeout: 30_000 })
		if (testInfo.project.name === 'tablet' && !complete) await expect(page.locator('li.connection').getByText(/Der Gesamtpreis konnte nicht ermittelt werden/)).toBeVisible({ timeout: 30_000 })
		await page.screenshot({ path: testInfo.outputPath(`calendar-${complete ? 'complete' : 'unknown'}.png`), fullPage: true })
		writeFileSync(testInfo.outputPath(`calendar-${complete ? 'complete' : 'unknown'}.html`), await page.locator('main').evaluate(element => element.innerHTML))
		await openChosenDay(page)
		await expect(page.locator('li.connection').first()).toBeVisible({ timeout: 30_000 })
		await expect(page.locator('.picker')).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
		expect(errors.filter(message => message.includes('Maximum update depth'))).toEqual([])
	})
}

/**
 * The second station, end to end in a browser.
 *
 * The claim being verified is a budget one as much as a visual one: naming a
 * second station must cost exactly ONE extra request, spent when a day is
 * opened, and never a second calendar scan. A round trip over 14 days with two
 * stations would be ~57 requests in one burst, which is the measured point
 * where DB empties its token bucket and answers 429 (bahnsparer-db-api.md).
 */
test('a second destination is compared per opened day, not scanned as a calendar', async ({ page }) => {
	test.setTimeout(60_000)
	/** The same recorded day, repriced, so the second station is visibly cheaper. */
	const cheaperBy = (fixture: string, factor: number): string => {
		const parsed = JSON.parse(fixture) as {
			intervalle: Array<{
				preis?: { betrag: number }
				verbindungen?: Array<{ abPreis?: { betrag: number } }>
			}>
		}
		for (const interval of parsed.intervalle) {
			if (interval.preis) interval.preis.betrag = Math.round(interval.preis.betrag * factor * 100) / 100
			for (const offer of interval.verbindungen ?? []) {
				if (offer.abPreis) offer.abPreis.betrag = Math.round(offer.abPreis.betrag * factor * 100) / 100
			}
		}
		return JSON.stringify(parsed)
	}

	const fareRequests: string[] = []
	await page.route('**/*', async route => {
		const requestUrl = new URL(route.request().url())
		if (requestUrl.origin !== E2E_ORIGIN) {
			await route.abort('blockedbyclient')
			return
		}
		if (requestUrl.pathname !== '/__db_relay') {
			await route.continue()
			return
		}
		const target = new URL(requestUrl.searchParams.get('url') ?? 'https://invalid.test')
		const json = (body: string) => route.fulfill({
			status: 200,
			contentType: 'application/json',
			headers: { 'x-upstream-status': '200' },
			body,
		})
		if (target.pathname.endsWith('/orte')) {
			const term = target.searchParams.get('suchbegriff') ?? ''
			const station = term.includes('M\u00fcnchen')
				? { id: 'A=1@O=M\u00fcnchen Hbf@L=8000261@p=1@', extId: '8000261', name: 'M\u00fcnchen Hbf' }
				: term.includes('Bensheim')
					? { id: 'A=1@O=Bensheim@L=8000033@p=1@', extId: '8000033', name: 'Bensheim' }
					: { id: 'A=1@O=B\u00fcrstadt@L=8000064@p=1@', extId: '8000064', name: 'B\u00fcrstadt' }
			return json(JSON.stringify([station]))
		}
		if (target.pathname.endsWith('/tagesbestpreis')) {
			const body = route.request().postData() ?? ''
			fareRequests.push(body)
			const day = fareFixtureFor(TRAVEL_DAY)
			// Half price to the second station, so the row has a real difference
			// to state rather than "same price".
			return json(body.includes('8000064') ? cheaperBy(day, 0.5) : day)
		}
		return json('{}')
	})
	await page.addInitScript(now => {
		localStorage.clear()
		localStorage.setItem('bahnsparer.state', JSON.stringify({
			onboardedAt: now,
		}))
	}, FIXED_NOW)
	await page.goto(`${E2E_ORIGIN}/`)
	await expect(page.getByRole('tab', { name: 'Suche' })).toHaveAttribute('aria-selected', 'true')

	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, TRAVEL_DAY)
	await page.getByLabel('Startbahnhof').fill('M\u00fcnchen')
	await page.getByText('M\u00fcnchen Hbf', { exact: true }).click()

	// The plus remains discoverable in the empty form instead of appearing only
	// after the first destination has been selected.
	await expect(page.getByRole('button', { name: 'Weiteres Ziel hinzuf\u00fcgen' })).toBeVisible()
	await page.getByLabel('Zielbahnhof').fill('Bensheim')
	await page.getByText('Bensheim', { exact: true }).click()

	await page.getByRole('button', { name: 'Weiteres Ziel hinzuf\u00fcgen' }).click()
	await page.getByLabel('Zweiter Zielbahnhof').fill('B\u00fcrstadt')
	await page.getByText('B\u00fcrstadt', { exact: true }).click()
	await expect(page.getByText(/Der Kalender zeigt Preise nach Bensheim\. Das zweite Ziel erscheint in der Verbindungsliste\./))
		.toBeVisible()
	await expect(page.getByRole('button', { name: 'Zweites Ziel entfernen' })).toBeVisible()

	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()
	await expect(page.getByRole('region', { name: 'Suchergebnis' })).toBeVisible({ timeout: 30_000 })
	// The fares on screen are the NAMED station's, and the summary says so.
	await expect(page.getByText('B\u00fcrstadt im Vergleich').first()).toBeVisible()

	const comparison = page.locator('li.connection.is-station-comparison')
	await expect(comparison).toHaveCount(1)
	await expect(comparison.getByText('Zweites Ziel', { exact: true })).toBeVisible()
	await expect(comparison.getByText(/nach B\u00fcrstadt/)).toBeVisible()
	await expect(comparison.getByText(/weniger als nach Bensheim/)).toBeVisible()
	// Exactly ONE request for the second station bought that whole row - not one
	// per day of the grid, which is the difference between this design and a
	// second calendar scan. Only the second station's own requests are counted:
	// what the named route spends on an opened day is the app's existing
	// behaviour and has nothing to say about this feature.
	expect(fareRequests.filter(body => body.includes('8000064'))).toHaveLength(1)
	// The named route was scanned with its own requests beside that one.
	expect(fareRequests.filter(body => !body.includes('8000064')).length).toBeGreaterThan(0)

	// Choosing it survives into the overview, with its own station.
	await comparison.getByRole('button', { name: 'W\u00e4hlen' }).click()
	await page.getByRole('button', { name: /Weiter zur/ }).click()
	await expect(page.getByRole('region', { name: 'Deine Fahrt' })).toContainText('nach B\u00fcrstadt')
})

test('Preise keeps a paused alert after tab changes and reload', async ({ page }, testInfo) => {
	// The tablet renders the wide layout (PD1): the list selects, the pane
	// beside it holds the card and its tools.
	const wide = testInfo.project.name === 'tablet'
	await openApp(page, { watches: WATCHES })
	await page.getByRole('tab', { name: /Preise/ }).click()

	const row = page.locator(wide ? '.watch-pick' : 'details.watch-row.is-active')
		.filter({ hasText: 'Berlin Hbf → München Hbf' })
	await expect(row).toBeVisible()
	if (wide) await row.click()
	else await row.locator('> summary').click()
	const card = wide ? page.locator('.watch-pane') : row
	await card.getByRole('button', { name: 'Pausieren' }).click()
	await expect.poll(() => page.evaluate(() => {
		const saved = JSON.parse(localStorage.getItem('bahnsparer.watches') ?? '[]') as Array<{ paused?: boolean }>
		return saved[0]?.paused
	})).toBe(true)
	const openPausedCard = async () => {
		const archive = page.locator('.watch-archive')
		await expect(archive.getByText('Pausiert und beendet', { exact: true })).toBeVisible()
		await archive.locator('> summary').click()
		const pausedRow = archive.locator(wide ? '.watch-pick' : '.watch-row').filter({ hasText: 'Berlin Hbf → München Hbf' })
		await expect(pausedRow).toContainText('pausiert')
		if (wide) {
			await pausedRow.click()
			await expect(page.locator('.watch-pane').getByText(/Wird erst nach dem Fortsetzen/)).toBeVisible()
			return
		}
		await expect(pausedRow.locator('> summary').getByRole('button', { name: 'Weiter' })).toBeVisible()
		await pausedRow.locator('> summary').click()
		await expect(pausedRow.getByText(/Wird erst nach dem Fortsetzen/)).toBeVisible()
	}
	await openPausedCard()

	await page.getByRole('tab', { name: 'Fahrten' }).click()
	await page.getByRole('tab', { name: /Preise/ }).click()
	await openPausedCard()
	await page.reload()
	await page.getByRole('tab', { name: /Preise/ }).click()
	await openPausedCard()
})

/**
 * The notification stage of the journey, decided end to end.
 *
 * Everything before this test proves a price is read correctly; this proves the
 * app then does something with it. The watch is seeded with a known price above
 * what the fixture sells and a limit under it, so "Jetzt pruefen" has exactly
 * one honest thing to report - and the same run must NOT report a second time
 * for a price it has already notified about.
 */
test('Preise reports a real fare drop once, and says so on the card', async ({ page }, testInfo) => {
	test.setTimeout(60_000)
	const wide = testInfo.project.name === 'tablet'
	const dropDay = TRAVEL_DAY
	let providerUnavailable = false
	const watches = [{
		id: 'e2e-drop',
		origin: { id: 'A=1@O=Berlin Hbf@', extId: '8098160', name: 'Berlin Hbf' },
		destination: { id: 'A=1@O=M\u00fcnchen Hbf@', extId: '8000261', name: 'M\u00fcnchen Hbf' },
		options: { ...OPTIONS, products: [...OPTIONS.products] },
		filters: FILTERS,
		// Above the 70,99 EUR the fixture sells, so the run finds a new low; the
		// limit sits above that low so the watch is allowed to report it.
		threshold: 99,
		dates: [dropDay],
		createdAt: FIXED_NOW,
		knownPrices: { [dropDay]: 89.99 },
		notifiedPrices: {},
		notifiedRises: {},
		notifiedFlix: {},
		altFares: {},
		cursor: 0,
		lastCheckedAt: null,
		lastSeenAt: {},
		observations: {},
	}]

	await page.route('**/*', async route => {
		const requestUrl = new URL(route.request().url())
		if (requestUrl.origin !== E2E_ORIGIN) {
			await route.abort('blockedbyclient')
			return
		}
		if (requestUrl.pathname !== '/__db_relay') {
			await route.continue()
			return
		}
		const target = new URL(requestUrl.searchParams.get('url') ?? 'https://invalid.test')
		const json = (body: string) => route.fulfill({
			status: 200,
			contentType: 'application/json',
			headers: { 'x-upstream-status': '200' },
			body,
		})
		if (target.pathname.endsWith('/tagesbestpreis')) {
			if (providerUnavailable) return route.fulfill({
				status: 403,
				headers: { 'x-upstream-status': '403' },
				body: 'OPS_BLOCKED',
			})
			return json(fareFixtureFor(dropDay))
		}
		// Flix and every other host stay silent: this test is about DB's own drop.
		return json('{}')
	})
	await page.addInitScript(({ now, seeded }) => {
		localStorage.clear()
		localStorage.setItem('bahnsparer.state', JSON.stringify({ onboardedAt: now }))
		localStorage.setItem('bahnsparer.watches', JSON.stringify(seeded))
		localStorage.setItem('bahnsparer.journeys', '[]')
	}, { now: FIXED_NOW, seeded: watches })
	await page.goto(`${E2E_ORIGIN}/`)

	await page.getByRole('tab', { name: 'Preise' }).click()
	// Exact: with a watch on screen the page also carries "Aktive Preisalarme".
	await expect(page.getByRole('heading', { name: 'Preisalarme', exact: true })).toBeVisible()
	const strip = page.getByRole('region', { name: 'Statistik deiner Preisalarme' })
	await expect(strip.getByText('Aktive Alarme')).toBeVisible()
	await expect(strip.locator('.stat-value').first()).toHaveText('1')

	await page.getByRole('button', { name: 'Jetzt pr\u00fcfen' }).click()
	/*
	 * Scoped to the Preise region, not `.first()`.
	 *
	 * The Suche tab stays MOUNTED behind the others so a trip in progress is not
	 * thrown away, so this status line exists twice in the DOM and the first copy
	 * is the hidden one - an unscoped match resolves and then never becomes
	 * visible, which reads as "the check reported nothing" and is not that.
	 */
	const alerts = page.getByLabel('Preisalarme', { exact: true })
	await expect(alerts.getByText('1 neue Meldung.')).toBeVisible({ timeout: 45_000 })

	// The new low reaches the card, not just the status line.
	const card = page.locator(wide ? '.watch-pick' : 'details.watch-row.is-active').filter({ hasText: 'Berlin Hbf' })
	await expect(card.locator('.watch-row-price')).toContainText('70,99')

	// Checking again finds the same price, which is not news.
	await page.getByRole('button', { name: 'Jetzt pr\u00fcfen' }).click()
	await expect(alerts.getByText('Aktuell nichts Neues.')).toBeVisible({ timeout: 45_000 })

	providerUnavailable = true
	await page.getByRole('button', { name: 'Jetzt pr\u00fcfen' }).click()
	await expect(alerts.getByRole('alert')).toContainText('Die Preispr\u00fcfung ist fehlgeschlagen.')
	await expect(alerts.getByText('Aktuell nichts Neues.')).toHaveCount(0)
	await expect(card.locator('.watch-row-price')).toContainText('70,99')
})

test('Fahrten hides a cancelled DB booking while preserving stored and manual journeys', async ({ page }) => {
	const cancelled = { ...JOURNEYS[0], id: 'cancelled-order',
		source: { ...JOURNEYS[0].source, bookingCancelled: true } }
	const { source: _source, ...manualBase } = JOURNEYS[0]
	const manual = { ...manualBase, id: 'manual-trip',
		legs: [{ ...manualBase.legs[0], from: 'M\u00fcnchen Hbf', to: 'N\u00fcrnberg Hbf' }] }
	await openApp(page, { journeys: [cancelled, manual] })
	await page.getByRole('tab', { name: /Fahrten/ }).click()
	await expect(page.locator('.journey-row').filter({ hasText: 'Hamburg Hbf → Berlin Hbf' })).toHaveCount(0)
	await expect(page.locator('.journey-row').filter({ hasText: 'M\u00fcnchen Hbf → N\u00fcrnberg Hbf' })).toBeVisible()
	const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('bahnsparer.journeys') ?? '[]'))
	expect(stored.map((journey: { id: string }) => journey.id)).toEqual(['cancelled-order', 'manual-trip'])
})

test('Fahrten turns a travelled D-Ticket commute into a weekly alert from the node', async ({ page }) => {
	const commute = {
		id: 'commute', createdAt: Date.parse('2026-08-01T09:00:00+02:00'), farePaidEur: 34.99, lastCheckedAt: null,
		legs: [{
			line: 'RE 1', category: 'RE', number: '1', from: 'Erkner', to: 'Berlin Hbf',
			fromExtId: '8010113', toExtId: '8011160',
			departure: '2026-08-10T06:52:00+02:00', arrival: '2026-08-10T07:16:00+02:00',
			actualArrival: '2026-08-10T07:16:00+02:00', cancelled: false,
		}, {
			line: 'ICE 1507', category: 'ICE', number: '1507', from: 'Berlin Hbf', to: 'Nürnberg Hbf',
			fromExtId: '8011160', toExtId: '8000284',
			departure: '2026-08-10T07:30:00+02:00', arrival: '2026-08-10T10:24:00+02:00',
			actualArrival: '2026-08-10T10:24:00+02:00', cancelled: false,
		}],
	} satisfies TrackedJourney
	const relayed: string[] = []
	page.on('request', request => {
		if (request.url().includes('/__db_relay')) relayed.push(request.url())
	})
	const external = await openApp(page, {
		journeys: [commute],
		settings: { version: 10, defaults: {
			filters: noFilters(),
			travellers: [{ type: 'ERWACHSENER', bahncard: 'BC25_2', deutschlandTicket: true }],
		} },
	})
	await page.getByRole('tab', { name: /Fahrten/ }).click()
	const row = page.locator('.journey-row').filter({ hasText: 'Erkner → Nürnberg Hbf' })
	await row.locator('> summary').click()
	await row.getByRole('button', { name: 'Preis ab Berlin Hbf beobachten' }).click()

	const sheet = page.getByRole('dialog', { name: 'Preisalarm ab Berlin Hbf' })
	await expect(sheet.getByText('ab 07:00 Uhr')).toBeVisible()
	await expect(sheet.getByText('Abfahrt bis 08:00 Uhr')).toBeVisible()
	await expect(sheet.getByRole('button', { name: 'Mo' })).toHaveAttribute('aria-pressed', 'true')
	relayed.length = 0
	await sheet.getByRole('button', { name: 'Preisalarm anlegen' }).click()

	await expect(page.getByRole('tab', { name: /Preise/ })).toHaveAttribute('aria-selected', 'true')
	await expect(page.getByText(
		'Aus deiner Fahrt Erkner → Nürnberg Hbf. Dein Deutschlandticket deckt den RE 1 bis Berlin Hbf.',
	)).toBeVisible()
	const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('bahnsparer.watches') ?? '[]'))
	expect(stored).toHaveLength(1)
	expect(stored[0]).toMatchObject({
		origin: { name: 'Berlin Hbf', extId: '8011160' },
		destination: { name: 'Nürnberg Hbf', extId: '8000284' },
		repeat: { weekdays: [0], weeks: 8 },
		threshold: null,
		filters: { departureAfterMinutes: 420, departureBeforeMinutes: 480 },
		options: { firstClass: false, travellers: [{ bahncard: 'BC25_2' }] },
	})
	// Creating it asks DB nothing; the background run prices it later.
	expect(relayed).toEqual([])
	expect(external).toEqual([])
})

test('Fahrten rejects a malformed fare and persists a corrected fare', async ({ page }) => {
	await openApp(page, { journeys: JOURNEYS })
	await page.getByRole('tab', { name: /Fahrten/ }).click()

	const journey = page.locator('.journey-row').filter({ hasText: 'Hamburg Hbf → Berlin Hbf' })
	await journey.locator('> summary').click()
	await journey.getByRole('button', { name: 'Fahrpreis ergänzen' }).click()
	const fare = journey.getByRole('textbox', { name: 'Fahrpreis für diese Fahrt' })
	await fare.fill('12abc')
	await journey.getByRole('button', { name: 'Speichern' }).click()
	await expect(journey.getByRole('alert')).toHaveText('Gib einen Fahrpreis größer als 0 Euro ein.')

	await fare.fill('54,90')
	await journey.getByRole('button', { name: 'Speichern' }).click()
	await expect(journey.locator('.journey-fare strong').filter({ hasText: /54,90\s*€/ })).toBeVisible()
	await expect.poll(() => page.evaluate(() => {
		const saved = JSON.parse(localStorage.getItem('bahnsparer.journeys') ?? '[]') as Array<{ farePaidEur?: number }>
		return saved[0]?.farePaidEur
	})).toBe(54.9)

	await page.reload()
	await page.getByRole('tab', { name: /Fahrten/ }).click()
	const persisted = page.locator('.journey-row').filter({ hasText: 'Hamburg Hbf → Berlin Hbf' })
	await persisted.locator('> summary').click()
	await expect(persisted.locator('.journey-fare strong').filter({ hasText: /54,90\s*€/ })).toBeVisible()
})

test('Fahrten re-reads a booked connection, reports a cancelled stop, and persists the comparison', async ({ page }) => {
	const day = '2026-08-20'
	const upcoming = [{
		id: 'e2e-refresh',
		createdAt: FIXED_NOW,
		legs: [{
			line: 'ICE 1501', category: 'ICE', number: '1501',
			from: 'Berlin Hbf', to: 'M\u00fcnchen Hbf',
			fromExtId: '8098160', toExtId: '8000261',
			departure: `${day}T05:36:00+02:00`, arrival: `${day}T09:41:00+02:00`,
			fromPlatform: '2', toPlatform: '12',
			actualArrival: null, cancelled: false,
		}],
		farePaidEur: 39.99,
		lastCheckedAt: null,
	}] satisfies TrackedJourney[]
	const board = {
		bahnhofstafelAbfahrtPositionen: [{
			zuglaufId: 'e2e-run',
			mitteltext: 'ICE 1501',
			richtung: 'M\u00fcnchen Hbf',
			abgangsDatum: `${day}T05:36:00+02:00`,
			gleis: '2',
			wagenreihung: false,
		}],
	}
	const run = {
		produktGattung: 'ICE',
		zugnummer: '1501',
		mitteltext: 'ICE 1501',
		halte: [{
			ort: { name: 'Berlin Hbf', evaNr: '8098160' },
			abgangsDatum: `${day}T05:36:00+02:00`,
			gleis: '2',
			auslastungsInfos: [{ klasse: 'KLASSE_1', stufe: 1 }, { klasse: 'KLASSE_2', stufe: 3 }],
		}, {
			ort: { name: 'M\u00fcnchen Hbf', evaNr: '8000261' },
			ankunftsDatum: `${day}T09:41:00+02:00`,
			gleis: '12',
			ersatzhaltNotiz: { typ: 'GECANCELT' },
			auslastungsInfos: [{ klasse: 'KLASSE_1', stufe: 2 }, { klasse: 'KLASSE_2', stufe: 4 }],
		}],
	}

	await openApp(page, { journeys: upcoming, journeyRefresh: { board, run } })
	await page.getByRole('tab', { name: 'Fahrten' }).click()
	await page.getByRole('button', { name: 'Details' }).click()
	const facts = page.getByRole('region', { name: 'Auslastung und Reservierung' })
	await expect(facts).toContainText('Auslastung nicht bekannt')
	await expect(facts).toContainText('Reservierung nicht bekannt')

	await page.getByRole('button', { name: 'Verbindung neu einlesen' }).click()
	await expect(page.getByText('1 \u00c4nderung gefunden')).toBeVisible()
	await expect(page.getByText('Halt M\u00fcnchen Hbf entf\u00e4llt')).toBeVisible()
	await expect(facts).toContainText(/2\. Klasse.*sehr hohe Auslastung erwartet/)
	await expect.poll(() => page.evaluate(() => {
		const saved = JSON.parse(localStorage.getItem('bahnsparer.journeys') ?? '[]') as TrackedJourney[]
		return saved[0]?.connectionCheck?.changes[0]?.kind
	})).toBe('stop-cancelled')

	await page.reload()
	await page.getByRole('tab', { name: 'Fahrten' }).click()
	await page.getByRole('button', { name: 'Details' }).click()
	await expect(page.getByText('Halt M\u00fcnchen Hbf entf\u00e4llt')).toBeVisible()
})

/**
 * The live travel-guidance stage: a journey that is running RIGHT NOW.
 *
 * `openApp` pins the clock to 2026-08-18T10:00 Berlin, so these legs straddle
 * it and the journey reads as `laeuft` - which is the only state that offers
 * "Live begleiten". The companion has no network here (every external request
 * is blocked), which is the point: its transfer reading is computed from the
 * journey itself, so it must still say something useful rather than blank.
 */
test('Fahrten opens the live companion and reads the transfer', async ({ page }) => {
	test.setTimeout(60_000)
	const runningJourney = [{
		id: 'e2e-live',
		createdAt: Date.parse('2026-08-17T09:00:00+02:00'),
		bookedAt: Date.parse('2026-08-10T09:30:00+02:00'),
		legs: [
			{
				line: 'ICE 691', category: 'ICE', number: '691',
				from: 'Hamburg Hbf', to: 'Hannover Hbf',
				fromExtId: '8002549', toExtId: '8000152',
				departure: '2026-08-18T09:30:00+02:00', arrival: '2026-08-18T10:45:00+02:00',
				fromPlatform: '14', toPlatform: '7', fromPlatformActual: null,
				direction: 'Hannover Hbf', actualArrival: null, cancelled: false,
			},
			{
				line: 'ICE 1001', category: 'ICE', number: '1001',
				from: 'Hannover Hbf', to: 'Berlin Hbf',
				fromExtId: '8000152', toExtId: '8098160',
				departure: '2026-08-18T11:02:00+02:00', arrival: '2026-08-18T12:40:00+02:00',
				fromPlatform: '8', toPlatform: '6', fromPlatformActual: null,
				direction: 'Berlin Ostbahnhof', actualArrival: null, cancelled: false,
			},
		],
		farePaidEur: 59.9,
		lastCheckedAt: Date.parse('2026-08-18T09:55:00+02:00'),
		booking: {
			offerName: 'Sparpreis', travelClass: 'second', travellerCount: 1,
			seatReservation: true,
		},
	}] satisfies TrackedJourney[]

	await openApp(page, { journeys: runningJourney })
	await page.getByRole('tab', { name: 'Fahrten' }).click()
	await expect(page.getByRole('heading', { name: 'Fahrten' })).toBeVisible()

	// 2026-09 design: on the travel day the tab opens the live companion by
	// itself - the tester question "muss ich noch auf Begleiten druecken?" is
	// answered by there being nothing to press.
	const companion = page.getByRole('region', { name: /Reise Live-Begleitung/ })
	await expect(companion).toBeVisible()
	await expect(companion.getByText('Hamburg Hbf \u2192 Berlin Hbf').first()).toBeVisible()
	// Both trains, and a reading of the 17-minute change between them - computed
	// on the device, with no request behind it.
	await expect(companion.getByText('ICE 691', { exact: false }).first()).toBeVisible()
	await expect(companion.getByText('ICE 1001', { exact: false }).first()).toBeVisible()
	await expect(companion.getByText(/Umstieg|Anschluss gef\u00e4hrdet/).first()).toBeVisible()
	const arrival = companion.getByRole('group', { name: 'Geplante Ankunft in Berlin Hbf' })
	await expect(arrival).toBeVisible()
	await expect(arrival.getByText('12:40', { exact: true })).toBeVisible()
	await expect(arrival.getByText(/Für deine Planung/)).toHaveCount(0)

	// Closing is remembered: the collapsed card carries the running state and
	// the way back reads "Live ansehen" - viewing, not arming.
	await companion.getByRole('button', { name: 'Zuklappen' }).click()
	await expect(companion).toBeHidden()
	await expect(page.getByText('Heute unterwegs').first()).toBeVisible()
	const reopen = page.getByRole('button', { name: 'Live ansehen' }).first()
	await expect(reopen).toBeVisible()
	await reopen.click()
	await expect(companion).toBeVisible()
})

/**
 * The same stage with DB answering (4b/5c, 2026-09 design): riding, the screen
 * has to say how far along the train is, which seat the DB order booked, and
 * offer the two quiet actions without competing with the arrival tile.
 */
test('a delayed ride reopens after planned arrival with its arrival delay rather than the onward departure delay', async ({ page }) => {
	const one = {
		...JOURNEYS[0], id: 'e2e-late-arrival', lastCheckedAt: null,
		legs: [{ ...JOURNEYS[0].legs[0],
			line: 'ICE 693', category: 'ICE', number: '693', from: 'Leipzig Hbf', to: 'Stuttgart Hbf',
			fromExtId: '8010205', toExtId: '8000096', departure: '2026-08-18T08:00:00+02:00',
			arrival: '2026-08-18T09:41:00+02:00', actualArrival: null,
		}],
	} satisfies TrackedJourney
	const arrivals = { bahnhofstafelAnkunftPositionen: [{
		mitteltext: 'ICE 693', zuglaufId: 'late-693', ankunftsDatum: one.legs[0].arrival,
		ezAnkunftsDatum: '2026-08-18T10:36:00+02:00',
	}] }
	const run = { mitteltext: 'ICE 693', zugnummer: '693', produktGattung: 'ICE', halte: [
		{ ort: { name: 'Leipzig Hbf', evaNr: '8010205' }, abgangsDatum: one.legs[0].departure },
		{ ort: { name: 'Stuttgart Hbf', evaNr: '8000096' }, ankunftsDatum: one.legs[0].arrival,
			ezAnkunftsDatum: '2026-08-18T10:36:00+02:00', abgangsDatum: '2026-08-18T09:47:00+02:00',
			ezAbgangsDatum: '2026-08-18T10:49:00+02:00' },
	] }
	await openApp(page, { journeys: [one], journeyRefresh: { board: {}, arrivals, run } })
	await page.getByRole('tab', { name: 'Fahrten' }).click()
	const arrival = page.getByRole('group', { name: 'Aktuelle DB-Ankunft in Stuttgart Hbf' })
	await expect(arrival).toContainText('10:36')
	await expect(arrival).toContainText('+55 min')
	await expect(arrival).not.toContainText('+62 min')
	await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('bahnsparer.journeys') ?? '[]')[0]?.legs[0]?.actualArrival)).toBeNull()
})

test('the live companion shows the run, the booked seat and the ride buttons', async ({ page }) => {
	test.setTimeout(60_000)
	const riding = [{
		id: 'e2e-riding',
		createdAt: Date.parse('2026-08-17T09:00:00+02:00'),
		bookedAt: Date.parse('2026-08-10T09:30:00+02:00'),
		legs: [{
			line: 'ICE 691', category: 'ICE', number: '691',
			from: 'Hamburg Hbf', to: 'Hannover Hbf',
			fromExtId: '8002549', toExtId: '8000152',
			departure: '2026-08-18T09:30:00+02:00', arrival: '2026-08-18T10:45:00+02:00',
			fromPlatform: '14', toPlatform: '7',
			direction: 'Hannover Hbf', actualArrival: null, cancelled: false,
			reservation: { coach: '26', seats: '51' },
		}],
		farePaidEur: 59.9,
		lastCheckedAt: Date.parse('2026-08-18T09:55:00+02:00'),
		booking: {
			offerName: 'Sparpreis', travelClass: 'second', travellerCount: 1,
			seatReservation: true, orderNumber: 'XW7Q2M',
			validFrom: '2026-08-18T00:00:00+02:00', validUntil: '2026-08-19T03:00:00+02:00',
			direction: 'outbound' as const,
		},
		source: { kind: 'db-account' as const, externalRef: 'e2e-order', fingerprint: 'e2e-riding-fp' },
	}] satisfies TrackedJourney[]
	const board = {
		bahnhofstafelAbfahrtPositionen: [{
			zuglaufId: 'e2e-riding-run',
			mitteltext: 'ICE 691',
			richtung: 'Hannover Hbf',
			abgangsDatum: '2026-08-18T09:30:00+02:00',
			gleis: '14',
			wagenreihung: false,
		}],
	}
	const run = {
		produktGattung: 'ICE',
		zugnummer: '691',
		mitteltext: 'ICE 691',
		halte: [
			{ ort: { name: 'Hamburg Hbf', evaNr: '8002549' }, abgangsDatum: '2026-08-18T09:30:00+02:00', gleis: '14' },
			{ ort: { name: 'Hamburg-Harburg', evaNr: '8000147' }, ankunftsDatum: '2026-08-18T09:41:00+02:00', abgangsDatum: '2026-08-18T09:43:00+02:00', gleis: '3' },
			{ ort: { name: 'Lüneburg', evaNr: '8000237' }, ankunftsDatum: '2026-08-18T10:03:00+02:00', abgangsDatum: '2026-08-18T10:05:00+02:00', gleis: '2' },
			{ ort: { name: 'Celle', evaNr: '8000064' }, ankunftsDatum: '2026-08-18T10:28:00+02:00', abgangsDatum: '2026-08-18T10:30:00+02:00', gleis: '1' },
			{ ort: { name: 'Hannover Hbf', evaNr: '8000152' }, ankunftsDatum: '2026-08-18T10:45:00+02:00', gleis: '7' },
		],
	}

	await openApp(page, { journeys: riding, journeyRefresh: { board, run } })
	await page.getByRole('tab', { name: 'Fahrten' }).click()
	const companion = page.getByRole('region', { name: /Reise Live-Begleitung/ })
	await expect(companion).toBeVisible()

	// The live run reached the app: the next stop ahead, not the boarding stop.
	const arrival = companion.getByRole('group', { name: /Ankunft in Hannover Hbf/ })
	await expect(arrival).toContainText('Nächster Halt')
	await expect(arrival).toContainText('Lüneburg')
	// Your own seat, from your own DB order.
	await expect(arrival).toContainText('Dein Platz')
	await expect(arrival).toContainText('Wagen 26 · 51')

	// The progress strip: five stops on this leg, the third one current.
	const progress = companion.getByRole('group', { name: 'Halt 3 von 5' })
	await expect(progress).toBeVisible()
	await expect(progress.locator('.jc-progress-dot.is-passed')).toHaveCount(2)
	await expect(progress.locator('.jc-progress-dot.is-current')).toHaveCount(1)
	// The destination is named once, by the strip's last label - not twice.
	await expect(progress.getByText('Hannover Hbf')).toHaveCount(1)

	// The trains sit inside the disclosure's own inset, flush with its head.
	await expect(companion.locator('.jc-legs-disclosure > .jc-legs')).toHaveCSS('padding-left', '12px')

	// Riding, the two actions are identifiable buttons under the live facts.
	const quiet = companion.locator('.jc-tool-actions')
	await expect(quiet.getByRole('button', { name: 'Ankunft teilen' })).toBeVisible()
	await expect(quiet.getByRole('button', { name: 'Einklappen' })).toBeVisible()

	// The rest of the paid order lives one level down, in the list card.
	await quiet.getByRole('button', { name: 'Einklappen' }).click()
	await expect(companion).toBeHidden()
	await page.getByRole('button', { name: 'Details' }).first().click()
	const booking = page.getByRole('group', { name: 'Buchungsdetails' })
	await expect(booking).toContainText('Ticket gültig')
	await expect(booking).toContainText('Hinfahrt')
	await expect(booking).toContainText('Wagen 26 · 51')
	await expect(booking).toContainText('XW7Q2M')
})

test('Fahrten guides a claim with unknown fare into the official DB flow', async ({ page }) => {
	await openApp(page, { journeys: CLAIM_JOURNEYS })
	await page.getByRole('tab', { name: /Fahrten/ }).click()
	const journey = page.locator('.journey-row').filter({ hasText: 'Hamburg Hbf \u2192 Berlin Hbf' })
	await journey.locator('> summary').click()

	await expect(journey.getByText('+1 h 13 min').first()).toBeVisible()
	await expect(journey.getByText(/25\s% des Fahrpreises bei 73 min Versp\u00e4tung/)).toBeVisible()
	// One tap now: the card itself links DB's past journeys; the dialog stays
	// as the step-by-step map behind its own secondary action.
	const directLink = journey.getByRole('link', { name: 'Zum DB-Antrag' })
	await expect(directLink).toBeVisible()
	await expect(directLink).toHaveAttribute(
		'href',
		'https://www.bahn.de/buchung/reiseuebersicht/vergangene',
	)
	const guideLink = journey.getByRole('button', { name: 'Antragsschritte anzeigen' })
	await expect(guideLink).toHaveCSS('text-decoration-line', 'underline')
	await guideLink.click()
	const dialog = page.getByRole('dialog', { name: 'Entsch\u00e4digung bei der DB beantragen' })
	const pastJourneysLink = dialog.getByRole('link', { name: 'Vergangene Reisen \u00f6ffnen' })
	await expect(pastJourneysLink).toBeVisible()
	await expect(pastJourneysLink).toHaveAttribute(
		'href',
		'https://www.bahn.de/buchung/reiseuebersicht/vergangene',
	)
	await dialog.getByRole('button', { name: 'Antragsschritte schlie\u00dfen' }).click()
	await expect(dialog).toBeHidden()
})

/**
 * The additive first-class comparison, chosen in a real browser.
 *
 * `compareFirstClass` ships ON, so every second-class search offers one
 * first-class connection per opened day - and DB prices the SAME physical train
 * in both classes, which is what made this fail. Measured 2026-08-23 on
 * Koeln Hbf -> Muenchen Hbf: choosing the first-class row left the second-class
 * fare of that train marked "Gewaehlt", listed the train again tagged
 * "2. Klasse", and opened an overview reading "2. Klasse" over a `kl=1` booking
 * link. Three visible signals all said the tap had done nothing, so the report
 * was that first-class connections "cannot be selected at all".
 */
test('a chosen first-class comparison is the only row marked, in its own class', { tag: '@release-smoke' }, async ({ page }) => {
	test.setTimeout(60_000)
	/**
	 * The same recorded trains, quoted in second class at half the price.
	 *
	 * DB tags every connection with the class it priced (`klasse`), and the app
	 * carries that onto the connection - so a first-class capture served for a
	 * second-class request would arrive as a day of first-class fares rather than
	 * as the second-class list this test compares against. Rewriting the class
	 * with the price keeps ONE physical timetable in both classes, which is the
	 * arrangement the bug needed: the same train, two fares, one of them chosen.
	 */
	const asSecondClass = (fixture: string, factor: number): string => {
		const parsed = JSON.parse(fixture) as {
			intervalle: Array<{
				preis?: { betrag: number }
				verbindungen?: Array<{ abPreis?: { betrag: number }, klasse?: string }>
			}>
		}
		for (const interval of parsed.intervalle) {
			if (interval.preis) interval.preis.betrag = Math.round(interval.preis.betrag * factor * 100) / 100
			for (const offer of interval.verbindungen ?? []) {
				if (offer.abPreis) offer.abPreis.betrag = Math.round(offer.abPreis.betrag * factor * 100) / 100
				offer.klasse = 'KLASSE_2'
			}
		}
		return JSON.stringify(parsed)
	}
	// The recorded ladder is an UPGRADE through two things `db-api.ts` reads: the
	// fare NAME and the condition naming a second-class ticket. An upgrade is a
	// state this file already covers, so both are rewritten and the same capture
	// becomes the complete first-class TICKET this test is about, at the price
	// the day response quotes for it.
	const completeLadder = retimed(UPGRADE_LADDER, UPGRADE_FIXTURE_DAY, TRAVEL_DAY)
		.split('NRWupgrade1.KlasseFahrt').join('Super Sparpreis')
		.split('G\u00fcltig nur mit einem Fahrausweis der 2. Klasse')
		.join('G\u00fcltig in der 1. Klasse')

	await page.route('**/*', async route => {
		const requestUrl = new URL(route.request().url())
		if (requestUrl.origin !== E2E_ORIGIN) {
			await route.abort('blockedbyclient')
			return
		}
		if (requestUrl.pathname !== '/__db_relay') {
			await route.continue()
			return
		}
		const target = new URL(requestUrl.searchParams.get('url') ?? 'https://invalid.test')
		const json = (body: string) => route.fulfill({
			status: 200,
			contentType: 'application/json',
			headers: { 'x-upstream-status': '200' },
			body,
		})
		if (target.pathname.endsWith('/orte')) {
			const bochum = target.searchParams.get('suchbegriff')?.includes('Bochum') === true
			return json(JSON.stringify([bochum
				? { id: 'A=1@O=Bochum Hbf@L=8000041@p=1@', extId: '8000041', name: 'Bochum Hbf' }
				: { id: 'A=1@O=M\u00fcnster(Westf)Hbf@L=8000263@p=1@', extId: '8000263', name: 'M\u00fcnster(Westf)Hbf' }]))
		}
		if (target.pathname.endsWith('/tagesbestpreis')) {
			const body = route.request().postData() ?? ''
			const day = retimed(UPGRADE_FIXTURE, UPGRADE_FIXTURE_DAY, TRAVEL_DAY)
			// One physical train, dearer in first class - so a row that states the
			// wrong class states the wrong price with it.
			return json(body.includes('"klasse":"KLASSE_1"') ? day : asSecondClass(day, 0.5))
		}
		if (target.pathname.endsWith('/recon')) return json(completeLadder)
		return json('{}')
	})
	await page.addInitScript(now => {
		if (sessionStorage.getItem('bahnsparer.e2e.first-class-seeded') === 'true') return
		localStorage.clear()
		localStorage.setItem('bahnsparer.state', JSON.stringify({
			onboardedAt: now,
		}))
		sessionStorage.setItem('bahnsparer.e2e.first-class-seeded', 'true')
	}, FIXED_NOW)
	await page.goto(`${E2E_ORIGIN}/`)
	await expect(page.getByRole('tab', { name: 'Suche' })).toHaveAttribute('aria-selected', 'true')

	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, TRAVEL_DAY)
	await page.getByLabel('Startbahnhof').fill('Bochum')
	await page.getByText('Bochum Hbf', { exact: true }).click()
	await page.getByLabel('Zielbahnhof').fill('M\u00fcnster')
	await page.getByText('M\u00fcnster(Westf)Hbf', { exact: true }).click()
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()

	await expect(page.getByRole('region', { name: 'Suchergebnis' })).toBeVisible({ timeout: 30_000 })
	const comparison = page.locator('li.connection.is-first-class-comparison')
	await expect(comparison).toHaveCount(1)
	await expect(comparison.getByText('1. Klasse', { exact: true })).toBeVisible()
	await comparison.getByRole('button', { name: 'W\u00e4hlen' }).click()

	// One question, one answer: the second-class fare of the same train is a
	// different ticket, and the list must not claim it was chosen too.
	await expect(page.getByRole('button', { name: 'Gew\u00e4hlt' })).toHaveCount(1)
	await expect(comparison.getByRole('button', { name: 'Gew\u00e4hlt' })).toHaveCount(1)
	await expect(comparison).toHaveClass(/is-selected/)
	// And it is listed once - never a second time under the searched class.
	await expect(page.locator('li.connection').filter({ hasText: '12,90 \u20ac' })).toHaveCount(1)

	await page.getByRole('button', { name: /Weiter zur/ }).click()
	const booked = page.getByRole('region', { name: 'Deine Fahrt' }).locator('li.connection')
	await expect(booked.getByText('1. Klasse', { exact: true })).toBeVisible()
	await expect(booked.getByText('2. Klasse', { exact: true })).toHaveCount(0)
	// The overview must not disagree with the link it offers.
	await expect(page.getByRole('link', { name: /Bei bahn\.de buchen/ }))
		.toHaveAttribute('href', /kl=1/)

	// One switch row per follow-up (2026-09 audit, 2b): the alarm is laid with
	// the first tap, and the same switch takes it back again while the summary
	// is open (Entwurf E2, 2026-09-07).
	const afterBooking = page.getByRole('group', { name: 'Nach dem Buchen' })
	const watchSwitch = afterBooking.getByRole('checkbox', { name: 'Preis beobachten' })
	const storedWatches = async (): Promise<number> => page.evaluate(() => {
		const stored = JSON.parse(localStorage.getItem('bahnsparer.watches') ?? '[]') as unknown[]
		return stored.length
	})
	await watchSwitch.check()
	await expect(watchSwitch).toBeChecked()
	await expect(watchSwitch).toBeEnabled()
	await expect(afterBooking.getByRole('region', { name: 'Preis beobachten' })).toHaveCount(0)
	await expect.poll(storedWatches).toBe(1)
	await expect(afterBooking.getByText(/Beobachtet ab/)).toBeVisible()
	await afterBooking.getByRole('button', { name: 'Rückgängig' }).click()
	await expect(watchSwitch).not.toBeChecked()
	await expect.poll(storedWatches).toBe(0)
	// Editing the limit has exactly one way to activate: the checkbox steps aside.
	await afterBooking.getByRole('button', { name: '\u00c4ndern' }).click()
	await expect(watchSwitch).toHaveCount(0)
	await afterBooking.getByRole('button', { name: 'Abbrechen' }).click()
	await expect(watchSwitch).not.toBeChecked()
	await afterBooking.getByRole('button', { name: '\u00c4ndern' }).click()
	await afterBooking.getByRole('button', { name: 'Mit diesem Limit beobachten' }).click()
	await expect(watchSwitch).toBeChecked()
	await expect.poll(storedWatches).toBe(1)

	// Reopening Aendern on an active watch and cancelling must keep the persisted alert intact.
	const storedThresholds = async (): Promise<Array<number | null>> => page.evaluate(() => {
		const stored = JSON.parse(localStorage.getItem('bahnsparer.watches') ?? '[]') as Array<{ threshold: number | null }>
		return stored.map(entry => entry.threshold)
	})
	const originalThresholds = await storedThresholds()
	await afterBooking.getByRole('button', { name: '\u00c4ndern' }).click()
	await expect.poll(storedWatches).toBe(1)
	const limitInput = afterBooking.getByLabel(/Preislimit/)
	await limitInput.fill('9.50')
	await afterBooking.getByRole('button', { name: 'Abbrechen' }).click()
	await expect(watchSwitch).toBeChecked()
	await expect.poll(storedWatches).toBe(1)
	expect(await storedThresholds()).toEqual(originalThresholds)

	// Confirming a limit edit updates the existing watch in place without duplicating it.
	await afterBooking.getByRole('button', { name: '\u00c4ndern' }).click()
	await afterBooking.getByLabel(/Preislimit/).fill('9.50')
	await afterBooking.getByRole('button', { name: 'Speichern' }).click()
	await expect(watchSwitch).toBeChecked()
	await expect.poll(storedWatches).toBe(1)
	await expect.poll(storedThresholds).toEqual([9.5])

	await afterBooking.getByRole('checkbox', { name: 'Fahrt verfolgen' }).check()
	await expect.poll(async () => page.evaluate(() => {
		const stored = JSON.parse(localStorage.getItem('bahnsparer.journeys') ?? '[]') as Array<{
			options?: { firstClass?: boolean }
		}>
		return stored[0]?.options?.firstClass
	})).toBe(true)
	await page.getByRole('tab', { name: /Fahrten/ }).click()
	const upcoming = page.getByRole('region', { name: 'N\u00e4chste Fahrt' })
	await expect(upcoming).toBeVisible()
	await upcoming.getByRole('button', { name: 'Details' }).click()
	await expect(upcoming.getByText('1. Klasse \u00b7 1 Erwachsener')).toBeVisible()

	await page.reload()
	await page.getByRole('tab', { name: /Fahrten/ }).click()
	const restored = page.getByRole('region', { name: 'N\u00e4chste Fahrt' })
	await expect(restored).toBeVisible()
	await restored.getByRole('button', { name: 'Details' }).click()
	await expect(restored.getByText('1. Klasse \u00b7 1 Erwachsener')).toBeVisible()
})


test('Länder-Tickets offer a verified day ticket and keep every Bundesland reachable', async ({ page }) => {
	await openFareApp(page)
	let reconRequests = 0
	await page.route('**/__db_relay?**', async route => {
		const target = new URL(new URL(route.request().url()).searchParams.get('url') ?? 'https://invalid.test')
		let body: string | null = null
		if (target.pathname.endsWith('/orte')) body = regionalBrowserLocations()
		if (target.pathname.endsWith('/tagesbestpreis')) body = regionalBrowserDay(TRAVEL_DAY)
		if (target.pathname.endsWith('/fahrplan')) body = JSON.stringify({ verbindungen: [regionalBrowserJourney(TRAVEL_DAY)] })
		if (target.pathname.endsWith('/recon')) { reconRequests++; body = regionalBrowserRecon(TRAVEL_DAY) }
		if (body === null) { await route.fallback(); return }
		await route.fulfill({ status: 200, contentType: 'application/json', headers: {'x-upstream-status':'200'}, body })
	})
	await page.getByRole('button', {name:'Fester Tag'}).click()
	await chooseFixedDate(page, TRAVEL_DAY)
	await page.getByLabel('Startbahnhof').fill('M\u00fcnchen')
	await page.getByRole('option', {name:/M\u00fcnchen Hbf/}).click()
	await page.getByLabel('Zielbahnhof').fill('N\u00fcrnberg')
	await page.getByRole('option', {name:/N\u00fcrnberg Hbf/}).click()
	await page.getByRole('button', {name:'Verbindungen am Reisetag zeigen'}).click()
	const row = page.locator('li.connection').filter({hasText:'RE1'}).first()
	const choice = row.getByRole('button', {name:/^(W\u00e4hlen|Gew\u00e4hlt)$/})
	await expect(choice).toBeVisible()
	if (await choice.getAttribute('aria-pressed') !== 'true') await choice.click()
	await expect(choice).toHaveAttribute('aria-pressed', 'true')
	await page.getByRole('button', {name:'Weiter zur \u00dcbersicht'}).click()
	const regional = page.locator('.regional-ticket-check')
	await expect(regional.getByRole('link', {name:'Bayern-Ticket bei DB ausw\u00e4hlen'})).toBeVisible()
	await expect(regional.locator('.regional-ticket-price')).toHaveText(/34,00/)
	await expect(page.locator('.trip-pay')).toContainText('31,00')
	await expect.poll(()=>reconRequests).toBe(1)
	await regional.getByRole('button', {name:'Alle L\u00e4nder-Tickets ansehen'}).click()
	const sheet = page.getByRole('dialog', {name:'L\u00e4nder-Tickets',exact:true})
	await expect(sheet).toBeVisible()
	const select = sheet.getByRole('combobox', {name:'Bundesland'})
	await expect(select.locator('option')).toHaveCount(17)
	for (const state of ['BW','BY','BE','BB','HB','HH','HE','MV','NI','NW','RP','SL','SN','ST','SH','TH']) {
		await select.selectOption(state)
		await expect(sheet.locator('.regional-ticket-catalog li').first()).toBeVisible()
		for (const link of await sheet.locator('.regional-ticket-info').all()) {
			await expect(link).toHaveAttribute('href',/^https:\/\/www\.bahn\.de\/angebot\//)
		}
	}
	await sheet.getByRole('button', {name:'Schlie\u00dfen'}).click()
	await expect(sheet).not.toBeVisible()
	await expect(regional.getByRole('button', {name:'Alle L\u00e4nder-Tickets ansehen'})).toBeFocused()
})

for (const iceOnly of [false, true]) {
	test(`the released Rostock-Stralsund ICE is covered in the list and booking summary (${iceOnly ? 'long-distance only' : 'all products'})`, async ({ page }, testInfo) => {
		test.setTimeout(90_000)
		await openFareApp(page)
		const recorded = readFileSync(new URL('../fixtures/fahrplan-rostock-stralsund-dticket.json', import.meta.url), 'utf8')
		const journeyResponse = retimed(recorded, '2026-10-09', TRAVEL_DAY)
		const requests: Record<string, unknown>[] = []
		await page.route('**/__db_relay?*', async route => {
			const target = new URL(new URL(route.request().url()).searchParams.get('url') ?? 'https://invalid.test')
			const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
			let response: unknown
			let status = 200
			if (target.pathname.endsWith('/orte')) {
				const origin = target.searchParams.get('suchbegriff')?.includes('Rostock')
				const name = origin ? 'Rostock Hbf' : 'Stralsund Hbf'
				const extId = origin ? '8010304' : '8010338'
				response = [{ id: `A=1@O=${name}@L=${extId}@`, extId, name }]
			} else if (target.pathname.endsWith('/tagesbestpreis') || target.pathname.endsWith('/fahrplan')) {
				requests.push(body)
				if (target.hostname === 'int.bahn.de') {
					status = 403
					response = { code: 'OPS_BLOCKED' }
				} else if (target.pathname.endsWith('/fahrplan')) {
					response = JSON.parse(journeyResponse)
				} else {
					response = { tagesbestPreisIntervalle: [{
						intervallAb: `${TRAVEL_DAY}T16:00:00`, intervallBis: `${TRAVEL_DAY}T20:00:00`,
						angebotsPreis: { betrag: 35.98, waehrung: 'EUR' }, istBestpreis: true,
						verbindungen: JSON.parse(journeyResponse).verbindungen,
					}] }
				}
			} else {
				await route.fallback()
				return
			}
			await route.fulfill({ status: 200, contentType: 'application/json',
				headers: { 'x-upstream-status': String(status) }, body: JSON.stringify(response) })
		})
		await page.getByRole('button', { name: 'Fester Tag' }).click()
		await chooseFixedDate(page, TRAVEL_DAY)
		await openOptions(page)
		await page.getByLabel('D-Ticket vorhanden f\u00fcr Person 1').check()
		await applyOptions(page)
		if (iceOnly) {
			await openConnections(page)
			await page.getByRole('button', { name: 'Fernverkehr', exact: true }).click()
			await applyOptions(page)
		}
		await page.getByLabel('Startbahnhof').fill('Rostock')
		await page.getByText('Rostock Hbf', { exact: true }).click()
		await page.getByLabel('Zielbahnhof').fill('Stralsund')
		await page.getByText('Stralsund Hbf', { exact: true }).click()
		await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()
		const row = page.locator('li.connection').filter({ hasText: 'ICE 1532' })
		await expect(row).toHaveCount(1, { timeout: 30_000 })
		await expect(row.locator('.connection-price')).toHaveText('0,00 \u20ac')
		await expect(row).toContainText('mit D-Ticket')
		await expect.poll(() => requests.some(request =>
			request.nurDeutschlandTicketVerbindungen === true ||
			(request.fahrverguenstigungen as { nurDeutschlandTicketVerbindungen?: boolean } | undefined)
				?.nurDeutschlandTicketVerbindungen === true,
		)).toBe(true)
		await page.screenshot({ path: testInfo.outputPath('released-ice.png'), fullPage: true })
		const choose = row.getByRole('button', { name: 'W\u00e4hlen', exact: true })
		if (await choose.count()) await choose.click()
		await page.getByRole('button', { name: 'Weiter zur \u00dcbersicht' }).click()
		await expect(page.locator('.trip-total-value')).toHaveText('0,00 \u20ac')
	})
}
