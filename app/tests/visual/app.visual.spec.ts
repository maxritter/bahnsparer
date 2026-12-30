import { regionalBrowserJourney, regionalBrowserRecon, regionalBrowserDay, regionalBrowserLocations } from '../fixtures/regional/browser.js'
import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import type { TrackedJourney } from '../../src/lib/journeys.js'
import { cacheKey, type CachedDay } from '../../src/lib/history.js'
import { emptyAppState } from '../../src/lib/storage.js'
import { defaultFareOptions, emptyWatchState, noFilters, type Watch } from '../../src/lib/types.js'
import { expectNoHorizontalOverflow, expectSafeScreenshot } from './layout-guard.js'

/** Reject a button that visually outranks its check or the card heading. */
const expectSavingsHierarchy = async (page: Page): Promise<void> => {
	const hierarchy = await page.locator('.trip-checks').evaluate(card => {
		const size = (element: Element): number => Number.parseFloat(getComputedStyle(element).fontSize)
		const title = card.querySelector('.trip-checks-title')!
		return Array.from(card.querySelectorAll('.check-line')).flatMap(row => {
			const label = row.querySelector('.check-label')
			if (!label) return []
			return Array.from(row.querySelectorAll('button, a.book, a.split-book')).filter(element => element.getBoundingClientRect().height > 0)
				.map(button => ({ title: size(title), label: size(label), button: size(button) }))
		})
	})
	expect(hierarchy.length).toBeGreaterThan(0)
	for (const sizes of hierarchy) {
		expect(sizes.title).toBeGreaterThan(sizes.label)
		expect(sizes.button).toBeLessThanOrEqual(sizes.label)
	}
}

const FIXED_NOW = new Date('2026-08-18T08:00:00.000Z').getTime()
const FARE_FIXTURE = readFileSync(new URL('../fixtures/tagesbestpreis.json', import.meta.url), 'utf8')
const RECON_FIXTURE = readFileSync(new URL('../fixtures/recon.json', import.meta.url), 'utf8')
const VISUAL_RESERVATION_GUID = '772e9880-61bf-4487-9d76-7fff0a3ea66a'

/** The one train the seat fixtures answer for: the direct ICE, or the ICE behind the RE feeder. */
interface VisualSeatTrain {
	number: string
	category: string
	product: string
	from: string
	fromExtId: string
	to: string
	toExtId: string
	departure: string
	arrival: string
}

const SEAT_TRAIN_ICE_1501: VisualSeatTrain = {
	number: '1501', category: 'ICE', product: 'ICE',
	from: 'Berlin Hbf', fromExtId: '8098160', to: 'M\u00fcnchen Hbf', toExtId: '8000261',
	departure: '2026-08-20T05:36:00', arrival: '2026-08-20T09:41:00',
}
const SEAT_TRAIN_ICE_88: VisualSeatTrain = {
	number: '88', category: 'ICE', product: 'ICE',
	from: 'Fulda', fromExtId: '8000115', to: 'M\u00fcnchen Hbf', toExtId: '8000261',
	departure: '2026-08-20T08:07:00', arrival: '2026-08-20T10:45:00',
}
/** The feeder before ICE 88; DB prices its one reservation on the whole journey. */
const SEAT_FEEDER_RE_57: VisualSeatTrain = {
	number: '57', category: 'RE', product: 'REGIONAL',
	from: 'Berlin Hbf', fromExtId: '8098160', to: 'Fulda', toExtId: '8000115',
	departure: '2026-08-20T06:36:00', arrival: '2026-08-20T08:00:00',
}

const clock = (iso: string): string => iso.slice(11, 16)

const visualCdConnectionHtml = (train: VisualSeatTrain): string => {
	const model = { pageType: 0, list: [{
		handle: 20534715, id: 170333862,
		trains: [{
			trainNum: train.number, trainTypeAndNum: `ICE ${train.number}`,
			from: train.from, fromSR70: Number(train.fromExtId), to: train.to, toSr70: Number(train.toExtId),
			depDate: '20.8.2026', depTime: clock(train.departure), arrDate: '20.8.2026', arrTime: clock(train.arrival), logos: 0,
		}],
	}] }
	return `<input name="__RequestVerificationToken" value="list-token"><script>var model = ${JSON.stringify(model)};\r\n            var isBackNavigation = false; new ConnectionList(model);</script>`
}

const visualCdJourneyHtml = (train: VisualSeatTrain): string => {
	const model = {
		onlyReservation: true, isBuyOnlyReservation: true,
		serviceReservation: { trainsThere: [{
			id: 0, from: train.from, to: train.to, departure: clock(train.departure), arrival: clock(train.arrival),
			train: `ICE ${train.number}`, price: -1, reservationTypeIDs: [2, 4, 5, 0], reservationTypeID: 0,
			passengersCount: 1, seatPositionID: 0, seatCompartmentID: 1,
		}] },
	}
	return `<input name="__RequestVerificationToken" value="journey-token"><script>var model = ${JSON.stringify(model)};\r\n            mainForm = new AddServices.AddServicesForm(model);</script>`
}

const visualDbReservation = (trains: VisualSeatTrain[]): string => JSON.stringify({ verbindungen: [{
	hasTeilpreis: false,
	verbindungsAbschnitte: trains.map(train => ({
		startHalt: { extId: train.fromExtId, abfahrt: { sollzeit: train.departure } },
		zielHalt: { extId: train.toExtId, ankunft: { sollzeit: train.arrival } },
		verkehrsmittel: { produktGattung: train.product, kategorie: train.category, nummer: train.number },
	})),
	reiseAngebote: [{
		name: 'Sitzplatzreservierung', klasse: 'KLASSE_2', preis: { betrag: 5.5, waehrung: 'EUR' },
		hinfahrt: { sitzplatzAngebote: [{
			reservierungVerfuegbar: true, verbindungAusreserviert: false,
			angebot: {
				angebotsTyp: 'RESERVIERUNGSENTGELT', buchbarkeit: 'BUCHBAR',
				angebotAbgelaufen: false, preis: { betrag: 5.5, waehrung: 'EUR' },
			},
		}] },
	}],
}] })

interface VisualRawSection {
	startHalt?: { name?: string, extId?: string, gleis?: string, abfahrt?: { sollzeit?: string } }
	zielHalt?: { name?: string, extId?: string, gleis?: string, ankunft?: { sollzeit?: string } }
	verkehrsmittel?: {
		name?: string
		nummer?: string
		produktGattung?: string
		kategorie?: string
		richtung?: string
		zugattribute?: Array<{ kategorie?: string, key?: string, value?: string }>
	}
	samePlatform?: boolean
}

interface VisualRawJourney {
	umstiegsAnzahl?: number
	verbindungsAbschnitte?: VisualRawSection[]
	angebotsPreis?: { betrag?: number }
	hasTeilpreis?: boolean
}

interface VisualRawConnection {
	klasse?: string
	abPreis?: { betrag?: number }
	verbindung?: VisualRawJourney
}

interface VisualBestPriceResponse {
	intervalle?: Array<{ preis?: { betrag?: number }, verbindungen?: VisualRawConnection[] }>
}

const visualSection = (
	template: VisualRawSection,
	from: { name: string, extId: string, time: string },
	to: { name: string, extId: string, time: string },
	line: string,
	number: string,
): VisualRawSection => ({
	...template,
	startHalt: {
		...template.startHalt,
		name: from.name,
		extId: from.extId,
		abfahrt: { sollzeit: from.time },
	},
	zielHalt: {
		...template.zielHalt,
		name: to.name,
		extId: to.extId,
		ankunft: { sollzeit: to.time },
	},
	verkehrsmittel: {
		...template.verkehrsmittel,
		name: line,
		nummer: number,
		richtung: to.name,
	},
	samePlatform: false,
})

const withMixedFirstClassLegs = (body: string): string => {
	const response = JSON.parse(body) as VisualBestPriceResponse
	const interval = response.intervalle?.[0]
	const selected = interval?.verbindungen?.[0]
	const journey = selected?.verbindung
	const template = journey?.verbindungsAbschnitte?.[0]
	if (!interval || !selected || !journey || !template) return body
	interval.preis = { betrag: 99.99 }
	selected.abPreis = { betrag: 99.99 }
	selected.klasse = 'KLASSE_1'
	journey.angebotsPreis = { betrag: 99.99 }
	journey.umstiegsAnzahl = 1
	const first = visualSection(
		template,
		{ name: 'Berlin Hbf', extId: '8098160', time: '2026-08-20T06:26:00' },
		{ name: 'München-Pasing', extId: '8004158', time: '2026-08-20T10:30:00' },
		'ICE 1003',
		'1003',
	)
	if (first.verkehrsmittel) {
		first.verkehrsmittel.richtung = undefined
		first.verkehrsmittel.zugattribute = []
	}
	const second = visualSection(
		template,
		{ name: 'München-Pasing', extId: '8004158', time: '2026-08-20T10:36:00' },
		{ name: 'München Hbf', extId: '8000261', time: '2026-08-20T10:45:00' },
		'S 4',
		'4',
	)
	if (second.verkehrsmittel) {
		second.verkehrsmittel.produktGattung = 'SBAHN'
		second.verkehrsmittel.kategorie = 'S'
		second.verkehrsmittel.richtung = undefined
		second.verkehrsmittel.zugattribute = [
			{ kategorie: 'INFORMATION', key: 'K2', value: 'Zug führt nur 2. Klasse' },
		]
	}
	journey.verbindungsAbschnitte = [first, second]
	interval.verbindungen = [selected]
	response.intervalle = [interval]
	return JSON.stringify(response)
}

const withPartialConnectionPrices = (body: string): string => {
	const response = JSON.parse(body) as VisualBestPriceResponse
	for (const interval of response.intervalle ?? []) {
		for (const connection of interval.verbindungen ?? []) {
			if (connection.verbindung) connection.verbindung.hasTeilpreis = true
		}
	}
	return JSON.stringify(response)
}

const withTightTransfer = (body: string): string => {
	const response = JSON.parse(body) as VisualBestPriceResponse
	let prepared = false
	for (const interval of response.intervalle ?? []) {
		if (prepared) continue
		const connection = interval.verbindungen?.find(candidate =>
			candidate.verbindung?.verbindungsAbschnitte?.[0] !== undefined)
		const journey = connection?.verbindung
		const template = journey?.verbindungsAbschnitte?.[0]
		if (!journey || !template) continue
		prepared = true
		connection.abPreis = { betrag: 28.99 }
		journey.angebotsPreis = { betrag: 28.99 }
		journey.umstiegsAnzahl = 1
		journey.verbindungsAbschnitte = [
			visualSection(
				template,
				{ name: 'Berlin Hbf', extId: '8098160', time: '2026-08-20T06:36:00' },
				{ name: 'Fulda', extId: '8000115', time: '2026-08-20T08:00:00' },
				'ICE 1003',
				'1003',
			),
			visualSection(
				template,
				{ name: 'Fulda', extId: '8000115', time: '2026-08-20T08:07:00' },
				{ name: 'M\u00fcnchen Hbf', extId: '8000261', time: '2026-08-20T10:45:00' },
				'ICE 88',
				'88',
			),
		]
	}
	return JSON.stringify(response)
}

/**
 * The connection most travellers actually choose (2026-09-06): RE 57 to Fulda,
 * ICE 88 on to Muenchen, one through fare. The checks then answer for the ICE.
 */
const withRegionalFeeder = (body: string): string => {
	const response = JSON.parse(body) as VisualBestPriceResponse
	let prepared = false
	for (const interval of response.intervalle ?? []) {
		if (prepared) continue
		const connection = interval.verbindungen?.find(candidate =>
			candidate.verbindung?.verbindungsAbschnitte?.[0] !== undefined)
		const journey = connection?.verbindung
		const template = journey?.verbindungsAbschnitte?.[0]
		if (!journey || !template) continue
		prepared = true
		connection.abPreis = { betrag: 28.99 }
		journey.angebotsPreis = { betrag: 28.99 }
		journey.umstiegsAnzahl = 1
		const feeder = visualSection(
			template,
			{ name: 'Berlin Hbf', extId: '8098160', time: '2026-08-20T06:36:00' },
			{ name: 'Fulda', extId: '8000115', time: '2026-08-20T08:00:00' },
			'RE 57',
			'57',
		)
		if (feeder.verkehrsmittel) {
			feeder.verkehrsmittel.produktGattung = 'REGIONAL'
			feeder.verkehrsmittel.kategorie = 'RE'
		}
		journey.verbindungsAbschnitte = [
			feeder,
			visualSection(
				template,
				{ name: 'Fulda', extId: '8000115', time: '2026-08-20T08:07:00' },
				{ name: 'München Hbf', extId: '8000261', time: '2026-08-20T10:45:00' },
				'ICE 88',
				'88',
			),
		]
	}
	return JSON.stringify(response)
}

/** The feeder connection as the journeys endpoint answers it, at the given fare. */
const visualFeederJourneys = (body: string, price: number): string => {
	const response = JSON.parse(body) as VisualBestPriceResponse
	const journey = response.intervalle?.[0]?.verbindungen?.[0]?.verbindung
	if (!journey) return JSON.stringify({ verbindungen: [] })
	return JSON.stringify({ verbindungen: [{ ...journey, hasTeilpreis: false, angebotsPreis: { betrag: price } }] })
}

/** A covered regional response whose regular fare must never look like the holder's price. */
const withRegionalConnections = (body: string): string => {
	const response = JSON.parse(body) as VisualBestPriceResponse
	for (const interval of response.intervalle ?? []) {
		for (const offer of interval.verbindungen ?? []) {
			for (const section of offer.verbindung?.verbindungsAbschnitte ?? []) {
				if (!section.verkehrsmittel) continue
				const number = section.verkehrsmittel.nummer ?? '7'
				section.verkehrsmittel.produktGattung = 'REGIONAL'
				section.verkehrsmittel.kategorie = 'RE'
				section.verkehrsmittel.name = `RE ${number}`
			}
		}
	}
	return JSON.stringify(response)
}

const visualRescueResponse = (body: string): string => {
	const response = JSON.parse(body) as VisualBestPriceResponse
	const template = response.intervalle?.[0]?.verbindungen?.[0]?.verbindung?.verbindungsAbschnitte?.[0]
	if (!template) return JSON.stringify({ verbindungen: [] })
	const journey: VisualRawJourney = {
		umstiegsAnzahl: 0,
		angebotsPreis: { betrag: 89.9 },
		verbindungsAbschnitte: [visualSection(
			template,
			{ name: 'Fulda', extId: '8000115', time: '2026-08-20T08:30:00' },
			{ name: 'M\u00fcnchen Hbf', extId: '8000261', time: '2026-08-20T10:52:00' },
			'ICE 90',
			'90',
		)],
	}
	return JSON.stringify({ verbindungen: [journey] })
}
/*
 * A recorded first-class day whose fare is an UPGRADE, and the ladder that says
 * so. Captured live 2026-08-20 from Bochum Hbf -> Muenster(Westf)Hbf; the row
 * gains a chip and a two-sentence German note, which is the longest label the
 * connection row carries and therefore the one worth measuring at 320 px.
 */
const UPGRADE_FIXTURE = readFileSync(
	new URL('../fixtures/tagesbestpreis-first-class-upgrade.json', import.meta.url), 'utf8')
const UPGRADE_LADDER = readFileSync(
	new URL('../fixtures/recon-first-class-upgrade.json', import.meta.url), 'utf8')

const secondClassUpgradeDay = (): string => {
	const parsed = JSON.parse(UPGRADE_FIXTURE) as {
		intervalle: Array<{
			preis?: { betrag: number }
			verbindungen?: Array<{ abPreis?: { betrag: number }, klasse?: string }>
		}>
	}
	for (const interval of parsed.intervalle) {
		if (interval.preis) interval.preis.betrag = 17.99
		for (const offer of interval.verbindungen ?? []) {
			if (offer.abPreis) offer.abPreis.betrag = 17.99
			offer.klasse = 'KLASSE_2'
		}
	}
	return JSON.stringify(parsed)
}
/** Inside the installed clock's sales window (FIXED_NOW is 2026-08-18). */
const UPGRADE_DAY = '2026-08-20'
const UPGRADE_STATIONS = {
	'Bochum Hbf': {
		id: 'A=1@O=Bochum Hbf@X=7223273@Y=51478607@U=80@L=8000041@',
		extId: '8000041', name: 'Bochum Hbf', lat: 51.478607, lon: 7.223273, products: ['ICE', 'IC'],
	},
	'M\u00fcnster(Westf)Hbf': {
		id: 'A=1@O=M\u00fcnster(Westf)Hbf@X=7635716@Y=51956563@U=80@L=8000263@',
		extId: '8000263', name: 'M\u00fcnster(Westf)Hbf', lat: 51.956563, lon: 7.635716, products: ['ICE', 'IC'],
	},
}
const SEARCH_STATIONS = {
	'Berlin Hbf': {
		id: 'A=1@O=Berlin Hbf@X=13369549@Y=52525589@U=80@L=8098160@',
		extId: '8098160', name: 'Berlin Hbf', lat: 52.525589, lon: 13.369549, products: ['ICE', 'IC'],
	},
	'München Hbf': {
		id: 'A=1@O=München Hbf@X=11558339@Y=48140229@U=80@L=8000261@',
		extId: '8000261', name: 'München Hbf', lat: 48.140229, lon: 11.558339, products: ['ICE', 'IC'],
	},
	// The second station a traveller would really name beside München Hbf, and
	// one of the longest labels the comparison row has to hold at 320px.
	'München-Pasing': {
		id: 'A=1@O=München-Pasing@X=11461876@Y=48149856@U=80@L=8004158@',
		extId: '8004158', name: 'München-Pasing', lat: 48.149856, lon: 11.461876, products: ['ICE', 'IC'],
	},
	Fulda: {
		id: 'A=1@O=Fulda@X=9684262@Y=50554730@U=80@L=8000115@',
		extId: '8000115', name: 'Fulda', lat: 50.55473, lon: 9.684262, products: ['ICE', 'IC'],
	},
	Hann: {
		id: 'A=1@O=Hannover Hbf@X=9741017@Y=52376764@U=80@L=8000152@',
		extId: '8000152', name: 'Hannover Hbf', lat: 52.376764, lon: 9.741017, products: ['ICE', 'IC'],
	},
}

const visualCachedDay = (isoDay: string): CachedDay => ({
	price: 70.99,
	durationMs: 4 * 60 * 60 * 1000 + 9 * 60 * 1000,
	changes: 0,
	partial: false,
	occupancy: 1,
	disruption: null,
	intervals: [{
		from: isoDay + 'T00:00:00',
		to: isoDay + 'T07:00:00',
		price: 70.99,
		isBest: true,
		partial: false,
	}],
})

const VISUAL_SEARCH_STATE = (() => {
	const state = emptyAppState()
	state.onboardedAt = FIXED_NOW
	state.settings.defaults.filters = noFilters()
	// One pinned route plus four recents: enough to render both groups of the
	// Angeheftet/Zuletzt section and the "+1 weitere" toggle behind the recents.
	const visualRoute = (id: string, from: string, to: string, fare: number, agoMs: number, pinned = false) => ({
		id: `route-${id}`,
		origin: { id: `route-${id}-o`, extId: '', name: from },
		destination: { id: `route-${id}-d`, extId: '', name: to },
		lastUsedAt: FIXED_NOW - agoMs, pinned, lastCheapest: fare,
	})
	state.routes = [
		visualRoute('pinned', 'Berlin Hbf', 'M\u00fcnchen Hbf', 44.99, 30 * 60 * 1000, true),
		visualRoute('r1', 'Hamburg Hbf', 'K\u00f6ln Hbf', 39.99, 2 * 60 * 60 * 1000),
		visualRoute('r2', 'Leipzig Hbf', 'Frankfurt Hbf', 29.99, 26 * 60 * 60 * 1000),
		visualRoute('r3', 'Dresden Hbf', 'Berlin Hbf', 19.99, 3 * 24 * 60 * 60 * 1000),
		visualRoute('r4', 'M\u00fcnchen Hbf', 'Hamburg Hbf', 79.99, 6 * 24 * 60 * 60 * 1000),
	]
	const options = defaultFareOptions()
	const outboundDays = ['2026-08-19', '2026-08-20', '2026-08-21', '2026-08-22', '2026-08-23']
	const inboundDays = ['2026-08-21', '2026-08-22', '2026-08-23', '2026-08-24', '2026-08-25', '2026-08-26', '2026-08-27']
	state.cache = {
		[cacheKey(SEARCH_STATIONS['Berlin Hbf'].id, SEARCH_STATIONS['M\u00fcnchen Hbf'].id, options)]: {
			storedAt: FIXED_NOW,
			days: Object.fromEntries(outboundDays.map(day => [day, visualCachedDay(day)])),
		},
		[cacheKey(SEARCH_STATIONS['M\u00fcnchen Hbf'].id, SEARCH_STATIONS['Berlin Hbf'].id, options)]: {
			storedAt: FIXED_NOW,
			days: Object.fromEntries(inboundDays.map(day => [day, visualCachedDay(day)])),
		},
	}
	return state
})()

const JOURNEYS = [
	{
		id: 'visual-upcoming',
		createdAt: Date.parse('2026-08-18T07:30:00+02:00'),
		legs: [{
			line: 'ICE 1005', category: 'ICE', number: '1005',
			from: 'Berlin Hbf', to: 'M\u00fcnchen Hbf',
			fromExtId: '8098160', toExtId: '8000261',
			departure: '2026-08-19T08:29:00+02:00', arrival: '2026-08-19T12:03:00+02:00',
			fromPlatform: '1', toPlatform: '18', direction: 'M\u00fcnchen Hbf',
			actualArrival: null, cancelled: false, occupancy: { first: 1, second: 3 },
		}],
		options: defaultFareOptions(),
		farePaidEur: 49.99, fareSource: 'search',
		fareUpdatedAt: Date.parse('2026-08-18T07:30:00+02:00'), lastCheckedAt: null,
		connectionCheck: {
			checkedAt: Date.parse('2026-08-18T08:30:00+02:00'), resolvedLegs: 1, totalLegs: 1,
			changes: [{ kind: 'stop-cancelled', legIndex: 0, station: 'M\u00fcnchen Hbf' }],
		},
	},
	{
		id: 'visual-recent',
		createdAt: Date.parse('2026-08-18T07:00:00+02:00'),
		bookedAt: Date.parse('2026-07-01T09:30:00+02:00'),
		legs: [{
			line: 'ICE 691', category: 'ICE', number: '691',
			from: 'Hamburg Hbf', to: 'Berlin Hbf',
			fromExtId: '8002549', toExtId: '8098160',
			departure: '2026-08-12T09:01:00+02:00', arrival: '2026-08-12T10:55:00+02:00',
			fromPlatform: '14', toPlatform: '6', fromPlatformActual: '13',
			direction: 'Berlin Ostbahnhof', actualArrival: '2026-08-12T11:13:00+02:00',
			cancelled: false,
		}],
		farePaidEur: null, lastCheckedAt: Date.parse('2026-08-12T11:13:00+02:00'),
		booking: {
			offerName: 'Sparpreis', travelClass: 'second', travellerCount: 1,
			seatReservation: true,
		},
		source: {
			kind: 'db-account', externalRef: 'visual-order', fingerprint: 'visual-fingerprint',
		},
	},
	{
		// A 75-minute arrival with a known fare: the one journey that renders the
		// full compensation estimate, so the claim card stays under pixel guard.
		id: 'visual-claim',
		createdAt: Date.parse('2026-08-06T18:00:00+02:00'),
		legs: [{
			line: 'ICE 923', category: 'ICE', number: '923',
			from: 'K\u00f6ln Hbf', to: 'Hannover Hbf',
			fromExtId: '8000207', toExtId: '8000152',
			departure: '2026-08-07T10:48:00+02:00', arrival: '2026-08-07T12:31:00+02:00',
			fromPlatform: '4', toPlatform: '9', direction: 'Berlin Hbf',
			actualArrival: '2026-08-07T13:02:00+02:00', cancelled: false,
		}, {
			line: 'ICE 645', category: 'ICE', number: '645',
			from: 'Hannover Hbf', to: 'Berlin Hbf',
			fromExtId: '8000152', toExtId: '8098160',
			departure: '2026-08-07T12:45:00+02:00', arrival: '2026-08-07T13:56:00+02:00',
			fromPlatform: '12', toPlatform: '14', direction: 'Berlin Ostbahnhof',
			actualArrival: '2026-08-07T15:11:00+02:00', cancelled: false,
		}],
		farePaidEur: 89.9, fareSource: 'manual',
		fareUpdatedAt: Date.parse('2026-08-07T16:00:00+02:00'),
		lastCheckedAt: Date.parse('2026-08-07T15:11:00+02:00'),
	},
	{
		id: 'visual-archive',
		createdAt: Date.parse('2026-06-01T07:00:00+02:00'),
		legs: [{
			line: 'ICE 706', category: 'ICE', number: '706',
			from: 'M\u00fcnchen Hbf', to: 'Berlin Hbf',
			fromExtId: '8000261', toExtId: '8098160',
			departure: '2026-06-01T08:55:00+02:00', arrival: '2026-06-01T12:33:00+02:00',
			actualArrival: null, cancelled: false,
		}],
		farePaidEur: 62.9, fareSource: 'manual',
		fareUpdatedAt: Date.parse('2026-06-01T07:00:00+02:00'),
		lastCheckedAt: Date.parse('2026-06-01T12:33:00+02:00'),
	},
] satisfies TrackedJourney[]

// Commuter design 4 (2026-12-06): RE 4 on the Deutschlandticket, then a
// separately bought ICE entered by hand. The RE arrived 25 min late, the
// traveller went on with ICE 605: two tickets, no amount from the ICE fare.
const separateTicketLeg = (over: Partial<TrackedJourney['legs'][number]>): TrackedJourney['legs'][number] => ({
	line: 'RE 4', category: 'RE', number: '4',
	from: 'Bamberg', to: 'N\u00fcrnberg Hbf', fromExtId: '8000025', toExtId: '8000284',
	departure: '2026-08-13T11:58:00+02:00', arrival: '2026-08-13T12:36:00+02:00',
	actualArrival: null, cancelled: false, ...over,
})
const SEPARATE_ICE_1601 = separateTicketLeg({
	line: 'ICE 1601', category: 'ICE', number: '1601', from: 'N\u00fcrnberg Hbf', to: 'M\u00fcnchen Hbf',
	fromExtId: '8000284', toExtId: '8000261',
	departure: '2026-08-13T12:50:00+02:00', arrival: '2026-08-13T13:47:00+02:00',
})
const SEPARATE_ICE_605 = separateTicketLeg({
	line: 'ICE 605', category: 'ICE', number: '605', from: 'N\u00fcrnberg Hbf', to: 'M\u00fcnchen Hbf',
	fromExtId: '8000284', toExtId: '8000261',
	departure: '2026-08-13T13:15:00+02:00', arrival: '2026-08-13T14:26:00+02:00',
	actualArrival: '2026-08-13T14:57:00+02:00',
})
const SEPARATE_TICKET_JOURNEYS = [
	{
		id: 'visual-separate-feeder',
		createdAt: Date.parse('2026-08-12T18:00:00+02:00'),
		legs: [separateTicketLeg({ actualArrival: '2026-08-13T13:01:00+02:00' }), SEPARATE_ICE_605],
		bookedLegs: [separateTicketLeg({}), SEPARATE_ICE_1601],
		farePaidEur: 39.9, fareSource: 'manual',
		fareUpdatedAt: Date.parse('2026-08-12T18:00:00+02:00'),
		lastCheckedAt: Date.parse('2026-08-13T14:57:00+02:00'),
		options: {
			...defaultFareOptions(),
			travellers: [{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: true }],
		},
	},
] satisfies TrackedJourney[]

const FLEX_TICKET_JOURNEYS = [
	{
		...JOURNEYS[0],
		id: 'visual-flex-ticket',
		farePaidEur: 89.9,
		fareSource: 'db-account' as const,
		booking: { offerName: 'Flexpreis', travelClass: 'second' as const },
		existingTicket: {
			kind: 'flex' as const, source: 'db-account' as const,
			validity: 'db-booking' as const, boughtWithDb: true,
		},
		source: {
			kind: 'db-account' as const,
			externalRef: 'visual-flex-order',
			fingerprint: 'visual-flex-fingerprint',
		},
	},
	{
		...JOURNEYS[2],
		id: 'visual-flex-balance',
		existingTicket: {
			kind: 'flex' as const, source: 'manual' as const,
			validity: 'self-confirmed' as const, boughtWithDb: true,
		},
		compensationReceivedEur: 44.95,
		compensationUpdatedAt: Date.parse('2026-08-16T12:00:00+02:00'),
	},
] satisfies TrackedJourney[]

/*
 * The same list on its travel day (2026-09 design, 2a/3a): the next journey
 * departs this evening, so Fahrten opens its companion by itself and the
 * collapsed card carries "Heute" plus "Live ansehen".
 */
const TRAVEL_DAY_JOURNEYS = [
	{
		...JOURNEYS[0],
		id: 'visual-travel-day',
		connectionCheck: undefined,
		legs: [{
			...JOURNEYS[0].legs[0],
			departure: '2026-08-18T18:29:00+02:00', arrival: '2026-08-18T22:03:00+02:00',
		}],
	},
	...JOURNEYS.slice(1),
] satisfies TrackedJourney[]

/*
 * Sitting in the train (2026-09 design, 4b/5c): the ride state is the one the
 * tester asked about, so it gets its own baseline - progress strip, the seat
 * from the DB order, and the two quiet actions under the live facts.
 */
const RIDING_JOURNEYS = [{
	id: 'visual-riding',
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
	fareSource: 'db-account',
	lastCheckedAt: Date.parse('2026-08-18T09:55:00+02:00'),
	booking: {
		offerName: 'Sparpreis', travelClass: 'second', travellerCount: 1,
		seatReservation: true, orderNumber: 'XW7Q2M',
		validFrom: '2026-08-18T00:00:00+02:00', validUntil: '2026-08-19T03:00:00+02:00',
		direction: 'outbound',
	},
	source: { kind: 'db-account', externalRef: 'visual-order', fingerprint: 'visual-riding-fp' },
}] satisfies TrackedJourney[]

const RIDING_BOARD = {
	bahnhofstafelAbfahrtPositionen: [{
		zuglaufId: 'visual-riding-run',
		mitteltext: 'ICE 691',
		richtung: 'Hannover Hbf',
		abgangsDatum: '2026-08-18T09:30:00+02:00',
		gleis: '14',
		wagenreihung: false,
	}],
}

const RIDING_RUN = {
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

const station = (name: string, extId: string) => ({ id: `visual-${extId}`, extId, name })

const WATCHES = [
	{
		...emptyWatchState(),
		id: 'visual-active',
		origin: station('Berlin Hbf', '8098160'),
		destination: station('M\u00fcnchen Hbf', '8000261'),
		options: defaultFareOptions(),
		filters: noFilters(),
		threshold: 60,
		days: 1,
		dates: ['2026-08-20'],
		createdAt: Date.parse('2026-08-10T08:00:00+02:00'),
		lastCheckedAt: FIXED_NOW - 12 * 60_000,
		observations: {
			'2026-08-20': [
				{ at: Date.parse('2026-08-17T09:00:00+02:00'), price: 79.99, connection: null },
				{
					at: Date.parse('2026-08-18T09:52:00+02:00'),
					price: 59.99,
					connection: {
						departure: '2026-08-20T08:29:00+02:00',
						arrival: '2026-08-20T12:03:00+02:00',
						durationMs: 12_840_000,
						changes: 0,
						lines: ['ICE 1005'],
						occupancy: 2,
						disruption: null,
					},
				},
			],
		},
	},
	{
		...emptyWatchState(),
		id: 'visual-range',
		origin: station('M\u00fcnchen Hbf', '8000261'),
		destination: station('Berlin Hbf', '8098160'),
		options: {
			...defaultFareOptions(),
			travellers: [{ type: 'ERWACHSENER', bahncard: 'BC25_2' }],
			products: ['ICE'],
		},
		filters: { ...noFilters(), departureAfterMinutes: 8 * 60 },
		threshold: 16.99,
		days: 7,
		dates: ['2026-09-11', '2026-09-12', '2026-09-13', '2026-09-14', '2026-09-15', '2026-09-16', '2026-09-17'],
		createdAt: Date.parse('2026-08-04T08:00:00+02:00'),
		lastCheckedAt: FIXED_NOW - 12 * 60_000,
		observations: {
			'2026-09-11': [{ at: FIXED_NOW - 13 * 86_400_000, price: 45.99, connection: null }],
			'2026-09-12': [{ at: FIXED_NOW - 13 * 86_400_000, price: 27.99, connection: null }],
			'2026-09-13': [{ at: FIXED_NOW - 12 * 86_400_000, price: 65.99, connection: null }],
			'2026-09-14': [{ at: FIXED_NOW - 12 * 86_400_000, price: 23.99, connection: null }],
			'2026-09-15': [
				{ at: FIXED_NOW - 14 * 86_400_000, price: 22.99, connection: null },
				{ at: FIXED_NOW - 9 * 86_400_000, price: 21.99, connection: null },
				{
					at: FIXED_NOW - 86_400_000,
					price: 17.99,
					connection: {
						departure: '2026-09-15T08:29:00+02:00',
						arrival: '2026-09-15T12:03:00+02:00',
						durationMs: 12_840_000,
						changes: 0,
						lines: ['ICE 1005'],
						occupancy: 2,
						disruption: null,
					},
				},
			],
			'2026-09-16': [{ at: FIXED_NOW - 11 * 86_400_000, price: 39.99, connection: null }],
			'2026-09-17': [{ at: FIXED_NOW - 11 * 86_400_000, price: 89.99, connection: null }],
		},
	},
	{
		...emptyWatchState(),
		id: 'visual-foreign',
		origin: station('Berlin Hbf', '8098160'),
		destination: station('Warszawa Centralna', '5100065'),
		options: defaultFareOptions(),
		filters: noFilters(),
		threshold: null,
		days: 1,
		dates: ['2026-10-02'],
		createdAt: Date.parse('2026-08-10T08:00:00+02:00'),
		lastCheckedAt: FIXED_NOW - 12 * 60_000,
		observations: {
			'2026-10-02': [{
				at: FIXED_NOW - 2 * 3600_000,
				price: 20.9,
				connection: null,
				provider: {
					id: 'pkp', name: 'PKP',
					originalPrice: { amount: 89, currency: 'PLN' },
					approximation: { source: 'ECB', observedOn: '2026-08-17', unitsPerEuro: 4.2584 },
				},
			}],
		},
	},
	{
		...emptyWatchState(),
		id: 'visual-commute',
		label: 'Pendeln: M\u00fcnchen \u2192 Augsburg',
		origin: station('M\u00fcnchen Hbf', '8000261'),
		destination: station('Augsburg Hbf', '8000013'),
		options: { ...defaultFareOptions(), travellers: [{ type: 'ERWACHSENER', bahncard: 'BC50_2' }] },
		filters: noFilters(),
		threshold: null,
		days: 1,
		repeat: { weekdays: [0, 3], weeks: 6 },
		createdAt: Date.parse('2026-08-01T08:00:00+02:00'),
		lastCheckedAt: FIXED_NOW - 12 * 60_000,
		observations: {
			'2026-08-20': [{ at: FIXED_NOW - 3 * 86_400_000, price: 12.99, connection: null }],
			'2026-08-24': [{ at: FIXED_NOW - 3 * 86_400_000, price: 14.99, connection: null }],
		},
	},
	{
		...emptyWatchState(),
		id: 'visual-paused',
		origin: station('Hamburg Hbf', '8002549'),
		destination: station('K\u00f6ln Hbf', '8000207'),
		options: defaultFareOptions(),
		filters: noFilters(),
		threshold: null,
		days: 1,
		dates: ['2026-09-26'],
		createdAt: Date.parse('2026-08-09T08:00:00+02:00'),
		paused: true,
		observations: { '2026-09-26': [{ at: FIXED_NOW - 5 * 86_400_000, price: 31.99, connection: null }] },
	},
	{
		...emptyWatchState(),
		id: 'visual-ended',
		origin: station('Leipzig Hbf', '8010205'),
		destination: station('Dresden Hbf', '8010085'),
		options: defaultFareOptions(),
		filters: noFilters(),
		threshold: 25,
		days: 1,
		dates: ['2026-08-01'],
		createdAt: Date.parse('2026-07-20T08:00:00+02:00'),
		observations: { '2026-08-01': [{ at: FIXED_NOW - 20 * 86_400_000, price: 29.99, connection: null }] },
	},
] satisfies Watch[]

test.beforeEach(async ({ page }, testInfo) => {
	testInfo.snapshotSuffix = process.platform === 'linux' ? '-linux' : ''
	const largeTextProject = testInfo.project.name.includes('large-text')
	// Installed, not setFixedTime: the shared request pool paces with
	// `while (nextStartAt > Date.now())`, and under a FROZEN clock the second
	// pooled request of a day (detail beside the first-class comparison) waits
	// forever - the Zug step then shows "lädt die Verbindungen ..." until the
	// test times out. An installed clock starts at the fixed instant and ticks.
	await page.clock.install({ time: FIXED_NOW })
	await page.addInitScript(({ dark, journeys, watches, onboarding, appState }) => {
		localStorage.clear()
		if (!onboarding) localStorage.setItem('bahnsparer.state', JSON.stringify(appState))
		localStorage.setItem('bahnsparer.watches', JSON.stringify(watches))
		localStorage.setItem('bahnsparer.journeys', JSON.stringify(journeys))
		localStorage.setItem('bahnsparer.theme', dark ? 'dark' : 'light')
	}, {
		dark: testInfo.project.name.includes('dark'),
		journeys: testInfo.title.includes('Flex ticket surfaces')
			? FLEX_TICKET_JOURNEYS
			: testInfo.title.includes('separate tickets') ? SEPARATE_TICKET_JOURNEYS
			: testInfo.title.includes('journey history')
			? JOURNEYS
			: testInfo.title.includes('live ride') ? RIDING_JOURNEYS
			: testInfo.title.includes('travel day') ? TRAVEL_DAY_JOURNEYS : [],
		watches: testInfo.title.includes('price alert') ? WATCHES : [],
		onboarding: testInfo.title.includes('onboarding'),
		appState: testInfo.title.includes('missed-connection preview')
			? { ...VISUAL_SEARCH_STATE, cache: {} }
			: testInfo.title.includes('English primary screens')
				? { onboardedAt: FIXED_NOW, settings: { language: 'en' } }
			: (testInfo.title.includes('reworked trip overview') ||
				testInfo.title.includes('tracked fare prompt'))
				? VISUAL_SEARCH_STATE
			// The home screen keeps the saved routes so the Angeheftet/Zuletzt
			// groups render, without the trip-overview fixture's fare cache.
			: testInfo.title.includes('primary screens')
				? { onboardedAt: FIXED_NOW, routes: VISUAL_SEARCH_STATE.routes }
			: testInfo.title.includes('options sheets')
				? { onboardedAt: FIXED_NOW }
			: { onboardedAt: FIXED_NOW, settings: { version: 10, defaults: { filters: noFilters() } } },
	})
	if (testInfo.title.includes('reworked trip overview') || testInfo.title.includes('regional feeder')) {
		await page.addInitScript(() => {
			const listeners: Array<(event: unknown) => void> = []
			;(window as unknown as { bahnsparerDesktop: unknown }).bahnsparerDesktop = {
				request: async (request: {
					url: string
					method: string
					headers: Record<string, string>
					body: string | null
				}) => {
					const response = await fetch(`/__db_relay?url=${encodeURIComponent(request.url)}`, {
						method: request.method,
						headers: request.headers,
						body: request.body,
					})
					return {
						status: Number(response.headers.get('x-upstream-status') ?? response.status),
						body: await response.text(),
					}
				},
				clearCookies: async () => undefined,
				sellerCheckout: {
					openWebView: async () => ({ id: '0'.repeat(32) }),
					executeScript: async () => undefined,
					show: async () => undefined,
					close: async () => undefined,
					onEvent: (listener: (event: unknown) => void) => { listeners.push(listener) },
				},
			}
		})
	}
	if (testInfo.title.includes('live ride')) {
		const ridingRun = testInfo.title.includes('last estimate') ? {
			...RIDING_RUN,
			halte: RIDING_RUN.halte.map(stop => stop.ort.evaNr === '8000152'
				? { ...stop, ezAnkunftsDatum: '2026-08-18T11:22:00+02:00' } : stop),
		} : RIDING_RUN
		await page.route('**/__db_relay?**', async route => {
			const upstream = new URL(route.request().url()).searchParams.get('url')
			const target = upstream ? new URL(upstream) : null
			const body = target?.pathname.includes('/bahnhofstafel/ankunft')
				? { bahnhofstafelAnkunftPositionen: RIDING_BOARD.bahnhofstafelAbfahrtPositionen.map(row => ({ ...row, ankunftsDatum: '2026-08-18T10:45:00+02:00' })) }
				: target?.pathname.includes('/bahnhofstafel/abfahrt')
				? RIDING_BOARD
				: target?.pathname.includes('/zuglauf/') ? ridingRun : {}
			await route.fulfill({
				status: 200,
				contentType: 'application/json',
				headers: { 'x-upstream-status': '200' },
				body: JSON.stringify(body),
			})
		})
	}
	if (testInfo.title.includes('first-class upgrade') ||
		testInfo.title.includes('selected first-class comparison')) {
		await page.route('**/__db_relay?**', async route => {
			const upstream = new URL(route.request().url()).searchParams.get('url')
			const target = upstream ? new URL(upstream) : null
			const reply = (body: string, contentType = 'application/json') => route.fulfill({
				status: 200, contentType, headers: { 'x-upstream-status': '200' }, body,
			})
			if (target?.hostname === 'data-api.ecb.europa.eu') {
				return reply([
					'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE',
					'EXR.D.CZK.EUR.SP00.A,D,CZK,EUR,SP00,A,2026-08-18,24.1',
				].join('\n'), 'text/csv')
			}
			// The seat fixtures answer for the ICE the state rides: behind the RE
			// feeder that is ICE 88, everywhere else the direct ICE 1501.
			const seatTrain = testInfo.title.includes('regional feeder') ? SEAT_TRAIN_ICE_88 : SEAT_TRAIN_ICE_1501
			if (target?.hostname === 'www.cd.cz') {
				if (target.pathname === '/en/spojeni-a-jizdenka/' && route.request().method() === 'GET') {
					return reply('<input name="__RequestVerificationToken" value="bootstrap-token">', 'text/html')
				}
				if (target.pathname === '/en/spojeni-a-jizdenka/') {
					return reply(JSON.stringify({ guid: VISUAL_RESERVATION_GUID }))
				}
				if (target.pathname.includes('/spojeni-tam/')) return reply(visualCdConnectionHtml(seatTrain), 'text/html')
				if (target.pathname.endsWith('/selectconnection/')) return reply('')
				if (target.pathname.includes('/cesta/')) return reply(visualCdJourneyHtml(seatTrain), 'text/html')
				if (target.pathname.endsWith('/ServiceReservationComputePrice/')) {
					return reply(JSON.stringify({ reservation: { price: 7400, error: null }, hasError: false }))
				}
			}
			const query = target?.searchParams.get('suchbegriff')
			const json = (body: string) => route.fulfill({
				status: 200,
				contentType: 'application/json',
				headers: { 'x-upstream-status': '200' },
				body,
			})
			if (query) {
				const station = UPGRADE_STATIONS[query as keyof typeof UPGRADE_STATIONS]
				return json(JSON.stringify(station ? [station] : []))
			}
				if (target?.pathname.endsWith('/recon')) {
				const request = route.request().postDataJSON() as { klasse?: string }
				if (request.klasse === 'KLASSE_2') {
					return json(JSON.stringify({ verbindungen: [{ reiseAngebote: [{
						name: 'Normalpreis', klasse: 'KLASSE_2', preis: { betrag: 17.99 },
						teilpreis: false, konditionsAnzeigen: [],
					}] }] }))
				}
					return json(UPGRADE_LADDER.replaceAll('2026-09-03', UPGRADE_DAY))
				}
				if (testInfo.title.includes('selected first-class comparison')) {
					const request = route.request().postDataJSON() as { klasse?: string } | null
					if (request?.klasse === 'KLASSE_2') {
						return json(secondClassUpgradeDay().replaceAll('2026-09-03', UPGRADE_DAY))
					}
				}
				return json(UPGRADE_FIXTURE.replaceAll('2026-09-03', UPGRADE_DAY))
		})
	}
	if (testInfo.title.includes('reworked trip overview') ||
		testInfo.title.includes('one chosen journey') ||
		testInfo.title.includes('second station') ||
		testInfo.title.includes('tracked fare prompt') ||
		testInfo.title.includes('missed-connection preview') ||
		testInfo.title.includes('fixed train step') ||
		testInfo.title.includes('same-day return shows') ||
		testInfo.title.includes('unpriced fixed day') ||
		testInfo.title.includes('connection details explain') ||
		testInfo.title.includes('reliability explanation') ||
		testInfo.title.includes('verified BahnCard campaign') ||
		testInfo.title.includes('filter sheet lists') ||
		testInfo.title.includes('mixed first-class legs') ||
		testInfo.title.includes('loading comparisons') ||
		testInfo.title.includes('D-Ticket calendar') ||
		testInfo.title.includes('D-Ticket price source') ||
		testInfo.title.includes('station picker') ||
		testInfo.title.includes('options sheets') ||
		testInfo.title.includes('Tag step') ||
		testInfo.title.includes('day comparison view') ||
		testInfo.title.includes('every long-distance train') ||
		testInfo.title.includes('Flex ticket surfaces') ||
		testInfo.title.includes('regional feeder') ||
		testInfo.title.includes('scan in progress')) {
		await page.route('**/__db_relay?**', async route => {
			const upstream = new URL(route.request().url()).searchParams.get('url')
			const target = upstream ? new URL(upstream) : null
			const reply = (body: string, contentType = 'application/json') => route.fulfill({
				status: 200, contentType, headers: { 'x-upstream-status': '200' }, body,
			})
			if (target?.hostname === 'data-api.ecb.europa.eu') {
				return reply([
					'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE',
					'EXR.D.CZK.EUR.SP00.A,D,CZK,EUR,SP00,A,2026-08-18,24.1',
				].join('\n'), 'text/csv')
			}
			// The seat fixtures answer for the ICE the state rides: behind the RE
			// feeder that is ICE 88, everywhere else the direct ICE 1501.
			const seatTrain = testInfo.title.includes('regional feeder') ? SEAT_TRAIN_ICE_88 : SEAT_TRAIN_ICE_1501
			if (target?.hostname === 'www.cd.cz') {
				if (target.pathname === '/en/spojeni-a-jizdenka/' && route.request().method() === 'GET') {
					return reply('<input name="__RequestVerificationToken" value="bootstrap-token">', 'text/html')
				}
				if (target.pathname === '/en/spojeni-a-jizdenka/') {
					return reply(JSON.stringify({ guid: VISUAL_RESERVATION_GUID }))
				}
				if (target.pathname.includes('/spojeni-tam/')) return reply(visualCdConnectionHtml(seatTrain), 'text/html')
				if (target.pathname.endsWith('/selectconnection/')) return reply('')
				if (target.pathname.includes('/cesta/')) return reply(visualCdJourneyHtml(seatTrain), 'text/html')
				if (target.pathname.endsWith('/ServiceReservationComputePrice/')) {
					return reply(JSON.stringify({ reservation: { price: 7400, error: null }, hasError: false }))
				}
			}
			const query = target?.searchParams.get('suchbegriff')
			const station = query ? SEARCH_STATIONS[query as keyof typeof SEARCH_STATIONS] : null
			if (query) return reply(JSON.stringify(station ? [station] : []))
			let body = FARE_FIXTURE
			if (!station) {
				const request = JSON.parse(route.request().postData() ?? '{}') as {
					abfahrtsHalt?: string
					ankunftsHalt?: string
					anfrageZeitpunkt?: string
					klasse?: string
					nurDeutschlandTicketVerbindungen?: boolean
					deutschlandTicketVorhanden?: boolean
					autonomeReservierungOnly?: boolean
				}
				if (testInfo.title.includes('unpriced fixed day') &&
					target?.pathname.endsWith('/tagesbestpreis')) {
					return reply(JSON.stringify({
						intervalle: [],
						nachrichten: [{ textLang: 'Es ist keine Preisauskunft m\u00f6glich' }],
					}))
				}
				if (target?.pathname.endsWith('/recon') && request.autonomeReservierungOnly === true) {
					return reply(visualDbReservation(testInfo.title.includes('regional feeder')
						? [SEAT_FEEDER_RE_57, SEAT_TRAIN_ICE_88]
						: [seatTrain]))
				}
				if (testInfo.title.includes('loading comparisons') && (
					request.klasse === 'KLASSE_1' || request.nurDeutschlandTicketVerbindungen === true
				)) {
					await new Promise(resolve => setTimeout(resolve, 5_000))
				}
					if (testInfo.title.includes('verified BahnCard campaign') &&
						target?.pathname.endsWith('/recon')) body = RECON_FIXTURE
					const isoDay = request.anfrageZeitpunkt?.slice(0, 10)
				// Every other day answers late, so the calendar is caught half
				// filled: resolved cells beside pending ones under the progress bar.
				if (testInfo.title.includes('scan in progress') && isoDay &&
					target?.pathname.endsWith('/tagesbestpreis') && Number(isoDay.slice(-2)) % 2 === 1) {
					await new Promise(resolve => setTimeout(resolve, 20_000))
				}
				if (testInfo.title.includes('fixed scan in progress') && (
					target?.pathname.endsWith('/fahrplan') || target?.pathname.endsWith('/tagesbestpreis')
				)) {
					await new Promise(resolve => setTimeout(resolve, 20_000))
				}
				if (isoDay) body = body.replaceAll('2026-08-20', isoDay)
				if (testInfo.title.includes('D-Ticket')) {
					body = withRegionalConnections(body)
				}
				if (testInfo.title.includes('mixed first-class legs')) {
					body = target?.pathname.endsWith('/recon')
						? RECON_FIXTURE
						: withMixedFirstClassLegs(body)
				}
				// The second station answers its own, cheaper day, so the row has a
				// real difference to state rather than "same price". Parsed rather
				// than string-replaced: the fixture is pretty-printed, and a
				// minified needle silently matches nothing.
				if (request.ankunftsHalt?.includes('8004158') === true) {
					const priced = JSON.parse(body) as {
						intervalle: Array<{
							preis?: { betrag: number }
							verbindungen?: Array<{ abPreis?: { betrag: number } }>
						}>
					}
					for (const interval of priced.intervalle) {
						if (interval.preis) interval.preis.betrag = 48.99
						for (const offer of interval.verbindungen ?? []) {
							if (offer.abPreis) offer.abPreis.betrag = 48.99
						}
					}
					body = JSON.stringify(priced)
				}
				if (request.abfahrtsHalt?.includes('M\u00fcnchen Hbf')) {
					body = body
						.replaceAll('Berlin Hbf', '__VISUAL_ORIGIN__')
						.replaceAll('M\u00fcnchen Hbf', 'Berlin Hbf')
						.replaceAll('__VISUAL_ORIGIN__', 'M\u00fcnchen Hbf')
						.replaceAll('8098160', '__VISUAL_EVA__')
						.replaceAll('8000261', '8098160')
						.replaceAll('__VISUAL_EVA__', '8000261')
				}
				if (testInfo.title.includes('tracked fare prompt')) {
					body = withPartialConnectionPrices(body)
				}
				if (testInfo.title.includes('missed-connection preview')) {
					body = target?.pathname.endsWith('/fahrplan')
						? visualRescueResponse(body)
						: withTightTransfer(body)
				}
				if (testInfo.title.includes('every long-distance train')) {
					body = withTightTransfer(body)
				}
				if (testInfo.title.includes('regional feeder')) {
					body = withRegionalFeeder(body)
					// The exact-connection requests read the journey shape; the
					// holder's remainder prices only the ICE.
					if (target?.pathname.endsWith('/fahrplan')) {
						body = visualFeederJourneys(body, request.deutschlandTicketVorhanden === true ? 17.39 : 28.99)
					}
				}
			}
			await route.fulfill({
				status: 200,
				contentType: 'application/json',
				headers: { 'x-upstream-status': '200' },
				body,
			})
		})
	}
	await page.goto(`http://127.0.0.1:${process.env.BAHNSPARER_VISUAL_PORT ?? 49173}/`)
	if (largeTextProject) {
		// The app owns this variable: its startup probe intentionally replaces any
		// value injected on <html>. Make Chromium's probe itself emulate 200 %
		// system text, then verify the app has published that measured value.
		await page.addStyleTag({ content: '.native-text-probe { font-size: 32px; }' })
		await expect(page.locator('html')).toHaveCSS('--native-text-size', '32px')
	}
	if (testInfo.title.includes('onboarding')) {
		await expect(page.getByRole('heading', { name: 'Zeit und Geld sparen' })).toBeVisible()
	} else if (testInfo.title.includes('English primary screens')) {
		await expect(page.getByRole('button', { name: 'Fixed date' })).toBeVisible()
	} else {
		await expect(page.getByRole('button', { name: /Preise für \d+ Tage suchen/ })).toBeVisible()
	}
})

test('English primary screens fit every supported layout', async ({ page }) => {
	await expect(page.locator('html')).toHaveAttribute('lang', 'en')
	await expectSafeScreenshot(page, 'english-suche.png')

	await page.getByRole('tab', { name: 'Prices' }).click()
	await expect(page.getByRole('heading', { name: 'Price alerts' })).toBeVisible()
	await expectSafeScreenshot(page, 'english-preise.png')

	await page.getByRole('tab', { name: 'Journeys' }).click()
	await expect(page.getByRole('heading', { name: 'Journeys' })).toBeVisible()
	await expect(page.getByText('Search for and select a connection.', { exact: true })).toBeVisible()
	await expect(page.getByText('After booking, tap “Track journey”.', { exact: true })).toBeVisible()
	await expectSafeScreenshot(page, 'english-fahrten.png')

	await page.getByRole('tab', { name: 'Profile' }).click()
	await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible()
	await expect(page.getByRole('button', { name: /DB vouchers.*Manage vouchers/ })).toBeVisible()
	await expect(page.getByRole('region', { name: 'Support Bahnsparer' })).toContainText('Recommendations help.')
	await expect(page.getByRole('button', { name: /^Guide/ })).toBeVisible()
	await expect(page.getByRole('button', { name: /^Repeat tour/ })).toBeVisible()
	await expect(page.locator('.settings')).not.toContainText(/nur in|Handbuch|Tour wiederholen/)
	await expectSafeScreenshot(page, 'english-profil.png')

	await page.getByRole('button', { name: /^Language/ }).click()
	await expect(page.getByRole('dialog', { name: 'Language' })).toBeVisible()
	await expectSafeScreenshot(page, 'english-language.png')
})

test('onboarding stays calm and consistent', async ({ page }) => {
	// The web build has neither notification permission nor a background
	// scheduler, so the tour ends on the person page; the separate
	// "Mitteilungen einrichten" page is covered per real platform by
	// onboarding-platform.visual.spec.ts.
	for (let step = 1; step <= 6; step++) {
		await expectSafeScreenshot(page, `onboarding-${step}.png`)
		if (step < 6) await page.getByRole('button', { name: 'Weiter' }).click()
	}

	await expect(page.getByRole('heading', { name: 'Von Max Ritter entwickelt' })).toBeVisible()
	await expect(page.getByRole('link', { name: 'mail@maxritter.net' })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Später' })).toBeVisible()
	await page.getByRole('button', { name: /Los geht/ }).click()
	await expect(page.getByRole('button', { name: /Preise für \d+ Tage suchen/ })).toBeVisible()
})

test('primary screens and manual add dialogs', async ({ page }, testInfo) => {
	await expect(page.locator('.footer')).toHaveCount(0)
	await expectSafeScreenshot(page, 'suche.png')
	if (testInfo.project.name === 'tablet-light') {
		await page.setViewportSize({ width: 960, height: 720 })
		await expectSafeScreenshot(page, 'suche-desktop.png')
		await page.setViewportSize({ width: 1024, height: 1366 })
	}

	// The Favoriten/Zuletzt gesucht groups sit below the form card: favourites
	// first, recents capped at three with the rest behind "+1 weitere".
	const routeGroups = page.locator('.route-group')
	await expect(routeGroups).toHaveCount(2)
	await expect(routeGroups.nth(0).getByText('Favoriten')).toBeVisible()
	await expect(routeGroups.nth(1).getByText('Zuletzt gesucht')).toBeVisible()
	await expect(page.getByRole('button', { name: '+1 weitere' })).toBeVisible()
	await routeGroups.first().evaluate(element => element.scrollIntoView({ block: 'start' }))
	await expectSafeScreenshot(page, 'suche-routen.png')
	await page.evaluate(() => window.scrollTo(0, 0))

	await page.getByRole('tab', { name: 'Preise' }).click()
	await expect(page.getByRole('heading', { name: 'Preisalarme' })).toBeVisible()
	await expect(page.getByRole('heading', {
		name: 'Preise automatisch im Blick.',
	})).toBeVisible()
	await expect(page.getByRole('region', { name: 'Beispiel f\u00fcr einen Preisalarm' })).toBeVisible()
	await expect(page.locator('.footer')).toHaveCount(0)
	await page.evaluate(() => window.scrollTo(0, 0))
	if (testInfo.project.name === 'phone-light' || testInfo.project.name === 'phone-dark') {
		const geometry = await page.evaluate(() => ({
			viewport: window.innerHeight,
			document: document.documentElement.scrollHeight,
		}))
		expect(geometry.document).toBeLessThanOrEqual(geometry.viewport + 1)
	}
	await expectSafeScreenshot(page, 'preise.png')
	if (testInfo.project.name !== 'tablet-light') {
		await page.getByRole('region', { name: 'Beispiel f\u00fcr einen Preisalarm' })
			.evaluate(element => element.scrollIntoView({ block: 'start' }))
		await expectSafeScreenshot(page, 'preise-beispiel.png')
		await page.evaluate(() => window.scrollTo(0, 0))
	}
	if (testInfo.project.name === 'tablet-light') {
		await page.setViewportSize({ width: 960, height: 720 })
		await expectSafeScreenshot(page, 'preise-desktop.png')
		await page.setViewportSize({ width: 1024, height: 1366 })
	}
	await page.getByRole('button', { name: 'Preisalarm hinzufügen' }).click()
	await expect(page.getByRole('dialog')).toBeVisible()
	await expectSafeScreenshot(page, 'preisalarm-hinzufuegen.png')
	await page.getByRole('button', { name: 'Schließen' }).click()

	await page.getByRole('tab', { name: 'Fahrten' }).click()
	await expect(page.getByRole('heading', { name: 'Fahrten' })).toBeVisible()
	await expect(page.getByRole('heading', {
		name: 'Begleitet bis zur Ankunft.',
	})).toBeVisible()
	// Before the first journey the ledger is a heading and one sentence, not dashes.
	await expect(page.getByText('F\u00fcllt sich mit deiner ersten Fahrt.')).toBeVisible()
	await expect(page.locator('.footer')).toHaveCount(0)
	await page.evaluate(() => window.scrollTo(0, 0))
	if (testInfo.project.name === 'phone-light' || testInfo.project.name === 'phone-dark') {
		const geometry = await page.evaluate(() => ({
			viewport: window.innerHeight,
			document: document.documentElement.scrollHeight,
		}))
		expect(geometry.document).toBeLessThanOrEqual(geometry.viewport + 1)
	}
	await expectSafeScreenshot(page, 'fahrten.png')
	if (testInfo.project.name !== 'tablet-light') {
		await page.getByRole('heading', { name: 'Deine sp\u00e4tere Bilanz' })
			.evaluate(element => element.scrollIntoView({ block: 'start' }))
		await expectSafeScreenshot(page, 'fahrten-bilanz.png')
		await page.evaluate(() => window.scrollTo(0, 0))
	}
	if (testInfo.project.name === 'tablet-light') {
		await page.setViewportSize({ width: 960, height: 720 })
		await expectSafeScreenshot(page, 'fahrten-desktop.png')
		await page.setViewportSize({ width: 1024, height: 1366 })
	}
	await page.getByRole('button', { name: 'Fahrt hinzufügen' }).click()
	await expect(page.getByRole('dialog')).toBeVisible()
	await expectSafeScreenshot(page, 'fahrt-hinzufuegen.png')
	await page.getByRole('button', { name: 'Schließen' }).click()

	await page.getByRole('tab', { name: 'Profil' }).click()
	await expect(page.getByRole('heading', { name: 'Profil' })).toBeVisible()
	await expect(page.locator('.profile-footer')).toHaveCount(1)
	await page.evaluate(() => window.scrollTo(0, 0))
	await expectSafeScreenshot(page, 'profil.png')
	await page.locator('.profile-support').scrollIntoViewIfNeeded()
	await expectSafeScreenshot(page, 'profil-unterstuetzung.png')
	if (testInfo.project.name === 'tablet-light') {
		await page.setViewportSize({ width: 1440, height: 900 })
		const profile = page.locator('.profile-hub')
		const groupLeftEdges = await profile.locator('.settings-group').evaluateAll(groups =>
			groups.map(group => Math.round(group.getBoundingClientRect().left)))
		expect(new Set(groupLeftEdges).size).toBe(1)
		expect(await profile.evaluate(element => element.getBoundingClientRect().width)).toBeLessThanOrEqual(704)
		await expectSafeScreenshot(page, 'profil-desktop.png')
		await page.setViewportSize({ width: 1024, height: 1366 })
	}
	// Every row names its value (PR1); the expert options sit one sheet below.
	await expect(page.getByRole('button', { name: /^Standardfilter/ })).toContainText('Umweg bis 1 h')
	await expect(page.getByText('gibt es auf Android und iOS')).toBeVisible()
	await page.getByRole('button', { name: /^Reisende & Klasse/ }).click()
	const reisende = page.getByRole('dialog', { name: 'Reisende & Klasse' })
	await expect(reisende.getByRole('group', { name: 'Person 1' })).toBeVisible()
	await expect(reisende.getByRole('checkbox', { name: 'Fahrradmitnahme als Standard' })).toBeVisible()
	// Pin the sheet body to the top before capturing.
	await reisende.locator('.sheet-body').evaluate(element => element.scrollTo(0, 0))
	await expectSafeScreenshot(page, 'profil-reisende.png')
	await reisende.getByRole('button', { name: 'Fertig' }).click()
	// PR10: personal DB vouchers (mydealz request, 2026-09-08), two in the list
	// and the add form below.
	await page.getByRole('button', { name: /^DB-Gutscheine/ }).click()
	const gutscheine = page.getByRole('dialog', { name: 'DB-Gutscheine', exact: true })
	const voucherSummary = gutscheine.locator('.account-vouchers > summary')
	await expect(voucherSummary).toContainText('keine')
	for (const [amount, minimum] of [['10', '29,99'], ['20', '49,99']]) {
		await gutscheine.getByLabel('Gutscheinbetrag in Euro').fill(amount)
		await gutscheine.getByLabel('Mindestbestellwert in Euro').fill(minimum)
		await gutscheine.getByRole('button', { name: 'Gutschein', exact: true }).click()
	}
	await expect(gutscheine.getByRole('list', { name: 'DB-Gutscheine' })).toContainText('20 \u20ac ab 49,99 \u20ac')
	await expectSafeScreenshot(page, 'profil-gutscheine.png')
	await expect(voucherSummary).toContainText('20 \u20ac ab 49,99 \u20ac \u00b7 10 \u20ac ab 29,99 \u20ac')
	await gutscheine.getByRole('button', { name: 'Fertig' }).click()
	await page.getByRole('button', { name: /^Standardfilter/ }).click()
	const filters = page.getByRole('dialog', { name: 'Standardfilter' })
	await expect(filters.getByText('Dauer h\u00f6chstens')).toBeVisible()
	await expect(filters.locator('details')).toHaveCount(0)
	await expect(filters.getByRole('checkbox', { name: 'Schwere St\u00f6rungen ausblenden' })).toBeVisible()
	await expect(filters.getByText('Umweg h\u00f6chstens')).toBeVisible()
	await expectSafeScreenshot(page, 'profil-standardfilter.png')
	await filters.getByRole('button', { name: 'Fertig' }).click()
	await page.getByRole('button', { name: /^Weitere Anbieter/ }).click()
	const providers = page.getByRole('dialog', { name: 'Weitere Anbieter' })
	for (const group of ['Im Suchvergleich', 'Eigenst\u00e4ndige Auslandssuche', 'Ticket-Shops beim Buchen', 'Sitzplatz-Reservierung']) {
		await expect(providers.getByRole('group', { name: group })).toBeVisible()
	}
	await expect(providers.getByRole('group', { name: 'Ticket-Shops beim Buchen' })).toContainText('PKP Intercity')
	await expect(providers.getByRole('group', { name: 'Sitzplatz-Reservierung' })).toContainText('\u00d6BB')
	await expect(providers).toContainText('Nur vollst\u00e4ndige Preise k\u00f6nnen die DB-Wahl ersetzen')
	await expectSafeScreenshot(page, 'profil-anbieter.png')
	await providers.getByRole('button', { name: 'Fertig' }).click()
	await page.getByRole('button', { name: /^Züge & Umstiege/ }).click()
	const products = page.getByRole('dialog', { name: 'Züge & Umstiege' })
	await expect(products.getByRole('group', { name: 'Zugarten' }).getByRole('button', { name: 'Alle' }))
		.toHaveAttribute('aria-pressed', 'true')
	await expect(products.getByRole('checkbox', { name: 'Anruf-Sammeltaxi' })).toBeChecked()
	await expectSafeScreenshot(page, 'profil-zugarten.png')
	await products.getByRole('button', { name: 'Fertig' }).click()
	if (testInfo.project.name === 'phone-large-text') {
		await page.getByRole('button', { name: /^Standardfilter/ }).click()
		const filterEnd = page.getByRole('dialog', { name: 'Standardfilter' })
		const lastFilter = filterEnd.getByRole('checkbox', { name: 'Schwere St\u00f6rungen ausblenden' })
		await lastFilter.evaluate(element => element.closest('label')?.scrollIntoView({ block: 'end' }))
		const bottomClearance = await lastFilter.evaluate(element => {
			const row = element.closest('label')
			const body = row?.closest('.sheet-body')
			if (!body || !row) return 0
			return body.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom
		})
		expect(bottomClearance).toBeGreaterThanOrEqual(32)
		await expectSafeScreenshot(page, 'profil-standardfilter-ende.png')
		await filterEnd.getByRole('button', { name: 'Fertig' }).click()
	}
	await page.getByRole('button', { name: /^Alle lokalen Daten l\u00f6schen/ }).click()
	await expect(page.getByRole('button', { name: 'Wirklich alles l\u00f6schen' })).toBeVisible()
	await page.locator('.profile-footer').scrollIntoViewIfNeeded()
	await expectSafeScreenshot(page, 'profil-footer.png')
})

test('the desktop profile offers rating and social recommendation entries', async ({ page }, testInfo) => {
	test.skip(testInfo.project.name !== 'tablet-light', 'the rows exist only behind the Electron bridge')
	// The Electron preload bridge is what makes SettingsView render the
	// desktop-only rating and recommendation entries; Profil itself sends no
	// transport requests, so a dead-end stub is enough.
	await page.addInitScript(() => {
		;(window as unknown as { bahnsparerDesktop: unknown }).bahnsparerDesktop = {
			request: async () => ({ status: 599, body: '' }),
		}
	})
	await page.reload()
	await page.setViewportSize({ width: 1440, height: 900 })
	await page.getByRole('tab', { name: 'Profil' }).click()
	await expect(page.getByRole('heading', { name: 'Profil' })).toBeVisible()
	await expect(page.getByRole('link', { name: /App\sStore/ })).toBeVisible()
	await expect(page.getByRole('link', { name: /Play\sStore/ })).toBeVisible()
	await page.getByRole('button', { name: 'Bahnsparer empfehlen' }).click()
	await expect(page.getByRole('link', { name: 'WhatsApp' })).toBeVisible()
	await expect(page.getByRole('link', { name: 'Facebook' })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Link kopieren' })).toBeVisible()
	await page.locator('.profile-support').evaluate(element => element.scrollIntoView({ block: 'start' }))
	await expectSafeScreenshot(page, 'profil-desktop-hilfe.png')
})

/** Open the current range calendar. */
const openDateCards = async (page: Page): Promise<void> => {
	await page.locator('.when-card').first().click()
	await expect(page.locator('dialog.range-calendar[open]')).toBeVisible()
}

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

const pickStation = async (page: Page, label: string, name: string): Promise<void> => {
	await page.getByRole('combobox', { name: label }).fill(name)
	await page.getByRole('option', { name: new RegExp(`^${name}`) }).click()
}

/** The options are a sheet with a draft: open, change, then hand it over. */
const openOptions = async (page: Page): Promise<void> => {
	await page.getByRole('button', { name: /Reisende & Tickets/ }).click()
	await expect(page.getByRole('dialog', { name: 'Reisende & Tickets' })).toBeVisible()
}

test('a return range selects start and end in one calendar', async ({ page }) => {
	await page.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' }).click()
	await openDateCards(page)
	const calendar = page.getByRole('dialog', { name: 'Hinfahrt ausw\u00e4hlen' })
	await expect(calendar.getByText('Starttag w\u00e4hlen')).toBeVisible()
	await calendar.locator('.range-calendar-day[data-day="2026-08-20"]').click()
	await expect(calendar.getByText(/Endtag w\u00e4hlen/)).toBeVisible()
	await expect(page.locator('.when-card input[type="date"]')).toHaveCount(0)
	// With the start day tapped, the "N Tage" line is gone and the month's last
	// week is the sheet's final row. It has to keep the sheet's own clearance
	// above a three-button navigation bar even when the WebView reports no
	// bottom inset (user report, ASUS, Android 16, 2026-09-07).
	const lastWeek = calendar.locator('.range-calendar-day').last()
	await lastWeek.evaluate(element => element.scrollIntoView({ block: 'end' }))
	// The opening animation translates the sheet below the viewport briefly.
	await expect.poll(() => lastWeek.evaluate(element => {
		const shell = element.closest('.range-calendar-shell')
		return shell ? window.innerHeight - shell.getBoundingClientRect().bottom : -1
	})).toBeGreaterThanOrEqual(0)
	const clearance = await lastWeek.evaluate(element => {
		const shell = element.closest('.range-calendar-shell')
		if (!shell) return { belowRow: 0, belowSheet: -1 }
		return {
			belowRow: shell.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom,
			belowSheet: window.innerHeight - shell.getBoundingClientRect().bottom,
		}
	})
	expect(clearance.belowRow).toBeGreaterThanOrEqual(32)
	expect(clearance.belowSheet).toBeGreaterThanOrEqual(0)
	await expectSafeScreenshot(page, 'suche-zeitraeume.png')
})

/*
 * The fixed-date form, which the Suche baseline never showed - a fresh search
 * opens flexible. A fixed day prices exactly one day per leg; there is no
 * neighbour-days switch any more (user decision, 2026-08-20), and the leg
 * cards say so. The `phone-large-text` project renders this at 320 px and
 * 200 % text, which is where the wrapping German captions would overflow.
 */
test('the fixed-date form states one day per leg', async ({ page }) => {
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await expect(page.getByRole('button', { name: 'Tag', exact: true })).toHaveCount(0)
	await page.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' }).click()

	await expect(page.getByRole('checkbox', { name: /Tage davor und danach/ })).toHaveCount(0)
	// One app-owned Reisetag control per leg, and no day count under either.
	await expect(page.locator('button.when-day-card')).toHaveCount(2)
	await expect(page.locator('input[type="date"]')).toHaveCount(0)
	await expect(page.getByText(/Tage? im Vergleich/)).toHaveCount(0)
	await expect(page.getByRole('button', { name: 'Preise f\u00fcr Hin- und R\u00fcckfahrt suchen' })).toBeVisible()
	await page.locator('.when').evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expectSafeScreenshot(page, 'suche-fester-termin.png')
})

test('a fixed date opens the same one-tap calendar on every platform', async ({ page }) => {
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await page.getByRole('button', { name: /Reisetag ausw\u00e4hlen/ }).click()
	const calendar = page.getByRole('dialog', { name: 'Hinfahrt ausw\u00e4hlen' })
	await expect(calendar.getByText('Reisetag w\u00e4hlen')).toBeVisible()
	await expect(calendar.locator('input[type="date"]')).toHaveCount(0)
	await expect(calendar.locator('.range-calendar-day[data-day="2026-08-20"]')).toBeEnabled()
	await expectSafeScreenshot(page, 'suche-fester-tag-kalender.png')
})

test('Today preserves a draft range and keeps its final control clear of device navigation', async ({ page }) => {
	await openDateCards(page)
	const calendar = page.getByRole('dialog', { name: 'Hinfahrt ausw\u00e4hlen' })
	await calendar.locator('[data-day="2026-08-20"]').click()
	await calendar.getByRole('button', { name: 'N\u00e4chster Monat' }).click()
	const today = calendar.getByRole('button', { name: 'Heute', exact: true })
	await today.click()
	await expect(calendar.getByRole('grid', { name: 'August 2026' })).toBeVisible()
	await expect(calendar.getByText(/Endtag w\u00e4hlen/)).toBeVisible()
	await today.evaluate(element => element.scrollIntoView({ block: 'end' }))
	await expect.poll(() => today.evaluate(element => {
		const shell = element.closest('.range-calendar-shell')!
		return shell.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom
	})).toBeGreaterThanOrEqual(32)
	await expectSafeScreenshot(page, 'suche-kalender-heute.png')
})

test('the reliability explanation is reachable at the percentage and keeps its footer visible', async ({ page }) => {
	test.setTimeout(60_000)
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, '2026-08-20')
	await pickStation(page, 'Startbahnhof', 'Berlin Hbf')
	await pickStation(page, 'Zielbahnhof', 'M\u00fcnchen Hbf')
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()
	const trigger = page.locator('.reliability-trigger').first()
	await expect(trigger).toBeVisible({ timeout: 45_000 })
	await expect(page.locator('.picker')).not.toHaveAttribute('aria-busy', 'true')
	await trigger.click()
	const dialog = page.getByRole('dialog', { name: 'Zuverl\u00e4ssigkeit', exact: true })
	const heading = dialog.getByRole('heading', { name: 'Zuverl\u00e4ssigkeit' })
	expect(await heading.evaluate(element => element.getBoundingClientRect().height <= parseFloat(getComputedStyle(element).lineHeight) + 1)).toBe(true)
	await expect(dialog.getByText(/Auch 1 bis 5 Minuten/)).toBeVisible()
	await dialog.getByText('Berechnung und Datenbasis').click()
	await dialog.getByText(/Abschnitte ohne Daten bleiben unbewertet/).scrollIntoViewIfNeeded()
	await expect(dialog.getByRole('button', { name: 'Verstanden' })).toBeInViewport()
	await expectSafeScreenshot(page, 'zug-zuverlaessigkeit-erklaerung.png')
})

/*
 * The second destination is a full third row with its own Entfernen (2026-08
 * design), and the caption names which station the calendar will show.
 */
test('the search form holds a second station as a full row', async ({ page }) => {
	await pickStation(page, 'Startbahnhof', 'M\u00fcnchen Hbf')
	await pickStation(page, 'Zielbahnhof', 'Berlin Hbf')
	await page.getByRole('button', { name: 'Weiteres Ziel hinzuf\u00fcgen' }).click()
	await expect(page.getByRole('button', { name: 'Weiteres Ziel hinzuf\u00fcgen' })).toHaveCount(0)
	await pickStation(page, 'Zweiter Zielbahnhof', 'M\u00fcnchen-Pasing')
	await expect(page.getByText(/Der Kalender zeigt Preise nach Berlin Hbf/)).toBeVisible()
	await expect(page.getByRole('button', { name: 'Zweites Ziel entfernen' })).toBeVisible()
	await page.evaluate(() => window.scrollTo(0, 0))
	await expectSafeScreenshot(page, 'suche-zweites-ziel.png')
})

/*
 * The station picker: the first row is preselected, and the type DB names
 * for a stop is the quiet second information (2026-08 design).
 */
test('the station picker preselects the first row and names the station type', async ({ page }) => {
	await page.getByRole('combobox', { name: 'Zielbahnhof' }).fill('Berlin Hbf')
	const options = page.getByRole('option')
	await expect(options.first()).toHaveAttribute('aria-selected', 'true')
	await expect(options.first()).toContainText('Fernverkehr')
	await expect(page.getByText(/Karten-Link oder Koordinaten/)).toBeVisible()
	await expectSafeScreenshot(page, 'suche-bahnhof.png')
})

/*
 * Text DB cannot match, and the button pressed anyway (Max, 2026-09-17): the
 * reason stands directly above the button and both fields are marked. A
 * matched query never reaches this state - the field settles on the top row
 * when it is left.
 */
test('the search form names the unresolved stations above its button', async ({ page }) => {
	// DB matches neither name. Answered here rather than by the live network:
	// since 1.23.0 the button looks typed stations up once more before saying so.
	await page.route('**/__db_relay?**', route => route.fulfill({
		status: 200, contentType: 'application/json', headers: { 'x-upstream-status': '200' }, body: '[]',
	}))
	await page.getByRole('combobox', { name: 'Startbahnhof' }).fill('Nirgendwo')
	await page.getByRole('combobox', { name: 'Zielbahnhof' }).fill('Anderswo')
	await page.getByRole('button', { name: /Preise .* suchen/ }).click()
	const form = page.locator('form.search')
	await expect(form.getByRole('alert')).toHaveText('Bitte Start- und Zielbahnhof aus der Liste auswählen.')
	await expect(page.getByRole('alert')).toHaveCount(1)
	await expect(page.getByRole('combobox', { name: 'Startbahnhof' })).toHaveAttribute('aria-invalid', 'true')
	await expect(page.getByRole('combobox', { name: 'Zielbahnhof' })).toHaveAttribute('aria-invalid', 'true')
	// Pin the document after native auto-scroll; show the error and primary action together.
	await form.getByRole('alert').evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expectSafeScreenshot(page, 'suche-fehlende-bahnhoefe.png')
})

/*
 * Every FareOptions control in one sheet, top to bottom. Two captures, because
 * the sheet is taller than a phone even at the base text size.
 */
test('the options sheets keep all controls and their final rows reachable', async ({ page }) => {
	await openOptions(page)
	const travellers = page.getByRole('dialog', { name: 'Reisende & Tickets' })
	await expect(travellers.getByLabel('Alter / Reisender f\u00fcr Person 1')).toBeVisible()
	await expect(travellers.getByLabel('BahnCard f\u00fcr Person 1')).toBeVisible()
	await expect(travellers.getByRole('checkbox', { name: /^Deutschlandticket vorhanden/ })).toBeVisible()
	await expectSafeScreenshot(page, 'suche-optionen.png')
	await travellers.getByRole('button', { name: 'Person hinzuf\u00fcgen' }).click()
	await expect(travellers.getByRole('button', { name: 'Person 2 entfernen' })).toBeVisible()
	await travellers.getByLabel('BahnCard f\u00fcr Person 1').selectOption('BC25_2')
	await travellers.getByLabel('D-Ticket vorhanden f\u00fcr Person 2').check()
	await expectSafeScreenshot(page, 'suche-optionen-personen.png')
	const bike = travellers.getByRole('checkbox', { name: 'Fahrradmitnahme' })
	await bike.evaluate(element => element.closest('label')?.scrollIntoView({ block: 'end' }))
	expect(await bike.evaluate(element => {
		const row = element.closest('label')!
		return row.closest('.sheet-body')!.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom
	})).toBeGreaterThanOrEqual(32)
	await expectSafeScreenshot(page, 'suche-reisende-ende.png')
	await travellers.getByRole('button', { name: 'Schlie\u00dfen' }).click()
	const question = page.getByRole('dialog', { name: '\u00c4nderungen \u00fcbernehmen?' })
	await expect(question.getByRole('button', { name: 'Verwerfen' })).toBeVisible()
	await expectSafeScreenshot(page, 'suche-optionen-frage.png')
	await question.getByRole('button', { name: '\u00dcbernehmen' }).click()
	await expect(travellers).toBeHidden()
	await page.getByRole('button', { name: /Verbindungen & Filter/ }).click()
	const dialog = page.getByRole('dialog', { name: 'Verbindungen & Filter' })
	await expect(dialog.getByLabel('Umstiege h\u00f6chstens')).toBeVisible()
	await expect(dialog.locator('details')).toHaveCount(0)
	await expectSafeScreenshot(page, 'suche-verbindungen.png')
	await expect(dialog.getByRole('checkbox', { name: 'Anruf-Sammeltaxi' })).toBeVisible()
	await dialog.getByRole('button', { name: /^\u00dcber Bahnhof/ }).click()
	const via = dialog.getByRole('combobox', { name: '\u00dcber Bahnhof' })
	await via.fill('Hann')
	await dialog.getByRole('option', { name: /^Hannover Hbf/ }).click()
	const viaTime = dialog.getByRole('combobox', { name: 'Mindestzeit in Hannover Hbf' })
	await viaTime.selectOption('90')
	await expect(viaTime).toHaveValue('90')
	await viaTime.evaluate(element => element.scrollIntoView({ block: 'end' }))
	await expectSafeScreenshot(page, 'suche-optionen-zwischenhalt.png')
	await dialog.getByRole('button', { name: 'Hannover Hbf entfernen' }).click()
	const last = dialog.getByRole('button', { name: 'Ohne Einschr\u00e4nkungen' })
	await last.evaluate(element => element.scrollIntoView({ block: 'end' }))
	expect(await last.evaluate(element => element.closest('.sheet-body')!.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(32)
	await expectSafeScreenshot(page, 'suche-optionen-ende.png')
})

/*
 * The Tag step reduced to the two figures that carry the decision, the
 * duration or "direkt" in every priced cell, and the quiet watch offer under
 * the grid that opens the price-watch sheet (2026-08 design).
 */
test('the Tag step shows two figures, cell durations and the watch sheet', async ({ page }, testInfo) => {
	test.setTimeout(60_000)
	await pickStation(page, 'Startbahnhof', 'Berlin Hbf')
	await pickStation(page, 'Zielbahnhof', 'M\u00fcnchen Hbf')
	await page.getByRole('button', { name: /Preise f\u00fcr \d+ Tage suchen/ }).click()
	await expect(page.locator('.day-view-switch')).toBeVisible({ timeout: 45_000 })
	// One line of figures under the grid (2026-09 design, 9b): the cheapest
	// day or days, and the span - no tiles, no "Typischer Preis".
	await expect(page.locator('.day-stat')).toHaveCount(2)
	await expect(page.getByText(/^G\u00fcnstigste(r Tag| Tage)$/)).toBeVisible()
	await expect(page.getByText('Typischer Preis')).toHaveCount(0)
	await expect(page.locator('.stat-label', { hasText: /^(Spanne|Alle Tage)$/ })).toHaveCount(1)
	const stacked = testInfo.project.name === 'phone-large-text'
	await expect(page.locator(stacked ? '.fare-list-description .caption' : '.fare-cell.is-tappable .fare-duration').first()).toBeVisible()
	await expect(page.getByText('Hinweise zum Kalender')).toHaveCount(0)
	await expect(page.getByText(/Tippe den Tag/)).toHaveCount(0)
	await expect(page.getByText(/Preise der [12]\. Klasse/)).toHaveCount(0)
	const grid = page.locator(stacked ? '.fare-day-list' : '.fare-grid')
	const watch = page.getByRole('button', { name: /Preis f\u00fcr diesen Zeitraum beobachten/ })
	await expect(watch).toBeVisible()
	expect(await grid.evaluate((element, watchNode) =>
		Boolean(element.compareDocumentPosition(watchNode as Node) & Node.DOCUMENT_POSITION_FOLLOWING),
	await watch.elementHandle())).toBe(true)
	if (testInfo.project.name === 'tablet-light') {
		await expect(page.locator('.flow-wide-trains')).toBeVisible()
		await expect(page.getByRole('button', { name: /Verbindungen am .* zeigen/ })).toHaveCount(0)
	} else {
		// The watch is a text link inside the calendar card, under the figures;
		// the forward action is a flat bar after the card (Entwurf T3, 2026-09-08).
		const connections = page.getByRole('button', { name: /Verbindungen am .* zeigen/ })
		await expect(connections).toBeVisible()
		expect(await watch.evaluate(watchNode => watchNode.closest('.day-card') !== null)).toBe(true)
		expect(await watch.evaluate((watchNode, connectionNode) =>
			Boolean(watchNode.compareDocumentPosition(connectionNode as Node) & Node.DOCUMENT_POSITION_FOLLOWING),
		await connections.elementHandle())).toBe(true)
	}
	await page.locator('.day-stats').evaluate(element => element.scrollIntoView({ block: 'start' }))
	await expectSafeScreenshot(page, 'tag-schritt.png')

	await page.getByRole('button', { name: /Preis f\u00fcr diesen Zeitraum beobachten/ }).click()
	const dialog = page.getByRole('dialog', { name: 'Preis beobachten' })
	await expect(dialog.getByLabel('Preislimit f\u00fcr Hinfahrt in Euro')).toBeVisible()
	await expect(dialog.getByText(/unter dem aktuellen Tiefstpreis/)).toBeVisible()
	await expect(dialog.getByRole('button', { name: 'Beobachten' })).toBeVisible()
	await expect(dialog.getByText(/Android und iOS/)).toBeVisible()
	await expectSafeScreenshot(page, 'preis-beobachten.png')
})

/*
 * The scan: the query collapsed to its summary, one progress line and bar,
 * and the calendar filling in cell by cell underneath (2026-08 design).
 */
test('day comparison view and weekday sheets stay compact', async ({ page }, testInfo) => {
	test.setTimeout(60_000)
	await pickStation(page, 'Startbahnhof', 'Berlin Hbf')
	await pickStation(page, 'Zielbahnhof', 'M\u00fcnchen Hbf')
	await page.getByRole('button', { name: /Preise f\u00fcr \d+ Tage suchen/ }).click()
	await expect(page.locator('.day-view-switch')).toBeVisible({ timeout: 45_000 })
	await page.locator('.day-view-switch').click()
	const sheet = page.getByRole('dialog', { name: 'Ansicht', exact: true })
	await expectSafeScreenshot(page, 'tag-ansicht.png')
	if (testInfo.project.name === 'phone-large-text') {
		const last = sheet.getByRole('button', { name: 'Sonntag', exact: true })
		await last.evaluate(element => element.scrollIntoView({ block: 'end' }))
		const clearance = await last.evaluate(element => {
			const body = element.closest('.sheet-body')!
			return body.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom
		})
		expect(clearance).toBeGreaterThanOrEqual(32)
		await expectSafeScreenshot(page, 'tag-ansicht-ende.png')
	}
	await sheet.getByRole('button', { name: 'Liste', exact: true }).click()
	await sheet.getByRole('button', { name: 'Sa & So' }).click()
	await sheet.getByRole('button', { name: '\u00dcbernehmen', exact: true }).click()
	await expect(page.locator('.fare-list-row')).toHaveCount(2)
	await page.locator('.day-view-switch').evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expectSafeScreenshot(page, 'tag-liste.png')
	await page.getByRole('button', { name: 'Weitere Tage laden', exact: true }).click()
	await expect(page.getByRole('dialog', { name: 'Mehr Tage vergleichen' })).toBeVisible()
	await expectSafeScreenshot(page, 'tag-zeitraum.png')
})

test('profile appearance uses consistent preference sheets', async ({ page }, testInfo) => {
	await page.getByRole('tab', { name: 'Profil' }).click()
	const group = page.locator('.settings-group.is-look')
	await group.evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expect(group.getByRole('button', { name: /^Farbschema/ })).toBeVisible()
	await expect(group.getByRole('button', { name: /^Tagesansicht/ })).toContainText('Kalender')
	await expectSafeScreenshot(page, 'profil-darstellung.png')
	await group.getByRole('button', { name: /^Farbschema/ }).click()
	await expect(page.getByRole('dialog', { name: 'Farbschema', exact: true })).toBeVisible()
	await expectSafeScreenshot(page, 'profil-farbschema.png')
	await page.getByRole('button', { name: 'Fertig', exact: true }).click()
	await group.getByRole('button', { name: /^Tagesansicht/ }).click()
	const sheet = page.getByRole('dialog', { name: 'Tagesansicht', exact: true })
	await expectSafeScreenshot(page, 'profil-tagesansicht.png')
	if (testInfo.project.name === 'phone-large-text') {
		const last = sheet.getByRole('button', { name: 'Liste', exact: true })
		await last.evaluate(element => element.scrollIntoView({ block: 'end' }))
		expect(await last.evaluate(element => element.closest('.sheet-body')!.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(32)
		await expectSafeScreenshot(page, 'profil-tagesansicht-ende.png')
	}
	await sheet.getByRole('button', { name: 'Liste', exact: true }).click()
	await sheet.getByRole('button', { name: 'Fertig', exact: true }).click()
	await expect(group.getByRole('button', { name: /^Tagesansicht/ })).toContainText('Liste')
})

test('a scan in progress fills the calendar cell by cell', async ({ page }) => {
	test.setTimeout(60_000)
	await pickStation(page, 'Startbahnhof', 'Berlin Hbf')
	await pickStation(page, 'Zielbahnhof', 'M\u00fcnchen Hbf')
	await page.getByRole('button', { name: /Preise f\u00fcr \d+ Tage suchen/ }).click()
	// The scan carries the Tag head from its first request on (T3, Pixel 2026-09-08).
	await expect(page.locator('.scan-view .search-summary-route')).toBeVisible()
	await expect(page.locator('.fare-grid td.is-resolved').first()).toBeVisible({ timeout: 15_000 })
	await expect(page.locator('.fare-grid td.is-empty').first()).toBeVisible()
	const progress = page.getByRole('progressbar')
	await expect(progress).toBeVisible()
	// Three even-numbered fixture days answer immediately; four odd days stay
	// pending for 20 seconds. Wait for that deterministic halfway state instead
	// of racing the first completed request into the screenshot.
	await expect(progress).toHaveAttribute('aria-valuenow', '3')
	await expect(page.getByText('Preise erscheinen, sobald DB antwortet.')).toHaveCount(0)
	await expect(page.locator('.fare-cell.is-tappable')).toHaveCount(0)
	await expect(page.getByRole('combobox', { name: 'Startbahnhof' })).toHaveCount(0)
	await page.evaluate(() => window.scrollTo(0, 0))
	await expectSafeScreenshot(page, 'suche-scan.png')
})

test('a fixed scan in progress keeps the populated search', async ({ page }) => {
	test.setTimeout(60_000)
	await pickStation(page, 'Startbahnhof', 'Berlin Hbf')
	await pickStation(page, 'Zielbahnhof', 'M\u00fcnchen Hbf')
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, '2026-08-20')
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()

	await expect(page.getByLabel('Startbahnhof')).toHaveValue('Berlin Hbf')
	await expect(page.getByLabel('Zielbahnhof')).toHaveValue('M\u00fcnchen Hbf')
	await expect(page.getByRole('button', { name: 'Suche l\u00e4uft ...' })).toBeDisabled()
	await expect(page.getByRole('progressbar', { name: 'Verbindungen werden geladen' })).toBeVisible()
	await expect(page.getByRole('region', { name: 'Gesuchte Verbindung' })).toHaveCount(0)
	await expect(page.locator('.fare-grid')).toHaveCount(0)
	await page.evaluate(() => window.scrollTo(0, 0))
	await expectSafeScreenshot(page, 'suche-fester-termin-laden.png')
})

/*
 * A fixed date has no day choice after the search. The three-item rail and the
 * explicit Datum aendern action must stay readable at 320 px and 200 % text.
 */
test('the fixed train step omits Tag and offers a real date edit', async ({ page }) => {
	test.setTimeout(60_000)
	for (const [label, name] of [
		['Startbahnhof', 'Berlin Hbf'], ['Zielbahnhof', 'München Hbf'],
	] as const) {
		await page.getByRole('combobox', { name: label }).fill(name)
		await page.getByRole('option', { name: new RegExp(`^${name}`) }).click()
	}
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, '2026-08-20')
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()

	// The search lands on the trains; the answered Tag question is absent.
	await expect(page.locator('li.connection').first()).toBeVisible({ timeout: 45_000 })
	await expect(page.getByRole('button', { name: 'Tag', exact: true })).toHaveCount(0)
	await expect(page.getByRole('button', { name: 'Datum \u00e4ndern' })).toBeVisible()
	await waitForVisualPicker(page)
	await page.locator('.trip-steps').evaluate(element => element.scrollIntoView({ block: 'start' }))
	await expectSafeScreenshot(page, 'zug-schritt-fester-termin.png')
})

for (const empty of [false, true]) {
	test(`same-day return shows ${empty ? 'an empty day' : 'only eligible trains'}`, async ({ page }) => {
		test.setTimeout(60_000)
		await pickStation(page, 'Startbahnhof', 'Berlin Hbf')
		await pickStation(page, 'Zielbahnhof', 'M\u00fcnchen Hbf')
		await page.getByRole('button', { name: 'Fester Tag' }).click()
		await page.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' }).click()
		await chooseFixedDate(page, '2026-08-20', 0)
		await chooseFixedDate(page, '2026-08-20', 1)
		await page.getByRole('button', { name: 'Preise f\u00fcr Hin- und R\u00fcckfahrt suchen' }).click()
		await expect(page.locator('.picker li.connection').first()).toBeVisible({ timeout: 45_000 })
		await waitForVisualPicker(page)
		if (empty) {
			await page.locator('.picker li.connection').filter({ hasText: '11:37' }).first()
				.getByRole('button', { name: 'W\u00e4hlen', exact: true }).click()
		}
		await page.getByRole('button', { name: 'Weiter zur R\u00fcckfahrt' }).click()
		await waitForVisualPicker(page)
		const rows = page.locator('.picker li.connection:not(.is-first-class-comparison)')
		await expect(page.getByText('vor der Ankunft', { exact: true })).toHaveCount(0)
		for (const time of ['05:36', '06:36', '07:36', '08:36']) {
			await expect(page.locator('.picker li.connection').filter({ hasText: time })).toHaveCount(0)
		}
		if (empty) {
			await expect(rows).toHaveCount(0)
			await expect(page.getByText(/Keine passende Verbindung nach der Ankunft/)).toBeVisible()
			await expect(page.getByRole('button', { name: 'Weiter zur \u00dcbersicht' })).toBeDisabled()
		} else {
			await expect(rows).toHaveCount(2)
			await expect(rows.filter({ hasText: '11:37' })).toBeVisible()
			await expect(rows.filter({ hasText: '12:37' })).toBeVisible()
			await expect(page.getByRole('button', { name: 'Weiter zur \u00dcbersicht' })).toBeEnabled()
		}
		if (empty) {
			const notice = page.getByText(/Keine passende Verbindung nach der Ankunft/)
			await notice.evaluate(element => element.scrollIntoView({ block: 'center' }))
			const bottom = await notice.evaluate(element => element.getBoundingClientRect().bottom)
			const actionsTop = await page.locator('.trip-nav').evaluate(element => element.getBoundingClientRect().top)
			expect(bottom).toBeLessThanOrEqual(actionsTop - 16)
		} else {
			await page.locator('.trip-steps').evaluate(element => element.scrollIntoView({ block: 'start' }))
		}
		await waitForStableLayout(page)
		await expectSafeScreenshot(page, empty ? 'rueckfahrt-kein-passender-zug.png' : 'rueckfahrt-nach-ankunft.png')
	})
}

test('an unpriced fixed day offers a clear recovery', async ({ page }) => {
	for (const [label, name] of [
		['Startbahnhof', 'Berlin Hbf'], ['Zielbahnhof', 'M\u00fcnchen Hbf'],
	] as const) {
		await page.getByRole('combobox', { name: label }).fill(name)
		await page.getByRole('option', { name: new RegExp(`^${name}`) }).click()
	}
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, '2026-08-20')
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()

	const heading = page.getByRole('heading', { name: 'Keine Preise f\u00fcr diesen Reisetag' })
	await expect(heading).toBeVisible()
	await expect(page.getByText('Es ist keine Preisauskunft m\u00f6glich')).toBeVisible()
	await expect(page.getByRole('button', { name: 'Weiter zur \u00dcbersicht' })).toHaveCount(0)
	await heading.evaluate(element => element.scrollIntoView({ block: 'start' }))
	await expectSafeScreenshot(page, 'zug-schritt-keine-preise.png')

	await page.getByRole('button', { name: 'Suche \u00e4ndern' }).click()
	await expect(page.getByRole('button', { name: /Reisetag ausw\u00e4hlen/ })).toBeVisible()
})

test('every primary tab stays inside the viewport', async ({ page }) => {
	const tabs = page.getByRole('tab')
	for (let index = 0; index < await tabs.count(); index++) {
		const tab = tabs.nth(index)
		const name = (await tab.textContent())?.trim() || `tab ${index + 1}`
		await tab.click()
		await expectNoHorizontalOverflow(page, name)
	}
})

const waitForVisualPicker = async (page: Page): Promise<void> => {
	const inlinePicker = page.locator('.picker')
	if (await inlinePicker.count() > 0) {
		await expect(inlinePicker).not.toHaveAttribute('aria-busy', 'true', { timeout: 45_000 })
	}
}

/**
 * Wait until the page height has stopped changing. A centred scroll depends on
 * the height at that instant, and rows still settling above the target shifted
 * the whole viewport by a pixel or two between runs (2026-09-18): identical
 * content, 4 % of the pixels different.
 */
const waitForStableLayout = async (page: Page): Promise<void> => {
	await page.waitForFunction(() => new Promise<boolean>(resolve => {
		let last = document.documentElement.scrollHeight
		let stable = 0
		const tick = (): void => {
			const height = document.documentElement.scrollHeight
			stable = height === last ? stable + 1 : 0
			last = height
			if (stable >= 10) resolve(true)
			else requestAnimationFrame(tick)
		}
		requestAnimationFrame(tick)
	}))
}

const openVisualConnections = async (page: Page): Promise<void> => {
	for (const [label, name] of [
		['Startbahnhof', 'Berlin Hbf'], ['Zielbahnhof', 'M\u00fcnchen Hbf'],
	] as const) {
		await page.getByRole('combobox', { name: label }).fill(name)
		await page.getByRole('option', { name: new RegExp(`^${name}`) }).click()
	}
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, '2026-08-20')
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()
	await expect(page.locator('.connections').getByRole('button', { name: /^(?:W\u00e4hlen|Gew\u00e4hlt)$/ }).first())
		.toBeVisible({ timeout: 45_000 })
	await expect(page.locator('.connections').getByRole('button', { name: 'Gew\u00e4hlt' })).toHaveCount(1)
	await waitForVisualPicker(page)
}

test('connection details explain additional arrival measurements', async ({ page }, testInfo) => {
	test.setTimeout(60_000)
	await openVisualConnections(page)
	// Let the comparison under the selected row reach its final height before
	// calculating the deterministic detail scroll position.
	await expect(page.locator('.connection.is-first-class-comparison'))
		.toContainText('Nicht bestätigt', { timeout: 45_000 })
	// The optional first-class comparison verifies its fare ladder in parallel
	// and can change height after the detail scroll. The chosen second-class row
	// is already complete and is the stable place to inspect arrival evidence.
	const row = page.locator('.connection').filter({
		has: page.getByRole('button', { name: 'Gewählt' }),
	}).first()
	// One Kennzahl line on the row; the arrival evidence lives in the details.
	const facts = row.getByRole('group', { name: 'Verbindungswerte' })
	await expect(facts).toContainText(/% zuverl\u00e4ssig/)
	await expect(facts).toContainText('Auslastung')
	await expect(row.getByRole('group', { name: /^Historische Ankunft in/ })).toBeVisible()
	await expect(row.locator('.connection-duration')).toHaveText(/\d h \d{2}/)
	await row.getByRole('button', { name: 'Details anzeigen' }).click()
	const evidence = row.getByRole('group', { name: /^Messwerte zur Ankunft in/ }).first()
	await expect(evidence).toBeVisible()
	// Advice, not statistics (Entwurf 2a, 2026-09-17): one instruction, one
	// sentence, and every figure one disclosure deeper.
	await expect(evidence.getByText('Meist angekommen', { exact: true })).toBeVisible()
	await expect(evidence.getByText('9 von 10 bis', { exact: true })).toBeVisible()
	await expect(evidence.locator('.arrival-clocks strong')).toHaveCount(2)
	await expect(evidence.getByText(/\d+ von 10 Fahrten kommen zu sp\u00e4t\./)).toBeVisible()
	await expect(evidence.locator('.arrival-guidance')).not.toContainText('%')
	await expect(row.getByText('Score')).toHaveCount(0)
	await expect(row.getByText('Typisch')).toHaveCount(0)
	await expect(evidence.getByText('Zuverl\u00e4ssigkeit im Detail')).toBeVisible()
	const disclosure = evidence.locator('.arrival-method > summary')
	const toggle = disclosure.locator('.arrival-method-toggle')
	await expect(toggle.locator('svg').first()).toBeVisible()
	await expect(toggle.locator('svg').last()).toBeHidden()
	const indicator = await toggle.evaluate(element => {
		const row = element.closest('summary')!
		return { endGap: row.getBoundingClientRect().right - element.getBoundingClientRect().right,
			height: row.getBoundingClientRect().height }
	})
	expect(indicator.endGap).toBeLessThanOrEqual(1)
	expect(indicator.height).toBeGreaterThanOrEqual(44)

	await expect(evidence.getByText(/^Das sind die letzten 30 Tage/)).toBeHidden()
	await expect(evidence.getByRole('group', { name: /^Historische Ankunft in/ })).toBeVisible()
	await expect(row.getByText(/Das lokale Modell verbindet/)).toHaveCount(0)
	await expect(row.getByText(/Verkehrstage:/)).toHaveCount(0)
	await expect(row.getByText(/Als p\u00fcnktlich z\u00e4hlt/)).toHaveCount(0)
	await expect(row.getByText('Datengrundlage')).toHaveCount(0)
	await expect(row).not.toContainText(/\d[\d.]* Halte/)
	await page.evaluate(() => document.fonts.ready)
	await evidence.evaluate(element => {
		const rect = element.getBoundingClientRect()
		const target = window.scrollY + rect.top - (window.innerHeight - rect.height) / 2
		window.scrollTo(0, Math.round(target))
	})
	await expectSafeScreenshot(page, 'zug-details.png')
	await evidence.getByText('Zuverl\u00e4ssigkeit im Detail').click()
	await expect(toggle.locator('svg').first()).toBeHidden()
	await expect(toggle.locator('svg').last()).toBeVisible()
	await expect(evidence.getByText(/^9 von 10 Fahrten waren bis \d{2}:\d{2} da, die H\u00e4lfte bis \d{2}:\d{2}\./)).toBeVisible()
	await expect(evidence.getByText(/^Das sind die letzten 30 Tage/)).toBeVisible()
	await expect(evidence.getByText(/% zuverl\u00e4ssig: \d+ von 100 vergleichbaren Fahrten verliefen wie geplant/)).toBeVisible()
	await expect(evidence.getByText(/Historische Werte, keine Vorhersage f\u00fcr deinen Reisetag\./)).toBeVisible()
	await expectSafeScreenshot(page, 'zug-details-messgrundlage.png')
	if (testInfo.project.name === 'tablet-light') {
		await page.setViewportSize({ width: 960, height: 720 })
		await evidence.evaluate(element => {
			const rect = element.getBoundingClientRect()
			const target = window.scrollY + rect.top - (window.innerHeight - rect.height) / 2
			window.scrollTo(0, Math.round(target))
		})
		await expectSafeScreenshot(page, 'zug-details-desktop.png')
	}
})

test('verified BahnCard campaign changes the live break-even recommendation', async ({ page }, testInfo) => {
	test.setTimeout(60_000)
	await openVisualConnections(page)
	const row = page.locator('.connection').filter({
		has: page.getByRole('button', { name: 'Gew\u00e4hlt' }),
	}).first()
	await row.getByRole('button', { name: 'Details anzeigen' }).click()
	// The search stays on the recorded August fixture. Only the campaign clock
	// moves, immediately before the on-demand ladder is rendered.
	await page.clock.setSystemTime(new Date('2026-09-10T08:00:00Z').getTime())
	await row.getByRole('button', { name: 'Alle Tarife' }).click()

	const hint = row.locator('.hint').filter({ hasText: 'BahnCard 25:' })
	await expect(hint).toContainText('29,99 \u20ac f\u00fcr 12 Monate')
	await expect(hint).toContainText('ab Fahrt 2')
	await expect(hint).toContainText('bestehende Karte nicht anrechenbar')
	await expect(hint.getByRole('link', { name: 'DB-Details' }))
		.toHaveAttribute('href', 'https://www.bahn.de/angebot/bahncard/bahncard25/bahncard25aktion')
	await hint.evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expectSafeScreenshot(page, 'zug-bahncard-aktion.png')
	if (testInfo.project.name === 'phone-large-text') {
		const terms = hint.getByRole('link', { name: 'DB-Details' })
		await terms.evaluate(element => element.scrollIntoView({ block: 'center' }))
		await expect(terms).toBeVisible()
		await expectSafeScreenshot(page, 'zug-bahncard-aktion-ende.png')
	}
})

test('the filter sheet lists every filter and the active ones become chips', async ({ page }, testInfo) => {
	test.setTimeout(60_000)
	await openVisualConnections(page)
	await expect(page.locator('.connection.is-first-class-comparison'))
		.toContainText('Nicht bestätigt', { timeout: 45_000 })

	// No filter ships active (night trains show by default since 1.18.0).
	// Frequent decisions lead; specialist criteria are one disclosure deeper.
	const filter = page.getByRole('button', { name: /^Filter/ })
	await expect(filter).toHaveAttribute('aria-label', 'Filter')
	await filter.click()
	const sheet = page.getByRole('dialog', { name: 'Filter' })
	await expect(sheet).toBeVisible()
	for (const label of [
		'Abfahrt', 'Ankunft', 'Dauer höchstens', 'Wartezeit höchstens', 'Qualität',
	]) {
		await expect(sheet.getByText(label, { exact: true }).first()).toBeVisible()
	}
	await expect(sheet.getByLabel('Abfahrt frühestens')).toBeVisible()
	await expect(sheet.getByLabel('Abfahrt spätestens')).toBeVisible()
	await expect(sheet.getByLabel('Ankunft frühestens')).toBeVisible()
	await expect(sheet.getByLabel('Ankunft spätestens')).toBeVisible()
	await expect(sheet.getByText('Zuverlässigkeit mind.', { exact: true })).toBeVisible()
	await expect(sheet.getByRole('button', { name: /Verbindungen? zeigen/ })).toBeVisible()
	await expect(sheet.getByText('Standards legst du im Profil fest.')).toBeVisible()
	await expectSafeScreenshot(page, 'zug-filter-blatt.png')

	for (const label of [
		'Umweg höchstens', 'Zuverlässigkeit mind.',
		'Pünktlichkeit je Zug mind.', 'Auslastung höchstens', 'Fahrt über Mitternacht',
		'Ohne Bus und SEV', 'Schwere Störungen ausblenden',
	]) {
		await expect(sheet.getByText(label, { exact: true }).first()).toBeVisible()
	}
	if (testInfo.project.name === 'phone-large-text') {
		const finalRow = sheet.locator('.filter-flat-section .option-switch').last()
		await finalRow.evaluate(element => element.scrollIntoView({ block: 'end' }))
		const clearance = await finalRow.evaluate(element => {
			const body = element.closest('.sheet-body')
			return body ? body.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom : -1
		})
		expect(clearance).toBeGreaterThanOrEqual(32)
		await expectSafeScreenshot(page, 'zug-filter-blatt-ende.png')
	}

	// A draft: the count follows the fields, the list follows the primary.
	const earliest = sheet.getByLabel('Abfahrt frühestens')
	await earliest.fill('08:00')
	await earliest.blur()
	const arrivalFrom = sheet.getByLabel('Ankunft frühestens')
	const arrivalTo = sheet.getByLabel('Ankunft spätestens')
	await arrivalFrom.fill('14:00')
	await arrivalFrom.blur()
	await arrivalTo.fill('20:00')
	await arrivalTo.blur()
	await sheet.getByRole('button', { name: /Verbindungen? zeigen/ }).click()
	await expect(sheet).toBeHidden()
	await expect(page.getByRole('button', { name: 'Abfahrt ab 08:00 entfernen' })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Ankunft 14:00–20:00 entfernen' })).toBeVisible()
	await expect(page.getByText(/von \d+ Verbindungen/)).toBeVisible()
	await waitForVisualPicker(page)
	await page.locator('.flow-day-head').evaluate(element => element.scrollIntoView({ block: 'start' }))
	await expectSafeScreenshot(page, 'zug-filter-aktiv.png')
})

test('mixed first-class legs keep their class and schedule legible', async ({ page }) => {
	test.setTimeout(60_000)
	for (const [label, name] of [
		['Startbahnhof', 'Berlin Hbf'], ['Zielbahnhof', 'München Hbf'],
	] as const) {
		await page.getByRole('combobox', { name: label }).fill(name)
		await page.getByRole('option', { name: new RegExp(`^${name}`) }).click()
	}
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, '2026-08-20')
	await openOptions(page)
	await page.getByRole('button', { name: '1. Klasse', exact: true }).click()
	await page.getByRole('button', { name: '\u00dcbernehmen' }).click()
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()

	const row = page.locator('li.connection').first()
	await expect(row).toBeVisible({ timeout: 45_000 })
	await waitForVisualPicker(page)
	await expect(row).not.toHaveClass(/is-upgrade-only/, { timeout: 45_000 })
	await row.getByRole('button', { name: 'Details anzeigen' }).click()
	const firstClassTag = row.getByText('Preis 1. Klasse', { exact: true })
	await expect(firstClassTag).toBeVisible()
	await expect(row.getByText('Zug nur 2. Klasse', { exact: true })).toBeVisible()
	await firstClassTag.evaluate(element => {
		const top = element.getBoundingClientRect().top + window.scrollY
		window.scrollTo(0, Math.max(0, top - 24))
	})
	await expectSafeScreenshot(page, 'zug-details-gemischte-klassen.png')
})

const openVisualOneWaySummary = async (page: Page, preferredFare?: string): Promise<void> => {
	await openVisualConnections(page)

	// A fixed Termin lands straight on the trains - no day grid in between.
	const choices = page.locator('.connections').getByRole('button', { name: 'W\u00e4hlen' })
	const selected = page.locator('.connections').getByRole('button', { name: 'Gew\u00e4hlt' }).first()
	const preferred = preferredFare
		? page.locator('.connection', { hasText: preferredFare }).filter({
			has: page.getByRole('button', { name: /^(?:Wählen|Gewählt)$/ }),
		})
		: null
	if (preferred) {
		await expect(preferred.first()).toBeVisible({ timeout: 45_000 })
		const choosePreferred = preferred.first().getByRole('button', { name: 'W\u00e4hlen' })
		if (await choosePreferred.count() > 0) {
			await choosePreferred.click()
		} else {
			await expect(preferred.first().getByRole('button', { name: 'Gew\u00e4hlt' })).toBeVisible()
		}
	} else if (await choices.count() > 0) {
		await choices.first().click()
	} else {
		await selected.click()
		await page.locator('.connections').getByRole('button', { name: 'W\u00e4hlen' }).first().click()
	}
	await page.getByRole('button', { name: 'Weiter zur \u00dcbersicht' }).click()
	await expect(page.locator('.trip-journeys')).toHaveAttribute('aria-label', 'Deine Fahrt')
}

test('tracked fare prompt keeps the compensation input with the chosen trip', async ({ page }) => {
	test.setTimeout(60_000)
	await openVisualOneWaySummary(page)
	// Plain check rows without a head line (2026-09 audit, 2b): settled means no
	// row still reads "wird geprueft".
	await expect(page.locator('.trip-checks .check-line').first()).toBeVisible({ timeout: 45_000 })
	await expect(page.locator('.trip-checks .check-result', { hasText: /wird gepr\u00fcft/ })).toHaveCount(0, { timeout: 45_000 })

	await page.getByRole('checkbox', { name: 'Fahrt verfolgen' }).check()
	const prompt = page.locator('.trip-fare-ask')
	await expect(prompt.getByLabel(/Fahrpreis f\u00fcr diese Fahrt/)).toBeVisible()
	await expect(prompt.getByText(/F\u00fcr Fahrgastrechte/)).toBeVisible()
	await prompt.evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expectSafeScreenshot(page, 'uebersicht-fahrpreis.png')
})

test('missed-connection preview shows the next usable arrival', async ({ page }) => {
	test.setTimeout(60_000)
	await openVisualOneWaySummary(page, '28,99')
	// Plain check rows without a head line (2026-09 audit, 2b): settled means no
	// row still reads "wird geprueft".
	await expect(page.locator('.trip-checks .check-line').first()).toBeVisible({ timeout: 45_000 })
	await expect(page.locator('.trip-checks .check-result', { hasText: /wird gepr\u00fcft/ })).toHaveCount(0, { timeout: 45_000 })

	// The missed-connection check stands in the Sparchecks card, no expanding needed.
	await expect(page.getByRole('button', { name: 'N\u00e4chste Verbindung pr\u00fcfen' })).toHaveCount(0)
	const preview = page.locator('.missed-next')
	await expect(preview.getByText(/ICE 90/)).toBeVisible()
	await expect(preview.getByText(/Ankunft 10:52 Uhr/)).toBeVisible()
	await preview.evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expectSafeScreenshot(page, 'uebersicht-anschluss.png')
})

/*
 * The Fulda change, opened (2026-09-06): the ICE into Fulda and the ICE into
 * Muenchen each carry their measured arrival; the journey score stands on the
 * last one only, because it is the whole journey's figure.
 */
test('connection details measure every long-distance train of a change', async ({ page }) => {
	test.setTimeout(60_000)
	await openVisualConnections(page)
	const row = page.locator('.connection', { hasText: '28,99' }).filter({
		has: page.getByRole('button', { name: /^(?:Wählen|Gewählt)$/ }),
	}).first()
	await expect(row).toBeVisible({ timeout: 45_000 })
	await row.getByRole('button', { name: 'Details anzeigen' }).click()
	// Entwurf 2a: the change is advice - a tier word, how many of ten miss
	// it, what missing it costs - and only the destination carries a block.
	const transfer = row.locator('.itinerary-transfer')
	await expect(transfer.getByText(/^Anschluss (sicher|meist sicher|knapp|unsicher)$/)).toBeVisible()
	await expect(transfer.getByText(/7 min Umstieg · (\d+ von 10 Fahrten verpass(en|t) ihn|fast keine Fahrt verpasst ihn)/)).toBeVisible()
	// The fixture's day list offers no later train from Fulda, so the box
	// makes no "Verpasst:" promise here; the unit test covers that line.
	await expect(row.getByText(/Anschlusschance/)).toHaveCount(0)
	await expect(row.getByRole('group', { name: 'Messwerte zur Ankunft in Fulda' })).toHaveCount(0)
	const muenchen = row.getByRole('group', { name: 'Messwerte zur Ankunft in München Hbf' })
	await expect(muenchen).toBeVisible()
	await expect(muenchen.getByText('9 von 10 bis', { exact: true })).toBeVisible()
	await expect(row.getByText('Score')).toHaveCount(0)
	await muenchen.getByText('Zuverl\u00e4ssigkeit im Detail').click()
	await expect(muenchen.getByText(/verliefen wie geplant \u2013 Anschluss erreicht, p\u00fcnktlich am Ziel, kein Ausfall\./)).toBeVisible()
	await expect(row.getByText(/Fehlende Daten/)).toHaveCount(0)
	await page.evaluate(() => document.fonts.ready)
	await transfer.evaluate(element => {
		const rect = element.getBoundingClientRect()
		window.scrollTo(0, Math.round(window.scrollY + rect.top - 120))
	})
	await expectSafeScreenshot(page, 'zug-details-umstieg.png')
})

/*
 * RE 57 to Fulda, ICE 88 on to Muenchen, one holder (2026-09-06): the checks
 * answer for the ICE. The D-Ticket row names the covered regional part and
 * DB's remainder, the seat row names the train it is for.
 */
test('regional feeder before the ICE names the part in every check', async ({ page }) => {
	test.setTimeout(90_000)
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, '2026-08-20')
	await openOptions(page)
	await page.getByLabel('D-Ticket vorhanden für Person 1').check()
	await page.getByRole('button', { name: 'Übernehmen' }).click()
	for (const [label, name] of [
		['Startbahnhof', 'Berlin Hbf'], ['Zielbahnhof', 'München Hbf'],
	] as const) {
		await page.getByRole('combobox', { name: label }).fill(name)
		await page.getByRole('option', { name: new RegExp(`^${name}`) }).click()
	}
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()
	const row = page.locator('.connection', { hasText: 'RE 57' }).filter({
		has: page.getByRole('button', { name: /^(?:Wählen|Gewählt)$/ }),
	}).first()
	await expect(row).toBeVisible({ timeout: 45_000 })
	await expect(row).toContainText('ICE 88')
	const choose = row.getByRole('button', { name: 'Wählen' })
	if (await choose.count() > 0) await choose.click()
	await page.getByRole('button', { name: 'Weiter zur Übersicht' }).click()
	await expect(page.locator('.trip-journeys')).toHaveAttribute('aria-label', 'Deine Fahrt')

	const checks = page.locator('.trip-checks')
	await expect(checks.locator('.check-line').first()).toBeVisible({ timeout: 45_000 })
	await expect(checks.locator('.check-result', { hasText: /wird geprüft/ })).toHaveCount(0, { timeout: 45_000 })
	const dticket = checks.locator('.check-line').filter({
		has: page.locator('.check-label', { hasText: 'Deutschlandticket' }),
	})
	await expect(dticket.locator('.check-saving')).toHaveText('−11,60 €')
	await expect(dticket.locator('.check-note'))
		.toHaveText('Nahverkehr mit D-Ticket · Restpreis 17,39 € statt 28,99 €')
	const seat = checks.locator('.check-line').filter({
		has: page.locator('.check-label', { hasText: 'Sitzplatz' }),
	})
	await expect(seat.locator('.check-saving')).toContainText(/−2,43\s€/, { timeout: 30_000 })
	await expect(seat.locator('.check-note').first()).toContainText(/^ICE 88 · ČD · ca\.\s3,07/)
	const reservationAction = seat.getByRole('button', { name: 'Bei ČD reservieren' })
	await expect(reservationAction).toHaveClass(/\bis-quiet\b/)
	await reservationAction.click()
	const openingReservation = seat.getByRole('button', { name: 'ČD wird geöffnet ...' })
	await expect(openingReservation).toBeDisabled()
	await expect(openingReservation).toHaveAttribute('aria-busy', 'true')
	await expect(openingReservation.locator('.sparcheck-provider-spinner')).toBeVisible()
	await expect(seat.getByRole('status')).toContainText('ČD bereitet die Reservierung vor')
	await checks.evaluate(element => element.scrollIntoView({ block: 'start' }))
	await expectSafeScreenshot(page, 'uebersicht-teilstrecke.png')
})

// Entwurf 1a (2026-09-29): without a D-Ticket the row asks first, and prices
// the monthly ticket only on the tap. The title avoids "D-Ticket": the fixture
// reads that word as "make every connection regional", and the ICE must stay.
test('regional feeder without a ticket prices the monthly purchase automatically', async ({ page }) => {
	test.setTimeout(90_000)
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, '2026-08-20')
	for (const [label, name] of [
		['Startbahnhof', 'Berlin Hbf'], ['Zielbahnhof', 'München Hbf'],
	] as const) {
		await page.getByRole('combobox', { name: label }).fill(name)
		await page.getByRole('option', { name: new RegExp(`^${name}`) }).click()
	}
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()
	const row = page.locator('.connection', { hasText: 'RE 57' }).filter({
		has: page.getByRole('button', { name: /^(?:Wählen|Gewählt)$/ }),
	}).first()
	await expect(row).toBeVisible({ timeout: 45_000 })
	const choose = row.getByRole('button', { name: 'Wählen' })
	if (await choose.count() > 0) await choose.click()
	await page.getByRole('button', { name: 'Weiter zur Übersicht' }).click()

	const checks = page.locator('.trip-checks')
	const dticket = checks.locator('.check-line').filter({
		has: page.locator('.check-label', { hasText: 'Deutschlandticket' }),
	})
	await expect(dticket.getByRole('button', { name: 'Rechnen' })).toHaveCount(0)
	await expect(dticket.locator('.check-note')).toHaveText(/^günstiger ab \d+ Fahrten im Monat$/, { timeout: 30_000 })
	await expect(dticket.locator('.check-saving.is-plain')).toHaveText(/^\+\d+,\d{2} €$/)
	await expect(dticket.getByRole('link', { name: 'Bei der DB ansehen' })).toBeVisible()
	await expect(checks.locator('.check-result', { hasText: /wird geprüft/ })).toHaveCount(0, { timeout: 45_000 })
	await dticket.evaluate(element => element.scrollIntoView({ block: 'start' }))
	// The opened row pushes another button under the pointer left by the tap.
	await page.mouse.move(0, 0)
	await expectSavingsHierarchy(page)
	await expectSafeScreenshot(page, 'uebersicht-dticket-kauf.png')
})

test('reworked trip overview follows the decision order', async ({ page }) => {
	test.setTimeout(60_000)
	const chooseConnection = async (preferredTrain?: string) => {
		if (preferredTrain) {
			const preferred = page.locator('.connection', { hasText: preferredTrain }).filter({
				has: page.getByRole('button', { name: /^(?:Wählen|Gewählt)$/ }),
			}).first()
			await expect(preferred).toBeVisible({ timeout: 45_000 })
			const choose = preferred.getByRole('button', { name: 'Wählen' })
			if (await choose.count() > 0) await choose.click()
			else await expect(preferred.getByRole('button', { name: 'Gewählt' })).toBeVisible()
			await waitForVisualPicker(page)
			return
		}
		const choices = page.locator('.connections').getByRole('button', { name: 'Wählen' })
		const selected = page.locator('.connections').getByRole('button', { name: 'Gewählt' }).first()
		await expect(page.locator('.connections').getByRole('button', { name: /^(?:Wählen|Gewählt)$/ }).first())
			.toBeVisible({ timeout: 45_000 })
		if (await choices.count() > 0) {
			await choices.first().click()
		} else {
			await selected.click()
			await page.locator('.connections').getByRole('button', { name: 'Wählen' }).first().click()
		}
		await expect(page.getByRole('button', { name: 'Gewählt' }).first()).toBeVisible()
		await waitForVisualPicker(page)
	}
	for (const [label, name] of [['Startbahnhof', 'Berlin Hbf'], ['Zielbahnhof', 'München Hbf']] as const) {
		await page.getByRole('combobox', { name: label }).fill(name)
		await page.getByRole('option', { name: new RegExp(`^${name}`) }).click()
	}
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await page.getByRole('button', { name: 'R\u00fcckfahrt hinzuf\u00fcgen' }).click()
	await chooseFixedDate(page, '2026-08-20', 0)
	await chooseFixedDate(page, '2026-08-24', 1)
	await page.getByRole('button', { name: 'Preise für Hin- und Rückfahrt suchen' }).click()
	// Both fixed days are already answered, so each leg lands straight on its trains.
	await chooseConnection('ICE 1501')
	await expect(page.getByRole('button', { name: /Sortiert nach Empfohlen/ })).toBeVisible()
	// Four frequent choices lead; six specialist orders stay one disclosure deeper.
	await page.getByRole('button', { name: /Sortiert nach Empfohlen/ }).click()
	const sortSheet = page.getByRole('dialog', { name: 'Sortieren' })
	await expect(sortSheet).toBeVisible()
	await expect(sortSheet.getByText('Weitere Sortierungen', { exact: true })).toBeVisible()
	await expect(sortSheet.locator('[role="radio"]:visible')).toHaveCount(4)
	await expectSafeScreenshot(page, 'zug-sortieren-blatt.png')
	await page.getByRole('button', { name: 'Schlie\u00dfen' }).click()
	await expect(page.getByRole('dialog', { name: 'Sortieren' })).toHaveCount(0)
	await page.evaluate(() => window.scrollTo(0, 0))
	// The sticky forward action must clear the fixed tab bar before any scroll:
	// at 320 px and 200 % text the list card starts near the fold, and a button
	// pinned to that card's top edge used to disappear behind the navigation.
	const forwardBox = await page.getByRole('button', { name: 'Weiter zur Rückfahrt' }).boundingBox()
	const navbarTop = await page.locator('.navbar').evaluate(element => element.getBoundingClientRect().top)
	expect(forwardBox).not.toBeNull()
	expect(forwardBox!.y + forwardBox!.height).toBeLessThanOrEqual(navbarTop + 0.5)
	await expectSafeScreenshot(page, 'zug-schritt.png')
	await page.getByRole('button', { name: 'Weiter zur Rückfahrt' }).click()
	await chooseConnection()
	const next = page.getByRole('button', { name: 'Weiter zur Übersicht' })
	await expect(next).toBeVisible()
	await next.click()

	await expect(page.getByRole('heading', { name: 'Deine Fahrten' })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Details anzeigen' })).toHaveCount(2)
	// One Sparchecks card with a row per direction (2026-09 audit, 2b); settled
	// means no row still reads "wird geprueft".
	await expect(page.getByRole('heading', { name: /^Sparchecks/ })).toHaveCount(1)
	await expect(page.locator('.trip-checks .check-line').first()).toBeVisible({ timeout: 45_000 })
	await expect(page.locator('.trip-checks .check-result', { hasText: /wird gepr\u00fcft/ })).toHaveCount(0, { timeout: 45_000 })
	const firstSavingsCheck = page.locator('.trip-checks').first()
	// Both directions sit in the one card now; the Hinfahrt row comes first.
	const reservationSaving = firstSavingsCheck.locator('.seat-reservation-saving').first()
	// The check row carries the verdict; the open panel holds one comparison
	// line and one footnote (store feedback, 2026-08-31).
	// The verdict states the euro saving; the seller stands in the open panel
	// (2026-09 audit, P3/P5; Pixel review, 2026-09-08).
	await expect(firstSavingsCheck.locator('.check-saving'))
		.toContainText(/−2,43\s€/, { timeout: 30_000 })
	// The comparison is the row's note in euro; the panel holds the crowns
	// and the rate.
	await expect(firstSavingsCheck.locator('.check-note', { hasText: /ca\.\s3,07/ }).first())
		.toContainText(/ČD.*ca\.\s3,07.*statt\s5,50/)
	await expect(firstSavingsCheck.locator('.check-line.is-hit .check-note').first()).not.toContainText(/CZK/)
	await expect(reservationSaving).toContainText('\u010cD weist den Platz zu')
	await expect(reservationSaving).not.toContainText('EZB')
	const reservationAction = reservationSaving.getByRole('button', { name: 'Bei \u010cD reservieren' })
	await expect(reservationAction).toHaveClass(/\bis-quiet\b/)
	await expect(reservationAction.locator('svg')).toHaveCount(1)
	// Hosted Chromium renders the dense summary's text edges inconsistently.
	// Its semantic assertions above and geometry check remain release gates;
	// antialiasing pixels do not.
	await expectNoHorizontalOverflow(page, 'uebersicht-fahrt')

	// Two switch rows under the booking foot (2026-09 audit, 2b): the price
	// watch lays one alarm per direction with the first tap, and "Aendern"
	// unfolds one limit field per direction.
	const actions = page.getByRole('group', { name: 'Nach dem Buchen' })
	const watch = actions.getByRole('checkbox', { name: 'Preise beobachten' })
	await watch.scrollIntoViewIfNeeded()
	await expect(watch).toBeVisible()
	await expect(actions.getByRole('checkbox', { name: 'Fahrten verfolgen' })).toBeVisible()
	await expect(actions.getByText(/Je Richtung ein Alarm · Limit \d+,\d\d/)).toBeVisible()
	await actions.getByRole('button', { name: 'Ändern' }).click()
	await expect(watch).toHaveCount(0)
	await expect(actions.getByLabel(/Preislimit für Hinfahrt/)).toBeVisible()
	await expect(actions.getByLabel(/Preislimit für Rückfahrt/)).toBeVisible()
	await expect(actions.getByRole('button', { name: 'Mit diesen Limits beobachten' })).toBeVisible()
	await page.locator('.trip-next-actions').evaluate(element => element.scrollIntoView({ block: 'start' }))
	await expectSafeScreenshot(page, 'uebersicht-buchung.png')
	const journeys = actions.getByRole('checkbox', { name: 'Fahrten verfolgen' })
	await journeys.check()
	await expect(journeys).toBeChecked()

	await expect(reservationSaving).toBeVisible()
	await expect(firstSavingsCheck.locator('.check-result', { hasText: /wird geprüft/ })).toHaveCount(0, { timeout: 30_000 })
	await reservationSaving.scrollIntoViewIfNeeded()
	await expectSafeScreenshot(page, 'uebersicht-sitzplatzreservierung.png')

	await page.locator('.trip-next-actions').evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expect(journeys).toBeVisible()
	await expectSafeScreenshot(page, 'uebersicht-fahrten.png')

	// The quick choices are checkbox chips (2026-08 design). Checking
	// "Nur direkt" after a search must flag the results as stale, and releasing
	// it must clear the flag again - the 1.2.0 regression was a pressed state
	// that painted nothing and read as a control that stopped working.
	await page.locator('.trip-steps').getByRole('button', { name: 'Suche' }).click()
	const direct = page.getByRole('checkbox', { name: 'Nur direkt' })
	await direct.scrollIntoViewIfNeeded()
	await direct.check()
	await expect(direct).toBeChecked()
	await expect(page.getByText(/Die Optionen haben sich ge\u00e4ndert/)).toBeVisible()
	await expect(page.getByRole('button', { name: 'Preise neu laden' })).toBeVisible()
	await direct.uncheck()
	await expect(direct).not.toBeChecked()
	await expect(page.getByText(/Die Optionen haben sich ge\u00e4ndert/)).toBeHidden()
})

test('one chosen journey starts its price watch without another section', async ({ page }, testInfo) => {
	test.setTimeout(60_000)
	await pickStation(page, 'Startbahnhof', 'Berlin Hbf')
	await pickStation(page, 'Zielbahnhof', 'M\u00fcnchen Hbf')
	await page.getByRole('button', { name: /Preise f\u00fcr \d+ Tage suchen/ }).click()
	const day = page.locator('.fare-cell.is-tappable, .fare-list-row:not([disabled])').first()
	await expect(day).toBeVisible({ timeout: 45_000 })
	await day.click()
	if (testInfo.project.name !== 'tablet-light') {
		await page.getByRole('button', { name: /Verbindungen am .* zeigen/ }).click()
	}
	await expect(page.getByRole('region', { name: 'Suchergebnis' })).toBeVisible({ timeout: 45_000 })
	await waitForVisualPicker(page)
	const choose = page.locator('.connections').getByRole('button', { name: 'W\u00e4hlen' }).first()
	if (await choose.count() > 0) await choose.click()
	await page.getByRole('button', { name: 'Weiter zur \u00dcbersicht' }).click()

	// One switch row per follow-up (2026-09 audit, 2b): the first tap lays the
	// alarm and the switch stays on.
	const actions = page.getByRole('group', { name: 'Nach dem Buchen' })
	const watch = actions.getByRole('checkbox', { name: 'Preis beobachten' })
	await expect(watch).toBeVisible()
	await watch.check()
	await expect(watch).toBeChecked()
	// Laid in this session, so the same switch can take it back (Entwurf E2).
	await expect(watch).toBeEnabled()
	await expect(actions.getByRole('region', { name: 'Preis beobachten' })).toHaveCount(0)
	await expect(page.locator('.trip-checks .check-result', { hasText: /wird gepr\u00fcft/ }))
		.toHaveCount(0, { timeout: 45_000 })
	await waitForStableLayout(page)
	await actions.evaluate(element => element.scrollIntoView({ block: 'start' }))
	// The browser can still retain a fractional scroll offset at 200% text,
	// which changes only glyph antialiasing between otherwise identical runs.
	await page.evaluate(() => window.scrollTo(0, Math.round(window.scrollY)))
	await expectSafeScreenshot(page, 'uebersicht-preis-beobachtet.png')
})

/**
 * The one row in the app that qualifies a price rather than just stating it.
 *
 * A first-class search on a regional route is quoted an UPGRADE - valid only
 * alongside a second-class ticket - and DB marks that nowhere in the day
 * response. The row therefore replaces the supplement with the complete total
 * and keeps its arithmetic visible. `phone-large-text` renders it at 320 px
 * with the native text size at 32 px, which is where it would break if it were
 * going to.
 */
test('first-class upgrade row shows the complete total', async ({ page }) => {
	test.setTimeout(60_000)
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, UPGRADE_DAY)
	await openOptions(page)
	await page.getByRole('button', { name: '1. Klasse', exact: true }).click()
	await page.getByRole('button', { name: '\u00dcbernehmen' }).click()
	for (const [label, name] of [
		['Startbahnhof', 'Bochum Hbf'], ['Zielbahnhof', 'M\u00fcnster(Westf)Hbf'],
	] as const) {
		await page.getByRole('combobox', { name: label }).fill(name)
		await page.getByRole('option', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) }).click()
	}
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()

	const flagged = page.locator('li.connection').filter({ hasText: '1. Klasse gesamt' })
	await expect(flagged).toHaveCount(1)
	await expect(flagged.getByText('1. Klasse gesamt')).toBeVisible()
	await expect(flagged.getByText('30,89 \u20ac')).toBeVisible()
	await expect(flagged).toContainText('17,99 \u20ac Ticket der 2. Klasse + 12,90 \u20ac Aufpreis')
	await waitForVisualPicker(page)
	// Transfer evidence resolves per train after the picker settles; capture
	// only once the first row carries it, or the frame wobbles between runs.
	await expect(page.locator('.connection').first().getByText(/% zuverl\u00e4ssig/)).toBeVisible()

	// The note, not the row: at 320 px with the native text size at 32 px the row
	// is taller than the viewport, so framing the row leaves its longest label
	// below the fixed footer - and the visual gate exists to keep that label
	// inside the visible viewport, not merely inside the DOM.
	const note = flagged.locator('.connection-note')
	// Centered rather than scrollIntoViewIfNeeded, for a deterministic frame -
	// see the D-Ticket capture above.
	await note.evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expect(note).toBeInViewport()
	await expectSafeScreenshot(page, 'zug-schritt-aufpreis.png')
})

test('selected first-class comparison uses the shared chosen frame', async ({ page }) => {
	test.setTimeout(60_000)
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, UPGRADE_DAY)
	for (const [label, name] of [
		['Startbahnhof', 'Bochum Hbf'], ['Zielbahnhof', 'M\u00fcnster(Westf)Hbf'],
	] as const) {
		await page.getByRole('combobox', { name: label }).fill(name)
		await page.getByRole('option', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) }).click()
	}
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()

	const comparison = page.locator('li.connection.is-first-class-comparison')
	await expect(comparison.getByText('1. Klasse gesamt')).toBeVisible({ timeout: 45_000 })
	await comparison.getByRole('button', { name: 'W\u00e4hlen' }).click()
	await expect(comparison.getByRole('button', { name: 'Gew\u00e4hlt' })).toBeVisible()
	await expect(comparison).toHaveClass(/is-selected/)
	await comparison.scrollIntoViewIfNeeded()
	await expectSafeScreenshot(page, 'zug-schritt-erste-klasse-gewaehlt.png')
})

test('D-Ticket price source stays attached to zero euro', async ({ page }) => {
	test.setTimeout(60_000)
	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, '2026-08-20')
	await openOptions(page)
	await page.getByLabel('D-Ticket vorhanden f\u00fcr Person 1').check()
	await page.getByLabel(/^Nur D-Ticket-Verbindungen/).check()
	await page.getByRole('button', { name: '\u00dcbernehmen' }).click()
	for (const [label, name] of [
		['Startbahnhof', 'Berlin Hbf'], ['Zielbahnhof', 'M\u00fcnchen Hbf'],
	] as const) {
		await page.getByRole('combobox', { name: label }).fill(name)
		await page.getByRole('option', { name: new RegExp(`^${name}`) }).click()
	}
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()

	const source = page.locator('.connection-price-source').first()
	await expect(source).toHaveText('mit D-Ticket')
	// The source sits in the price notes right under the amount (2026-09
	// audit, 6b); both share the price column.
	await expect(source.locator('..').locator('..')).toContainText('0,00 \u20ac')
	await waitForVisualPicker(page)
	// Arrival evidence resolves per train after the picker settles; capture
	// only once the first row carries it, or the frame wobbles between runs.
	await expect(page.locator('.connection').first().getByText(/% zuverl\u00e4ssig/)).toBeVisible()
	// Deterministic scroll: scrollIntoViewIfNeeded keeps whatever offset the
	// page happens to have, so a 50 px height wobble upstream flips the frame
	// between runs (tablet, 2026-08). Centering pins the capture to the row.
	await source.evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expect(source).toBeInViewport()
	await expectSafeScreenshot(page, 'zug-schritt-dticket.png')
})

test('D-Ticket calendar marks every available day as a check', async ({ page }, testInfo) => {
	test.setTimeout(60_000)
	await openOptions(page)
	await page.getByLabel('D-Ticket vorhanden f\u00fcr Person 1').check()
	await page.getByLabel(/^Nur D-Ticket-Verbindungen/).check()
	await page.getByRole('button', { name: '\u00dcbernehmen' }).click()
	for (const [label, name] of [
		['Startbahnhof', 'Berlin Hbf'], ['Zielbahnhof', 'M\u00fcnchen Hbf'],
	] as const) {
		await page.getByRole('combobox', { name: label }).fill(name)
		await page.getByRole('option', { name: new RegExp(`^${name}`) }).click()
	}
	await page.getByRole('button', { name: /Preise f\u00fcr \d+ Tage suchen/ }).click()

	const days = page.locator('.fare-cell.is-dticket, .fare-list-row.is-dticket')
	await expect(days.first()).toBeVisible({ timeout: 45_000 })
	const count = await days.count()
	expect(count).toBeGreaterThan(0)
	await expect(days.getByText('pr\u00fcfen')).toHaveCount(count)
	await expect(page.getByText(/pr\u00fcft die Verbindungen f\u00fcr dein Deutschlandticket/)).toBeVisible()
	// The D-Ticket rows arrive first; the optional first-class comparison is
	// resolved afterwards. Waiting for the picker prevents capturing that brief
	// loading banner on slower tablet runs.
	if (testInfo.project.name === 'tablet-light') {
		await expect(page.locator('.picker')).not.toHaveAttribute('aria-busy', 'true', { timeout: 45_000 })
	}
	await page.locator(testInfo.project.name === 'phone-large-text' ? '.fare-day-list' : '.fare-grid').evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expectSafeScreenshot(page, 'tag-schritt-dticket.png')
})

test('loading comparisons keep known trains and the search summary visible', async ({ page }) => {
	test.setTimeout(60_000)
	await openOptions(page)
	await page.getByLabel('D-Ticket vorhanden f\u00fcr Person 1').check()
	await page.getByRole('button', { name: '\u00dcbernehmen' }).click()
	for (const [label, name] of [
		['Startbahnhof', 'Berlin Hbf'], ['Zielbahnhof', 'M\u00fcnchen Hbf'],
	] as const) {
		await page.getByRole('combobox', { name: label }).fill(name)
		await page.getByRole('option', { name: new RegExp(`^${name}`) }).click()
	}
	await page.getByRole('button', { name: /Preise f\u00fcr \d+ Tage suchen/ }).click()
	const day = page.locator('.fare-cell.is-tappable, .fare-list-row:not([disabled])').first()
	await expect(day).toBeVisible({ timeout: 45_000 })
	await day.click()
	// A phone hands over with the Tag step's button; the tablet already shows
	// the list beside the calendar (2026-08 design, D1).
	const forward = page.getByRole('button', { name: /Verbindungen am/ })
	if (await forward.count() > 0) await forward.click()

	await expect(page.locator('.connection').first()).toBeVisible({ timeout: 1_000 })
	const status = page.getByRole('status')
	await expect(status).toContainText('Weitere Verbindungen werden erg\u00e4nzt')
	await expect(status).toContainText('D-Ticket')
	await expect(status).toContainText('1. Klasse')
	// The first known train's own arrival evidence resolves on a separate
	// request; capturing before it lands flips the row between runs. The
	// comparison status above stays pending regardless, which is the state
	// this screenshot exists for.
	await expect(page.locator('.connection').first().getByText(/% zuverl\u00e4ssig|nicht bewertbar/)).toBeVisible()
	// Each step starts at the top of the flow, whose head names route and day
	// (2026-09 audit, 1b) - the flow region itself is what scrolls into view.
	const summary = page.getByRole('region', { name: 'Suchergebnis' })
	if (await forward.count() > 0) {
		await expect.poll(() => summary.evaluate(element => Math.round(element.getBoundingClientRect().top)))
			.toBeLessThanOrEqual(16)
		expect(await summary.evaluate(element => element.getBoundingClientRect().top)).toBeGreaterThanOrEqual(-1)
	} else {
		// Side by side the day click changes no step, so nothing scrolls; the
		// summary simply has to stay on screen above the list.
		await expect(summary).toBeInViewport()
	}
	await expectSafeScreenshot(page, 'zug-schritt-nachladen.png')
})

test('journey history, details and archive', async ({ page }, testInfo) => {
	await page.getByRole('tab', { name: 'Fahrten' }).click()
	// F2: the two-figure balance first, then the next journey as a card with
	// its status chip and two actions, then the earlier journeys as rows.
	const overview = page.getByRole('region', { name: 'Statistik deiner Fahrten' })
	await expect(overview).toContainText('Pünktlich')
	await expect(overview).toContainText('Verspätung gesamt')
	const activeHeading = page.getByRole('heading', { name: 'Nächste Fahrt' })
	await expect(activeHeading).toBeVisible()
	expect(await overview.evaluate((element, headingNode) => Boolean(
		element.compareDocumentPosition(headingNode as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
	), await activeHeading.elementHandle())).toBe(true)
	await expect(page.getByText('Vorgemerkt')).toBeVisible()
	const details = page.getByRole('button', { name: 'Details' })
	await expect(details).toHaveAttribute('aria-expanded', 'false')
	await expect(page.locator('.journey-active-details')).toHaveCount(0)
	// 2026-09 design (1a): the card promises the automatic companion instead
	// of offering a "Begleiten" button; the browser is not native, so the line
	// stays honest about mobile-only notifications.
	await expect(page.getByRole('button', { name: 'Begleiten' })).toHaveCount(0)
	await expect(page.getByRole('button', { name: 'Live ansehen' })).toHaveCount(0)
	await expect(page.getByText(/Am Reisetag zeigt Bahnsparer hier Live-Zeiten/)).toBeVisible()
	await expect(page.getByText('Frühere Fahrten')).toBeVisible()
	await expect(page.locator('.journey-recent')).toHaveAttribute('open', '')
	const archive = page.locator('.journey-archive')
	await expect(archive).toContainText('\u00b7 \u00e4lter als 30 Tage')
	await expect(archive).not.toContainText('\\u00')
	await expectSafeScreenshot(page, 'fahrten-verlauf.png')
	if (testInfo.project.name === 'tablet-light') {
		await page.setViewportSize({ width: 960, height: 720 })
		await page.evaluate(() => window.scrollTo(0, 0))
		await expectSafeScreenshot(page, 'fahrten-verlauf-desktop.png')
		await page.setViewportSize({ width: 1024, height: 1366 })
	}

	await details.click()
	const activeDetails = page.locator('.journey-active-details')
	await expect(activeDetails.getByRole('region', { name: 'Auslastung und Reservierung' })).toBeVisible()
	await expect(activeDetails.getByRole('button', { name: 'Verbindung neu einlesen' })).toBeVisible()
	const refreshResult = activeDetails.locator('.journey-refresh-result')
	await expect(refreshResult).toContainText('Halt M\u00fcnchen Hbf entf\u00e4llt')
	await refreshResult.evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expectSafeScreenshot(page, 'fahrt-neu-einlesen.png')
	await details.click()

	const recent = page.locator('.journey-row').first()
	await recent.locator('> summary').click()
	await recent.scrollIntoViewIfNeeded()
	await expect(recent).toHaveAttribute('open', '')
	await expect(recent.getByText('Sparpreis')).toBeVisible()
	await expect(recent.getByText('Fahrpreis erg\u00e4nzen')).toBeVisible()
	await expectSafeScreenshot(page, 'fahrt-details.png')

	await recent.locator('> summary').click()

	// The compensation estimate: delay in the head, rate against the named fare,
	// the what-if line, the prominent amount and the hand-off to DB.
	const claimRow = page.locator('.journey-row', { hasText: 'K\u00f6ln Hbf' })
	await claimRow.locator('> summary').click()
	await expect(claimRow.getByRole('heading', { name: 'M\u00f6gliche Entsch\u00e4digung' })).toBeVisible()
	// Delays past the hour read as hours and minutes since 2026-08-20; the
	// F7 card reads planned and actual arrival side by side.
	await expect(claimRow.getByText('Geplante Ankunft')).toBeVisible()
	await expect(claimRow.getByText('15:11 \u00b7 +1 h 15 min')).toBeVisible()
	await expect(claimRow.getByText(/25\s% von 89,90/)).toBeVisible()
	await expect(claimRow.getByText(/bei 75 min Versp\u00e4tung .* Einzelfahrkarte/)).toBeVisible()
	// Twice on purpose: the list row's estimate chip and the card's figure
	// (F2/F7, 2026-09 audit).
	await expect(claimRow.getByText('22,48')).toHaveCount(2)
	await expect(claimRow.getByRole('link', { name: 'Zum DB-Antrag' })).toBeVisible()
	await expect(claimRow.getByRole('button', { name: 'Fakten teilen' })).toBeVisible()
	// The facts the share sends sit one disclosure down - open it and check
	// the list carries what shareClaimFacts sends.
	await claimRow.getByText('Erfasste Fakten für den Antrag').click()
	await expect(claimRow.getByText('Gebuchte Züge')).toBeVisible()
	await expect(claimRow.getByText('Planmäßige Ankunft')).toBeVisible()
	await expect(claimRow.getByText('Tatsächliche Ankunft')).toBeVisible()
	await claimRow.evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expectSafeScreenshot(page, 'fahrt-entschaedigung.png')
	await claimRow.getByRole('button', { name: 'Antragsschritte anzeigen' }).click()
	const claimDialog = page.getByRole('dialog', { name: 'Entsch\u00e4digung bei der DB beantragen' })
	await expect(claimDialog.getByRole('link', { name: 'Vergangene Reisen \u00f6ffnen' })).toBeVisible()
	await expectSafeScreenshot(page, 'fahrt-entschaedigung-antrag.png')
	await claimDialog.getByRole('button', { name: 'Antragsschritte schlie\u00dfen' }).click()
	await claimRow.locator('> summary').click()

	await archive.locator('> summary').click()
	const archivedRow = archive.locator('.journey-row').first()
	await expect(archivedRow.getByText('Ankunft nicht erfasst')).toBeVisible()
	await archivedRow.evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expectSafeScreenshot(page, 'fahrten-archiv.png')
})

test('separate tickets name no amount from the ICE fare after a late feeder', async ({ page }) => {
	await page.getByRole('tab', { name: 'Fahrten' }).click()
	const row = page.locator('.journey-row', { hasText: 'Bamberg' })
	await expect(row.getByText('Zubringer versp\u00e4tet')).toBeVisible()
	await expect(row.locator('.journey-claim-chip')).toHaveCount(0)
	await row.locator('> summary').click()
	const card = row.locator('.claim.is-separate')
	await expect(card.getByRole('heading', { name: 'Zwei Tickets, einzeln gepr\u00fcft' })).toBeVisible()
	await expect(card.getByText('RE 4 kam 25 min sp\u00e4ter in N\u00fcrnberg Hbf an; weiter mit ICE 605 statt ICE 1601.')).toBeVisible()
	await expect(card.getByRole('link', { name: 'Zum DB-Antrag' })).toHaveCount(0)
	await expect(card.locator('.claim-amount')).toHaveCount(0)
	await card.getByText('Erfasste Fakten f\u00fcr den Antrag').click()
	await expect(card.getByText('RE 4 an N\u00fcrnberg Hbf')).toBeVisible()
	await expectNoHorizontalOverflow(page, 'getrennte Tickets')
	await card.evaluate(element => element.scrollIntoView({ block: 'start' }))
	await expectSafeScreenshot(page, 'fahrt-getrennte-tickets.png')
})

test('Flex ticket surfaces stay clear across ticket, train choice and balance', async ({ page }) => {
	test.setTimeout(90_000)
	await page.getByRole('tab', { name: 'Fahrten' }).click()
	const card = page.locator('.journey-card').filter({ hasText: 'Berlin Hbf → München Hbf' })
	await expect(card.getByText('Flex-Ticket')).toBeVisible()
	await expect(card.getByText(/BahnBonus.*nicht verrechnet/)).toBeVisible()
	await expect(card.getByRole('button', { name: 'Passenden Zug wählen' })).toBeVisible()
	await expectNoHorizontalOverflow(page, 'fahrten-flex-ticket card')
	await page.evaluate(() => window.scrollTo(0, 0))
	await expectSafeScreenshot(page, 'fahrten-flex-ticket.png')

	await card.getByRole('button', { name: 'Passenden Zug wählen' }).click()
	const picker = page.getByRole('dialog', { name: 'Passenden Zug wählen' })
	await expect(picker.getByText('Ticket gilt laut DB-Buchung')).toBeVisible()
	await expect(picker.locator('.picker')).not.toHaveAttribute('aria-busy', 'true', { timeout: 45_000 })
	await expect(picker.getByText('Empfohlen', { exact: true })).toBeVisible()
	await expect(picker.getByRole('button', { name: /Sortiert nach/ })).toHaveCount(0)
	await expectSafeScreenshot(page, 'fahrt-flex-ticket-zugwahl.png')
	await picker.locator('.connection').first().evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expectSafeScreenshot(page, 'fahrt-flex-ticket-zugwahl-verbindung.png')
	await picker.getByRole('button', { name: 'Schließen' }).click()

	const completed = page.locator('.journey-row').filter({ hasText: 'Köln Hbf → Berlin Hbf' })
	await completed.locator('> summary').click()
	const balance = completed.getByRole('region', { name: 'Deine Reisebilanz' })
	await expect(balance).toContainText('Ticket')
	await expect(balance).toContainText('89,90 €')
	await expect(balance).toContainText('−44,95 €')
	await expect(balance).toContainText('44,95 €')
	await balance.evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expectSafeScreenshot(page, 'fahrt-reisebilanz.png')

	await page.getByRole('button', { name: 'Fahrt hinzufügen' }).click()
	const add = page.getByRole('dialog', { name: 'Fahrt hinzufügen' })
	await add.getByText('Vorhandenes Ticket', { exact: true }).click()
	await expect(add.getByText(/Flex-Ticket:.*G\u00fcltigkeit/)).toBeVisible()
	await expect(add.getByLabel('Reisetag für vorhandenes Ticket')).toBeVisible()
	// The click scrolls the summary into view while the section still opens, so
	// at 200 % text the dialog landed at either of two offsets. Pin it.
	await add.getByText('Vorhandenes Ticket', { exact: true })
		.evaluate(element => element.scrollIntoView({ block: 'start' }))
	await waitForStableLayout(page)
	await expectSafeScreenshot(page, 'fahrt-flex-ticket-eingabe.png')
	await add.getByRole('button', { name: 'Verbindungen für Ticket anzeigen' })
		.evaluate(element => element.scrollIntoView({ block: 'center' }))
	// The pointer still rests where "Vorhandenes Ticket" was clicked; after the
	// scroll the button can land under it and be captured in its hover state.
	await page.mouse.move(0, 0)
	await expectSafeScreenshot(page, 'fahrt-flex-ticket-eingabe-felder.png')

	await add.getByLabel('Startbahnhof').fill('Berlin Hbf')
	await add.getByRole('option', { name: 'Berlin Hbf' }).click()
	await add.getByLabel('Zielbahnhof').fill('München Hbf')
	await add.getByRole('option', { name: 'München Hbf' }).click()
	await add.getByLabel('Reisetag für vorhandenes Ticket').fill('2026-08-19')
	await add.getByLabel('Gezahlter Fahrpreis').fill('89,90')
	await add.getByRole('button', { name: 'Verbindungen für Ticket anzeigen' }).click()
	const manualPicker = page.getByRole('dialog', { name: 'Zug für dein Flex-Ticket' })
	await expect(manualPicker.getByText('Fahrschein manuell eingetragen')).toBeVisible()
	await expect(manualPicker.locator('.picker')).not.toHaveAttribute('aria-busy', 'true', { timeout: 45_000 })
	await expect(manualPicker.getByText('selbst prüfen').first()).toBeVisible()
	await expectSafeScreenshot(page, 'fahrt-flex-ticket-zugwahl-manuell.png')
	const confirmation = manualPicker.getByRole('checkbox', { name: /Mein Ticket gilt für/ })
	await confirmation.evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expectSafeScreenshot(page, 'fahrt-flex-ticket-zugwahl-bestaetigung.png')
})

/**
 * The travel day (2026-09 design, 2a/3a): Fahrten opens the companion of the
 * day's journey by itself - the tester question "muss ich am Reisetag noch auf
 * Begleiten druecken?" is answered by there being nothing to press. Einklappen
 * leads back to the list, where the collapsed card carries "Heute" and the way
 * back in, "Live ansehen".
 */
test('the travel day opens the live companion by itself', async ({ page }, testInfo) => {
	await page.getByRole('tab', { name: 'Fahrten' }).click()
	const embedded = page.locator('.journey-live .jc')
	await expect(embedded).toBeVisible()
	await expect(embedded.getByText('Heute')).toBeVisible()
	await expect(embedded.getByText('Bevorstehende Fahrt')).toBeVisible()
	await expect(embedded.getByRole('heading', { name: 'Berlin Hbf → München Hbf' })).toBeVisible()
	const plannedArrival = embedded.getByRole('group', { name: 'Geplante Ankunft in München Hbf' })
	await expect(plannedArrival).toContainText('22:03')
	// The arrival tile names the missing DB time once; no second line repeats it.
	await expect(embedded.getByText(/DB-Zeit folgt vor der Abfahrt/)).toBeVisible()
	await expect(embedded.getByText(/Bahnsparer zeigt hier Live-Zeiten, sobald DB sie liefert/)).toHaveCount(0)
	await expect(embedded.getByRole('button', { name: 'Ankunft teilen' })).toBeVisible()
	// The trains stay flat evidence behind their disclosure (2026-08 design).
	await embedded.getByText('Alle Züge und Gleise').click()
	const embeddedLeg = embedded.locator('.jc-leg').first()
	await expect(embeddedLeg).toBeVisible()
	expect(await embeddedLeg.evaluate(element => getComputedStyle(element).borderTopWidth)).toBe('0px')
	expect(await embeddedLeg.evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
	await expect(embedded.getByText(/Live-Zeiten erscheinen etwa eine Stunde vor der Abfahrt/)).toBeVisible()
	await embedded.evaluate(element => element.scrollIntoView({ block: 'start' }))
	await expectSafeScreenshot(page, 'fahrt-bevorstehend.png')

	await embedded.getByRole('button', { name: 'Einklappen' }).click()
	await expect(page.locator('.journey-live .jc')).toHaveCount(0)
	const card = page.locator('.journey-card').first()
	await expect(card.getByText('Heute', { exact: true })).toBeVisible()
	await expect(card.getByRole('button', { name: 'Live ansehen' })).toBeVisible()
	await expect(card.getByRole('button', { name: 'Begleiten' })).toHaveCount(0)
	await card.evaluate(element => element.scrollIntoView({ block: 'start' }))
	await expectSafeScreenshot(page, 'fahrt-heute-eingeklappt.png')
	if (testInfo.project.name === 'tablet-light') {
		await page.setViewportSize({ width: 960, height: 720 })
		await page.evaluate(() => window.scrollTo(0, 0))
		await expectSafeScreenshot(page, 'fahrt-bevorstehend-eingeklappt-desktop.png')
		await page.setViewportSize({ width: 1024, height: 1366 })
	}
	await card.getByRole('button', { name: 'Live ansehen' }).click()
	await expect(page.locator('.journey-live .jc')).toBeVisible()
})

/**
 * The live ride (2026-09 design, 4b/5c): the state the tester was actually
 * asking about. Riding, the screen leads with the live arrival, names the next
 * stop and the booked seat, draws how far along the train is, and keeps the
 * two actions as quiet text. The list card behind it carries the rest of the
 * paid order.
 */
test('the live ride shows progress, seat and the booking record', async ({ page }) => {
	await page.getByRole('tab', { name: 'Fahrten' }).click()
	const companion = page.locator('.journey-live .jc')
	await expect(companion).toBeVisible()
	const arrival = companion.getByRole('group', { name: /Ankunft in Hannover Hbf/ })
	await expect(arrival).toContainText('Nächster Halt')
	await expect(arrival).toContainText('Dein Platz')
	const progress = companion.getByRole('group', { name: 'Halt 3 von 5' })
	await expect(progress).toBeVisible()
	await expect(companion.getByRole('button', { name: 'Ankunft teilen', exact: true })).toBeVisible()
	await expect(companion.getByRole('button', { name: 'Meinen Zug auf der Karte ansehen', exact: true })).toBeVisible()
	await companion.evaluate(element => element.scrollIntoView({ block: 'start' }))
	await expectSafeScreenshot(page, 'fahrt-unterwegs.png')

	await companion.getByRole('button', { name: 'Einklappen' }).click()
	await page.getByRole('button', { name: 'Details' }).first().click()
	const booking = page.getByRole('group', { name: 'Buchungsdetails' })
	await expect(booking).toContainText('Ticket gültig')
	await booking.evaluate(element => element.scrollIntoView({ block: 'center' }))
	await expectSafeScreenshot(page, 'fahrt-buchungsdetails.png')
})

/**
 * The Preise tab with alerts (2026-08 design, P2/P3/P5/P7/PD1): the two-stat
 * strip, one collapsed row per alert with its price and movement, the open
 * card with the big price, the quiet limit, the amber line and the calendar,
 * the commuter's weekdays, and the archive as one-liners with one action.
 * The tablet renders the wide layout, where the list selects and the pane
 * shows the card.
 */
test('the live ride keeps its last estimate when the refresh fails', async ({ page }) => {
	test.setTimeout(60_000)
	await page.getByRole('tab', { name: 'Fahrten' }).click()
	const companion = page.locator('.journey-live .jc')
	const current = companion.getByRole('group', { name: 'Aktuelle DB-Ankunft in Hannover Hbf' })
	await expect(current).toBeVisible()
	const time = await current.locator('.jc-arrival-time').textContent()
	const fail = async (route: import('@playwright/test').Route) => route.abort('failed')
	await page.route('**/__db_relay?**', fail)
	await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
	const stale = companion.getByRole('group', { name: 'Letzte DB-Prognose in Hannover Hbf' })
	await expect(stale).toBeVisible()
	await expect(stale.locator('.jc-arrival-time')).toHaveText(time!)
	await expect(stale).toContainText(/Letzter Stand \d{2}:\d{2}.*Aktualisierung fehlt/)
	await companion.evaluate(element => element.scrollIntoView({ block: 'start' }))
	await expectSafeScreenshot(page, 'fahrt-letzte-prognose.png')
	await page.unroute('**/__db_relay?**', fail)
	await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
	await expect(current).toBeVisible()
	await expect(companion.getByText(/Aktualisierung fehlt/)).toHaveCount(0)
})

test('price alert list, open card, commuter rule and archive', async ({ page }, testInfo) => {
	const wide = testInfo.project.name === 'tablet-light'
	await page.getByRole('tab', { name: 'Preise' }).click()
	const strip = page.getByRole('region', { name: 'Statistik deiner Preisalarme' })
	await expect(strip.getByText('Aktive Alarme')).toBeVisible()
	await expect(strip.locator('.stat-value').first()).toHaveText('4')
	await expect(strip).toContainText('Preisr\u00fcckg\u00e4nge')
	await expect(page.getByText('Beobachtete Preisr\u00fcckg\u00e4nge sind keine gebuchte Ersparnis.')).toBeVisible()

	const rowSelector = wide ? '.watch-pick' : 'details.watch-row.is-active'
	const range = page.locator(rowSelector).filter({ hasText: 'M\u00fcnchen Hbf \u2192 Berlin Hbf' })
	const foreign = page.locator(rowSelector).filter({ hasText: 'Warszawa' })
	const commute = page.locator(rowSelector).filter({ hasText: 'Pendeln' })
	await expect(page.locator(rowSelector)).toHaveCount(wide ? 6 : 4)
	await expect(range.locator('.watch-row-price')).toHaveText('17,99\u00a0\u20ac')
	await expect(range).toContainText('11.\u201317. Sep. \u00b7 Limit 16,99')
	await expect(range.locator('.watch-row-delta')).toHaveText('\u25bc 4,00\u00a0\u20ac')
	await expect(foreign.locator('.watch-row-price')).toHaveText('\u2248 20,90\u00a0\u20ac')
	await expect(foreign).toContainText('PKP \u00b7 89 PLN')
	await expect(foreign).toContainText('EZB-Kurs von gestern')
	await expect(commute).toContainText('Jeden Mo, Do')
	await expect(commute.locator('.watch-row-delta')).toHaveText('unver\u00e4ndert')
	await expect(page.getByText('Vor 12 min gepr\u00fcft')).toBeVisible()
	await expect(page.getByRole('button', { name: 'Jetzt pr\u00fcfen' })).toBeVisible()
	if (!wide) {
		await expect(range).not.toHaveAttribute('open', '')
		await expect(page.getByRole('button', { name: 'Berlin Hbf \u2192 M\u00fcnchen Hbf l\u00f6schen' })).not.toBeVisible()
	}
	await expect(page.locator('.watch-archive')).not.toHaveAttribute('open', '')
	await expect(page.locator('.watch-archive')).toContainText('2 Preisalarme')
	await expectSafeScreenshot(page, 'preisalarme-uebersicht.png')

	// The open card (P3): the big price, the movement, the quiet limit, the
	// filter chips, the line, the calendar, the tools.
	if (wide) await range.click()
	else await range.locator('> summary').click()
	const card = wide ? page.locator('.watch-pane') : range
	await expect(card.locator('.watch-state')).toHaveText('Aktiv')
	await expect(card).toContainText('1 Erwachsener (BC 25) \u00b7 2. Klasse \u00b7 nur ICE')
	await expect(card.locator('.watch-filters')).toContainText('ab 08:00 Uhr')
	await expect(card.locator('.watch-fare')).toHaveText('17,99\u00a0\u20ac')
	await expect(card.locator('.watch-delta')).toContainText('\u25bc 4,00\u00a0\u20ac seit gestern')
	await expect(card.locator('.watch-limit-line')).toContainText('Dein Limit')
	await expect(card.locator('.ph-head')).toContainText('Verlauf \u00b7 14 Tage')
	await expect(card.locator('.ph-head')).toContainText('22,99 \u2192 17,99')
	await expect(card.getByRole('img', { name: /Preislinie/ })).toBeVisible()
	await expect(card.locator('.fare-grid td.is-cheapest')).toHaveCount(1)
	await expect(card.getByRole('link', { name: /Bei bahn\.de \u00f6ffnen/ })).toBeVisible()
	await expect(card.getByRole('button', { name: 'Pausieren' })).toBeVisible()
	await expect(card.getByRole('button', { name: 'Duplizieren' })).toBeVisible()
	await expect(card.getByRole('button', { name: /l\u00f6schen$/ })).toBeVisible()
	await expect(card).toContainText('Meldung unter deinem Limit.')
	await expect(page.getByText(/Hintergrund-Checks gibt es auf Android und iOS/)).toBeVisible()
	await card.evaluate(element => element.scrollIntoView({ block: 'start' }))
	await expectSafeScreenshot(page, 'preisalarm-karte.png')

	// The limit becomes an input only while it is being changed.
	await card.getByRole('button', { name: 'Limit \u00e4ndern' }).click()
	await expect(card.getByLabel(/Preislimit f\u00fcr/)).toBeVisible()
	await expect(card.locator('.watch-limit-input')).toContainText('\u20ac')
	await expect(card.locator('.watch-limit-input')).not.toContainText('\\u20ac')
	await expectSafeScreenshot(page, 'preisalarm-limit.png')
	await card.getByRole('button', { name: 'Abbrechen' }).click()

	// A day tap opens the fares of that day, marked.
	await card.locator('.fare-grid td.is-cheapest .fare-cell').click()
	await expect(card.locator('.watch-results-group')).toHaveAttribute('open', '')
	await expect(card.locator('.wr-row.is-marked')).toContainText('Di, 15. Sep.')
	await expect(card.locator('.wr-row.is-marked')).toContainText('08:29\u201312:03')

	// The commuter's weekdays sit on the card (P5).
	if (wide) await commute.click()
	else {
		await range.locator('> summary').click()
		await commute.locator('> summary').click()
	}
	const commuteCard = wide ? page.locator('.watch-pane') : commute
	const weekdays = commuteCard.getByRole('group', { name: 'Wochentage' })
	await expect(weekdays.getByRole('button', { name: 'Mo' })).toHaveAttribute('aria-pressed', 'true')
	await expect(weekdays.getByRole('button', { name: 'Di' })).toHaveAttribute('aria-pressed', 'false')
	await expect(commuteCard).toContainText('6 Wochen im Voraus')
	await expect(commuteCard).toContainText('verl\u00e4ngert sich automatisch')
	await expect(commuteCard).toContainText('G\u00fcnstigster Termin \u00b7 Do, 20. Aug.')
	await expect(commuteCard).toContainText('unver\u00e4ndert seit 3 Tagen')
	await expect(commuteCard).toContainText('Je Termin bei neuem Tiefstpreis. Auch ab 20 % Preisanstieg.')
	await commuteCard.evaluate(element => element.scrollIntoView({ block: 'start' }))
	await expectSafeScreenshot(page, 'preisalarm-pendler.png')
	if (!wide) await commute.locator('> summary').click()

	// Paused and ended as one-liners with exactly one action (P7).
	await page.locator('.watch-archive > summary').click()
	const archive = page.locator('.watch-archive')
	const paused = archive.locator(wide ? '.watch-pick' : '.watch-row').filter({ hasText: 'Hamburg Hbf' })
	const ended = archive.locator(wide ? '.watch-pick' : '.watch-row').filter({ hasText: 'Leipzig Hbf' })
	await expect(paused).toContainText('Sa, 26. Sep. \u00b7 pausiert \u00b7 zuletzt 31,99')
	await expect(ended).toContainText('abgelaufen \u00b7 letzter Termin Sa, 1. Aug. \u00b7 Tiefstpreis war 29,99')
	if (!wide) {
		await expect(paused.locator('> summary').getByRole('button', { name: 'Weiter' })).toBeVisible()
		await expect(ended.locator('> summary').getByRole('button', { name: 'Duplizieren' })).toBeVisible()
	}
	await expect(archive).toContainText('Duplizieren \u00fcbernimmt sie f\u00fcr neue Termine')
	await archive.scrollIntoViewIfNeeded()
	await expectSafeScreenshot(page, 'preisalarme-pausiert.png')
})

/**
 * The second station's comparison row, at every size the matrix covers.
 *
 * The row is a new compact surface carrying two of the longest labels the app
 * can produce - "Nach München-Pasing" and a euro difference sentence naming the
 * other station - so 320px at 200% text is the case that decides whether the
 * design holds. `expectSafeScreenshot` checks the geometry before it compares
 * any pixels.
 */
test('the second station appears as one comparison row', async ({ page }) => {
	test.setTimeout(60_000)
	await page.getByRole('combobox', { name: 'Startbahnhof' }).fill('Berlin Hbf')
	await page.getByRole('option', { name: /^Berlin Hbf/ }).click()
	await page.getByRole('combobox', { name: 'Zielbahnhof' }).fill('M\u00fcnchen Hbf')
	await page.getByRole('option', { name: /^M\u00fcnchen Hbf/ }).click()

	// The plus beside Ziel is the only thing a one-station search ever sees of this.
	const add = page.getByRole('button', { name: 'Weiteres Ziel hinzuf\u00fcgen' })
	await expect(add).toBeVisible()
	await expectSafeScreenshot(page, 'suche-zweiter-bahnhof.png')

	await add.click()
	await page.getByRole('combobox', { name: 'Zweiter Zielbahnhof' }).fill('M\u00fcnchen-Pasing')
	await page.getByRole('option', { name: /^M\u00fcnchen-Pasing/ }).click()

	await page.getByRole('button', { name: 'Fester Tag' }).click()
	await chooseFixedDate(page, '2026-08-20')
	await page.getByRole('button', { name: 'Verbindungen am Reisetag zeigen' }).click()

	const comparison = page.locator('li.connection.is-station-comparison')
	await expect(comparison).toBeVisible({ timeout: 45_000 })
	await expect(comparison.getByText('Zweites Ziel', { exact: true })).toBeVisible()
	await expect(comparison.getByText(/nach M\u00fcnchen-Pasing/)).toBeVisible()
	await expect(comparison.getByText(/weniger als nach M\u00fcnchen Hbf/)).toBeVisible()
	await waitForVisualPicker(page)
	// Arrival evidence resolves per train after the picker settles; capture
	// only once the first row carries it, or the frame wobbles between runs.
	await expect(page.locator('.connection').first().getByText(/% zuverl\u00e4ssig|nicht bewertbar/))
		.toBeVisible()
	/*
	 * The row is scrolled clear of the fixed footer, not merely into view.
	 * `scrollIntoViewIfNeeded` leaves its action under the Zurueck/Weiter bar,
	 * and a baseline that crops the button it is meant to prove would approve
	 * exactly the overflow the visual gate exists to catch.
	 */
	await waitForStableLayout(page)
	await comparison.evaluate(node => {
		node.scrollIntoView({ block: 'center' })
	})
	// The pointer still rests where "Verbindungen am Reisetag zeigen" was clicked, which is
	// where the forward button sits; whenever the scroll moves content, Chromium re-hovers it.
	await page.mouse.move(0, 0)
	await expectSafeScreenshot(page, 'zug-schritt-zweiter-bahnhof.png')
})


test('regional tickets and state directory stay readable', async ({ page }, testInfo) => {
	await page.route('**/__db_relay?**', async route => {
		const target = new URL(new URL(route.request().url()).searchParams.get('url') ?? 'https://invalid.test')
		let body: string | null = null
		if (target.hostname === 'www.nightjet.com') body = '[]'
		if (target.pathname.endsWith('/orte')) body = regionalBrowserLocations()
		if (target.pathname.endsWith('/tagesbestpreis')) body = regionalBrowserDay('2026-08-20')
		if (target.pathname.endsWith('/fahrplan')) body = JSON.stringify({ verbindungen:[regionalBrowserJourney('2026-08-20')] })
		if (target.pathname.endsWith('/recon')) body = regionalBrowserRecon('2026-08-20')
		if (body === null) { await route.fallback(); return }
		await route.fulfill({status:200,contentType:'application/json',headers:{'x-upstream-status':'200'},body})
	})
	await page.getByRole('button',{name:'Fester Tag'}).click()
	await chooseFixedDate(page,'2026-08-20')
	await page.getByLabel('Startbahnhof').fill('M\u00fcnchen')
	await page.getByRole('option',{name:/M\u00fcnchen Hbf/}).click()
	await page.getByLabel('Zielbahnhof').fill('N\u00fcrnberg')
	await page.getByRole('option',{name:/N\u00fcrnberg Hbf/}).click()
	await page.getByRole('button',{name:'Verbindungen am Reisetag zeigen'}).click()
	const row = page.locator('li.connection').filter({hasText:'RE1'}).first()
	await expect(row).toBeVisible()
	const choose = row.getByRole('button',{name:'W\u00e4hlen',exact:true})
	if (await choose.isVisible()) await choose.click()
	await expect(row.getByRole('button',{name:'Gew\u00e4hlt',exact:true})).toBeVisible()
	await page.getByRole('button',{name:'Weiter zur \u00dcbersicht'}).click()
	await expect(page.locator('.regional-ticket-offer')).toHaveCount(1)
	await expect(page.locator('.trip-checks')).not.toContainText('wird gepr\u00fcft')
	await page.locator('.regional-ticket-check').scrollIntoViewIfNeeded()
	await expectSavingsHierarchy(page)
	await expectSafeScreenshot(page,'laender-tickets.png')
	await page.getByRole('button',{name:'Alle L\u00e4nder-Tickets ansehen'}).click()
	const sheet=page.getByRole('dialog',{name:'L\u00e4nder-Tickets',exact:true})
	await sheet.getByRole('combobox',{name:'Bundesland'}).selectOption('MV')
	await expectSafeScreenshot(page,'laender-ticket-blatt.png')
	if(testInfo.project.name.includes('large-text')) {
		await sheet.getByRole('combobox',{name:'Bundesland'}).selectOption('')
		const last=sheet.locator('.regional-ticket-catalog li').last()
		await last.scrollIntoViewIfNeeded()
		const clearance=await sheet.locator('.sheet-body').evaluate(body=>{
			const rows=body.querySelectorAll('.regional-ticket-catalog li');const last=rows[rows.length-1]
			return body.getBoundingClientRect().bottom-last.getBoundingClientRect().bottom
		})
		expect(clearance).toBeGreaterThanOrEqual(31)
		await expectSafeScreenshot(page,'laender-ticket-blatt-ende.png')
	}
})
