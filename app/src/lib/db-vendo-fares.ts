// Fare fallback for DB Navigator's native Vendo API.
//
// The normal bahn.de web API remains the primary source. Akamai can reject its
// POST fare endpoints for an otherwise ordinary foreign network while the
// DB-Navigator host answers the equivalent request. This module keeps that
// fallback local-first: the device still talks directly to DB, with no
// Bahnsparer proxy or account.

import { RateLimitError, type Meter } from './throttle.js'
import { BlockedError } from './db-errors.js'
import type { DbApi, FareRequestExtras } from './db-api.js'
import { followLaterPages } from './journey-pages.js'
import type {
	BahnCard, Connection, FareOffer, FareOptions, Leg, Notice, Occupancy,
	ProductKey, Realtime, Station, Stopover, Transport, Traveller,
} from './types.js'
import { fareQuoteItinerary } from './types.js'
import { requestedBahnCardLabel } from './fare-bahncard.js'

const VENDO_BASE = 'https://app.services-bahn.de/mob'
const JOURNEY_MEDIA = 'application/x.db.vendo.mob.verbindungssuche.v9+json'
const LOCATION_MEDIA = 'application/x.db.vendo.mob.location.v3+json'
const SHARE_MEDIA = 'application/x.db.vendo.mob.verbindungteilen.v1+json'
const VENDO_VERSION = '26.9.0'

type JsonObject = Record<string, unknown>

const objectOf = (value: unknown): JsonObject | null => (
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as JsonObject
		: null
)

const objectsOf = (value: unknown): JsonObject[] => (
	Array.isArray(value) ? value.map(objectOf).filter((one): one is JsonObject => one !== null) : []
)

const textOf = (value: unknown): string | null => typeof value === 'string' ? value : null
const numberOf = (value: unknown): number | null => typeof value === 'number' ? value : null

const shortLocationId = (id: string): string =>
	id.replace(/@p=\d+/g, '').replace(/@i=[^@]*/g, '')

const uuid = (): string => {
	const hex = (): string => Math.floor(Math.random() * 16).toString(16)
	return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, token => {
		const value = token === 'x' ? Number.parseInt(hex(), 16) : (Number.parseInt(hex(), 16) & 0x3) | 0x8
		return value.toString(16)
	})
}

const headersFor = (media: string): Record<string, string> => ({
	Accept: media,
	'Accept-Language': 'de',
	'Content-Type': media,
	'User-Agent': 'Bahnsparer',
	'X-App-Version': VENDO_VERSION,
	'X-Correlation-ID': `${uuid()}_${uuid()}`,
})

const BAHNCARDS: Record<BahnCard, string> = {
	BC25_2: 'BAHNCARD25 KLASSE_2',
	BC25_1: 'BAHNCARD25 KLASSE_1',
	BC50_2: 'BAHNCARD50 KLASSE_2',
	BC50_1: 'BAHNCARD50 KLASSE_1',
	BCB25_2: 'BAHNCARDBUSINESS25 KLASSE_2',
	BCB25_1: 'BAHNCARDBUSINESS25 KLASSE_1',
	BCB50_2: 'BAHNCARDBUSINESS50 KLASSE_2',
	BCB50_1: 'BAHNCARDBUSINESS50 KLASSE_1',
}

const travellerType = (traveller: Traveller): string => (
	traveller.type === 'KIND' ? 'FAMILIENKIND' : traveller.type
)

const vendoTraveller = (traveller: Traveller): JsonObject => {
	const isPerson = traveller.type !== 'HUND'
	return {
		reisendenTyp: travellerType(traveller),
		ermaessigungen: traveller.bahncard
			? [BAHNCARDS[traveller.bahncard]]
			: isPerson ? ['KEINE_ERMAESSIGUNG KLASSENLOS'] : [],
		...(typeof traveller.age === 'number' ? { alter: traveller.age } : {}),
	}
}

const PRODUCT_CODES: Record<ProductKey, string> = {
	ICE: 'HOCHGESCHWINDIGKEITSZUEGE',
	EC_IC: 'INTERCITYUNDEUROCITYZUEGE',
	IR: 'INTERREGIOUNDSCHNELLZUEGE',
	REGIONAL: 'NAHVERKEHRSONSTIGEZUEGE',
	SBAHN: 'SBAHNEN',
	BUS: 'BUSSE',
	SCHIFF: 'SCHIFFE',
	UBAHN: 'UBAHN',
	TRAM: 'STRASSENBAHN',
	ANRUFPFLICHTIG: 'ANRUFPFLICHTIGEVERKEHRE',
}

const productsFor = (products: ProductKey[]): string[] => {
	const selected: ProductKey[] = products.length > 0 ? products : ['ICE']
	return selected.length === Object.keys(PRODUCT_CODES).length
		? ['ALL']
		: selected.map(product => PRODUCT_CODES[product])
}

const requestBody = (
	from: string,
	to: string,
	isoDateTime: string,
	options: FareOptions,
	extras: FareRequestExtras = {},
): string => {
	const travellers: JsonObject[] = options.travellers.map(vendoTraveller)
	const wish: JsonObject = {
		abgangsLocationId: from,
		alternativeHalteBerechnung: true,
		verkehrsmittel: productsFor(options.products),
		zeitWunsch: {
			reiseDatum: isoDateTime,
			zeitPunktArt: options.arriveBy ? 'ANKUNFT' : 'ABFAHRT',
		},
		zielLocationId: to,
	}
	if (options.bikeCarriage) wish.fahrradmitnahme = true
	if (options.minTransferMinutes !== null) wish.minUmstiegsdauer = options.minTransferMinutes
	if (options.maxTransfers !== null) wish.maxUmstiege = options.maxTransfers
	if (options.via.length > 0) {
		wish.viaLocations = options.via.map(stop => ({
			locationId: stop.id,
			...(stop.dwellMinutes !== null ? { minUmstiegsdauer: stop.dwellMinutes } : {}),
		}))
	}
	return JSON.stringify({
		autonomeReservierung: false,
		einstiegsTypList: ['STANDARD'],
		fahrverguenstigungen: {
			deutschlandTicketVorhanden: extras.deutschlandTicketOwned === true,
			nurDeutschlandTicketVerbindungen: options.deutschlandTicketOnly,
		},
		klasse: options.firstClass ? 'KLASSE_1' : 'KLASSE_2',
		reiseHin: { wunsch: wish },
		reisendenProfil: { reisende: travellers },
		reservierungsKontingenteVorhanden: false,
	})
}

const reconBody = (refreshToken: string, options: FareOptions): string => JSON.stringify({
	autonomeReservierung: false,
	einstiegsTypList: ['STANDARD'],
	fahrverguenstigungen: {
		deutschlandTicketVorhanden: false,
		nurDeutschlandTicketVerbindungen: false,
	},
	klasse: options.firstClass ? 'KLASSE_1' : 'KLASSE_2',
	verbindungHin: { kontext: refreshToken },
	reisendenProfil: { reisende: options.travellers.map(vendoTraveller) },
	reservierungsKontingenteVorhanden: false,
})

const occupancyOf = (value: unknown): Occupancy | null => {
	let first = 0
	let second = 0
	for (const load of objectsOf(value)) {
		const level = numberOf(load.stufe) ?? 0
		if (load.klasse === 'KLASSE_1') first = Math.max(first, level)
		if (load.klasse === 'KLASSE_2') second = Math.max(second, level)
	}
	return first === 0 && second === 0 ? null : { first, second }
}

const realtimeOf = (planned: string | null, actual: string | null): Realtime | null => {
	if (!planned || !actual) return null
	const delta = new Date(actual).getTime() - new Date(planned).getTime()
	return Number.isNaN(delta) ? null : { actual, delayMinutes: Math.round(delta / 60000) }
}

const priorityOf = (value: unknown): Notice['priority'] => {
	const priority = String(value ?? '').toUpperCase()
	if (priority.includes('HOCH') || priority === 'HIGH') return 'HOCH'
	if (priority.includes('MITTEL') || priority === 'MEDIUM') return 'MITTEL'
	return 'NIEDRIG'
}

const noticesOf = (...values: unknown[]): Notice[] => {
	const seen = new Set<string>()
	const notices: Notice[] = []
	for (const value of values) {
		for (const raw of objectsOf(value)) {
			const text = (textOf(raw.text) ?? textOf(raw.textLang) ?? '').trim()
			if (!text || text === 'textDefault' || seen.has(text)) continue
			seen.add(text)
			notices.push({ text, priority: priorityOf(raw.priority ?? raw.prioritaet) })
		}
	}
	const rank = { HOCH: 0, MITTEL: 1, NIEDRIG: 2 }
	return notices.sort((a, b) => rank[a.priority] - rank[b.priority])
}

const locationOf = (value: unknown): Station => {
	const raw = objectOf(value) ?? {}
	const coordinates = objectOf(raw.position) ?? objectOf(raw.coordinates)
	return {
		id: shortLocationId(textOf(raw.locationId) ?? ''),
		extId: String(raw.evaNr ?? ''),
		name: textOf(raw.name) ?? '',
		...(numberOf(coordinates?.latitude) !== null ? { lat: numberOf(coordinates?.latitude) as number } : {}),
		...(numberOf(coordinates?.longitude) !== null ? { lon: numberOf(coordinates?.longitude) as number } : {}),
	}
}

const haltCancelled = (halt: JsonObject): boolean => objectOf(halt.ersatzhaltNotiz)?.typ === 'GECANCELT'

const stopoverOf = (value: unknown): Stopover | null => {
	const halt = objectOf(value)
	if (!halt) return null
	const station = locationOf(halt.ort)
	return {
		id: station.id,
		extId: station.extId,
		name: station.name,
		departure: textOf(halt.abgangsDatum),
		arrival: textOf(halt.ankunftsDatum),
	}
}

const lastOf = <T>(items: T[]): T | undefined => items.length > 0 ? items[items.length - 1] : undefined

const AMENITIES: Record<string, string> = {
	BR: 'Bordrestaurant',
	FB: 'Fahrrad',
	FR: 'Fahrrad',
}

const productOf = (raw: string | null): string => {
	if (raw === 'IC_EC' || raw === 'IC' || raw === 'EC') return 'EC_IC'
	if (raw === 'RB' || raw === 'RE') return 'REGIONAL'
	if (raw === 'S') return 'SBAHN'
	if (raw === 'U') return 'UBAHN'
	if (raw === 'STR') return 'TRAM'
	if (raw === 'SONSTIGE') return 'BUS'
	return raw ?? ''
}

const legOf = (section: JsonObject): Leg => {
	const from = locationOf(section.abgangsOrt)
	const to = locationOf(section.ankunftsOrt)
	const halts = objectsOf(section.halte)
	const firstHalt = halts[0]
	const lastHalt = lastOf(halts)
	const attributes = objectsOf(section.attributNotizen)
	const amenities = [...new Set(attributes
		.map(attribute => AMENITIES[textOf(attribute.key) ?? ''])
		.filter((label): label is string => Boolean(label)))]
	const plannedDeparture = textOf(section.abgangsDatum)
	const actualDeparture = textOf(section.ezAbgangsDatum)
	const plannedArrival = textOf(section.ankunftsDatum)
	const actualArrival = textOf(section.ezAnkunftsDatum)
	const product = textOf(section.produktGattung)
	const walking = section.typ === 'FUSSWEG'
	const notes = noticesOf(section.echtzeitNotizen)
	return {
		line: walking
			? 'Fu\u00dfweg'
			: textOf(section.mitteltext) ?? textOf(section.kurztext) ?? '',
		product: walking ? 'WALK' : productOf(product),
		category: walking ? null : textOf(section.kurztext),
		number: walking
			? null
			: String(section.zugNummer ?? section.verkehrsmittelNummer ?? '').trim() || null,
		from: from.name,
		to: to.name,
		fromExtId: from.extId || null,
		toExtId: to.extId || null,
		fromUic: null,
		toUic: null,
		departure: plannedDeparture ?? '',
		arrival: plannedArrival ?? '',
		fromPlatform: textOf(firstHalt?.gleis),
		toPlatform: textOf(lastHalt?.gleis),
		fromPlatformActual: textOf(firstHalt?.ezGleis),
		toPlatformActual: textOf(lastHalt?.ezGleis),
		departureRealtime: realtimeOf(plannedDeparture, actualDeparture),
		arrivalRealtime: realtimeOf(plannedArrival, actualArrival),
		samePlatformAfter: section.weiterfahrtAmGleichenBahnsteig === true,
		direction: textOf(section.richtung),
		amenities,
		operator: textOf(attributes.find(attribute => attribute.key === 'OP')?.text),
		firstClassUnavailable: attributes.some(attribute =>
			(attribute.key === 'K2' || attribute.key === 'J2') && /nur 2\. klasse/i.test(textOf(attribute.text) ?? '')),
		occupancy: occupancyOf(section.auslastungsInfos),
		cancelled: Boolean(firstHalt && haltCancelled(firstHalt)) ||
			Boolean(lastHalt && haltCancelled(lastHalt)) ||
			notes.some(note => /f\u00e4llt aus/i.test(note.text)),
	}
}

const connectionOf = (
	value: unknown,
	requestedFirstClass: boolean,
	forcedPartial = false,
): Connection | null => {
	const wrapper = objectOf(value)
	if (!wrapper) return null
	const journey = objectOf(wrapper.verbindung) ?? wrapper
	const sections = objectsOf(journey.verbindungsAbschnitte)
	if (sections.length === 0) return null
	const departure = textOf(sections[0].abgangsDatum)
	const arrival = textOf(lastOf(sections)?.ankunftsDatum)
	if (!departure || !arrival) return null
	const offers = objectOf(wrapper.angebote)
	const prices = objectOf(offers?.preise)
	const total = objectOf(prices?.gesamt)
	const fromPrice = objectOf(total?.ab)
	const price = numberOf(fromPrice?.betrag)
	const legs = sections.map(legOf)
	const notices = noticesOf(
		journey.himNotizen,
		journey.echtzeitNotizen,
		...sections.flatMap(section => [section.himNotizen, section.echtzeitNotizen]),
	)
	const serviceDay = objectsOf(journey.serviceDays)[0]
	const duration = numberOf(journey.reiseDauer)
	return {
		departure,
		arrival,
		durationMs: duration !== null
			? duration * 1000
			: new Date(arrival).getTime() - new Date(departure).getTime(),
		changes: numberOf(journey.umstiegeAnzahl) ?? Math.max(0, legs.filter(leg => leg.product !== 'WALK').length - 1),
		price,
		firstClass: textOf(total?.klasse) ? total?.klasse === 'KLASSE_1' : requestedFirstClass,
		legs,
		stopovers: sections.flatMap(section => objectsOf(section.halte)
			.map(stopoverOf).filter((stop): stop is Stopover => stop !== null)),
		refreshToken: textOf(journey.kontext) ?? textOf(journey.checksum) ?? undefined,
		occupancy: occupancyOf(journey.auslastungsInfos),
		departureRealtime: realtimeOf(departure, textOf(sections[0].ezAbgangsDatum)),
		arrivalRealtime: realtimeOf(arrival, textOf(lastOf(sections)?.ezAnkunftsDatum)),
		disruption: notices[0]?.priority ?? null,
		notices,
		hasPartialPrice: forcedPartial || prices?.istTeilpreis === true,
		cancelled: legs.some(leg => leg.cancelled),
		lastBookableDay: textOf(serviceDay?.planungsZeitraumEnde) ??
			textOf(serviceDay?.letztesDatumInZeitraum) ?? undefined,
		runsOn: textOf(serviceDay?.irregular) ?? textOf(serviceDay?.regular),
	}
}

const messageTexts = (value: unknown): string[] => {
	const root = objectOf(value)
	if (!root) return []
	const messages = [
		...objectsOf(root.angebotsMeldungen),
		...objectsOf(root.nachrichten),
	]
	return [...new Set(messages
		.map(message => textOf(message.anzeigeText) ?? textOf(message.textLang) ?? textOf(message.text))
		.filter((text): text is string => Boolean(text?.trim())))]
}

const NEEDS_SECOND_CLASS = /(nur mit einem fahrausweis der 2\.\s*klasse|vorliegen eines 2\.\s*klasse)/i
const UPGRADE_NAME = /(upgrade|\u00fcbergang)/i
const ACCEPTS_DEUTSCHLAND_TICKET = /g\u00fcltig(?:\s+nur)?\s+mit\s+(?:einem\s+)?deutschland-?ticket/i
const REJECTS_DEUTSCHLAND_TICKET = /(?:nicht\s+g\u00fcltig|ausgeschlossen|kein(?:e[msrn]?)?)\s+[^.]{0,40}deutschland-?ticket/i
const BAHNCARD_SAVING = /([\d.]+),(\d{2})\s*(?:\u20ac|EUR)\s*Ersparnis/i

const savingOf = (texts: string[]): number | null => {
	for (const text of texts) {
		const match = text.match(BAHNCARD_SAVING)
		if (match) return Number(`${match[1].replace(/\./g, '')}.${match[2]}`)
	}
	return null
}

const ticketOffer = (wrapper: JsonObject): FareOffer | null => {
	const raw = objectOf(wrapper.reisePosition)
	const name = textOf(raw?.name)
	const price = numberOf(objectOf(raw?.preis)?.betrag)
	if (!raw || !name || price === null) return null
	const conditions = objectsOf(raw.konditionen)
		.map(condition => textOf(condition.textKurz) ?? textOf(condition.details) ?? '')
		.filter(Boolean)
	const className = textOf(objectOf(wrapper.lupKategorien)?.klasse) ??
		textOf(objectsOf(raw.nutzungsInformationen)[0]?.klasse)
	const searchable = [name, ...conditions].join(' ')
	const requiresSecondClassTicket = NEEDS_SECOND_CLASS.test(searchable) || UPGRADE_NAME.test(name)
	return {
		name,
		firstClass: className === 'KLASSE_1',
		price,
		conditions,
		regionalEvidence: {
			itinerary: null,
			currency: textOf(objectOf(raw.preis)?.waehrung),
			partyKey: '',
			coverageKnown: Array.isArray(wrapper.teilpreisInformationen),
			classKnown: className === 'KLASSE_1' || className === 'KLASSE_2',
			explicitlyUnavailable: raw.angebotAbgelaufen === true ||
				(typeof raw.buchbarkeit === 'string' && raw.buchbarkeit !== 'BUCHBAR'),
			conditions: objectsOf(raw.konditionen).map(condition => ({
				shortText: textOf(condition.textKurz) ?? textOf(condition.bezeichnung) ?? '',
				longText: textOf(condition.details) ?? textOf(condition.textLang) ?? '',
				type: textOf(condition.typ) ?? '',
			})),
		},
		partial: objectsOf(wrapper.teilpreisInformationen).length > 0,
		requiresSecondClassTicket,
		acceptsDeutschlandTicketAsBase: requiresSecondClassTicket &&
			ACCEPTS_DEUTSCHLAND_TICKET.test(searchable) && !REJECTS_DEUTSCHLAND_TICKET.test(searchable),
		bahncardSaving: savingOf([
			...conditions,
			...objectsOf(objectOf(raw.streichpreis)?.konditionen)
				.map(condition => textOf(condition.textKurz) ?? textOf(condition.details) ?? ''),
		]),
		isBahnCardOffer: false,
	}
}

const bahncardOffer = (value: unknown): FareOffer | null => {
	const raw = objectOf(value)
	const name = textOf(raw?.anzeigeName)
	const price = numberOf(objectOf(raw?.preis)?.betrag)
	if (!raw || !name || price === null) return null
	const conditions = objectsOf(raw.anzeigeTexte)
		.map(condition => textOf(condition.textKurz) ?? textOf(condition.textLang) ?? '')
		.filter(Boolean)
	return {
		name,
		firstClass: raw.klasse === 'KLASSE_1',
		price,
		conditions,
		partial: false,
		requiresSecondClassTicket: false,
		bahncardSaving: savingOf(conditions),
		isBahnCardOffer: true,
	}
}

const fareOffersOf = (value: unknown): FareOffer[] => {
	const offers: FareOffer[] = []
	const visit = (node: unknown): void => {
		if (Array.isArray(node)) {
			for (const child of node) visit(child)
			return
		}
		const raw = objectOf(node)
		if (!raw) return
		if (objectOf(raw.reisePosition)?.name) {
			const offer = ticketOffer(raw)
			if (offer) offers.push(offer)
		}
		if (raw.bahncardInfo) {
			const offer = bahncardOffer(raw.bahncardInfo)
			if (offer) offers.push(offer)
		}
		for (const child of Object.values(raw)) visit(child)
	}
	visit(value)
	const seen = new Set<string>()
	return offers.filter(offer => {
		const key = `${offer.name}|${offer.firstClass}|${offer.price}|${offer.isBahnCardOffer}|` +
			JSON.stringify([offer.regionalEvidence?.itinerary, offer.regionalEvidence?.explicitlyUnavailable])
		if (seen.has(key)) return false
		seen.add(key)
		return true
	})
}

const sharedId = (input: string): string | null => {
	const param = input.match(/vbid=([0-9a-fA-F-]{8,})/)
	if (param?.[1]) return param[1]
	return input.match(/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/)?.[0] ?? null
}

interface VendoFareApiOptions {
	transport: Transport
	meter?: Meter
	retries?: number
}

/** Create the runner-safe DB-Navigator fare client used after a web-API block. */
export const createVendoFareApi = ({
	transport,
	meter,
	retries = 3,
}: VendoFareApiOptions): DbApi => {
	const callOnce = async (
		path: string,
		media: string,
		method = 'GET',
		body: string | null = null,
	): Promise<unknown> => {
		const url = `${VENDO_BASE}${path}`
		const startedAt = Date.now()
		let response
		try {
			response = await transport({ url, method, headers: headersFor(media), body })
		} catch (error) {
			if (meter) meter.failed++
			throw error
		}
		if (meter) {
			if (response.status === 429) meter.rateLimited++
			meter.record(Date.now() - startedAt)
		}
		if (response.status === 429) throw new RateLimitError(response.status)
		if (response.body.includes('OPS_BLOCKED')) throw new BlockedError()
		if (response.status !== 200 && response.status !== 201) {
			throw new Error(`${url} -> HTTP ${response.status}: ${response.body.slice(0, 160)}`)
		}
		try {
			return JSON.parse(response.body)
		} catch {
			throw new Error(`${url} -> unparseable response (${response.body.length} bytes)`)
		}
	}

	const call = async (path: string, media: string, method?: string, body?: string | null): Promise<unknown> => {
		for (let attempt = 0; ; attempt++) {
			try {
				return await callOnce(path, media, method, body)
			} catch (error) {
				const rateLimited = error instanceof Error && error.name === 'RateLimitError'
				if (!rateLimited || attempt >= retries) throw error
				await new Promise(resolve => setTimeout(resolve, 800 * (2 ** attempt)))
			}
		}
	}

	return {
		async locations (query, { limit = 6 } = {}) {
			const result = await call(
				'/location/search',
				LOCATION_MEDIA,
				'POST',
				JSON.stringify({ locationTypes: ['ALL'], searchTerm: query }),
			)
			return objectsOf(result).slice(0, limit).map(locationOf)
		},

		async bestPriceForDay (from, to, isoDay, options) {
			const data = await call(
				'/angebote/tagesbestpreis',
				JOURNEY_MEDIA,
				'POST',
				requestBody(from, to, `${isoDay}T00:00:00`, options),
			)
			const root = objectOf(data) ?? {}
			const intervals = objectsOf(root.tagesbestPreisIntervalle).map(raw => ({
				from: textOf(raw.intervallAb) ?? '',
				to: textOf(raw.intervallBis) ?? '',
				price: numberOf(objectOf(raw.angebotsPreis)?.betrag),
				isBest: raw.istBestpreis === true,
				partial: raw.istTeilpreis === true,
				connections: objectsOf(raw.verbindungen)
					.map(connection => connectionOf(connection, options.firstClass, raw.istTeilpreis === true))
					.filter((connection): connection is Connection => connection !== null),
			}))
			const lastBookableDay = intervals.flatMap(interval => interval.connections)
				.map(connection => connection.lastBookableDay)
				.filter((day): day is string => Boolean(day)).at(-1) ?? null
			return { isoDay, intervals, messages: messageTexts(root), lastBookableDay }
		},

		async journeysAt (from, to, isoDateTime, options, extras) {
			const body = requestBody(from, to, isoDateTime, options, extras)
			return followLaterPages(isoDateTime, async later => {
				// Vendo pages through `reiseHin.wunsch.context`, the value its own
				// answer names `spaeterContext` (measured 2026-09-29: 12:07-12:43,
				// then 13:08-13:41).
				const request = later === null ? body : (() => {
					const parsed = JSON.parse(body) as { reiseHin: { wunsch: Record<string, unknown> } }
					parsed.reiseHin.wunsch.context = later
					return JSON.stringify(parsed)
				})()
				const root = objectOf(await call('/angebote/fahrplan', JOURNEY_MEDIA, 'POST', request))
				return {
					connections: objectsOf(root?.verbindungen)
						.map(connection => connectionOf(connection, options.firstClass))
						.filter((connection): connection is Connection => connection !== null),
					later: textOf(root?.spaeterContext) ?? null,
				}
			}, extras)
		},

		async fareLadder (refreshToken, _isoDateTime, options) {
			const data = await call(
				'/angebote/recon',
				JOURNEY_MEDIA,
				'POST',
				reconBody(refreshToken, options),
			)
			const root = objectOf(data)
			const itinerary = fareQuoteItinerary(connectionOf(root, options.firstClass))
			return fareOffersOf(root?.angebote).map(offer => ({
				...offer,
				...(!offer.isBahnCardOffer && offer.bahncardSaving !== null ? {
					bahncardRequirement: requestedBahnCardLabel(options, offer.firstClass),
				} : {}),
				regionalEvidence: offer.regionalEvidence ? {
					...offer.regionalEvidence, itinerary, partyKey: JSON.stringify(options.travellers),
				} : undefined,
			}))
		},

		async reservationPrice () {
			// Vendo embeds reservation options inside every fare product. Returning
			// null is the fail-closed answer until its reservation-only request shape
			// is measured; a bundled/included seat must not become the comparison fee.
			return null
		},

		async journeyFromShare (sharedText, options) {
			const id = sharedId(sharedText)
			if (!id) return null
			const shared = objectOf(await call(
				`/angebote/verbindung/${encodeURIComponent(id)}`,
				SHARE_MEDIA,
			))
			const refreshToken = textOf(shared?.GH)
			if (!refreshToken) return null
			const data = await call(
				'/angebote/recon',
				JOURNEY_MEDIA,
				'POST',
				reconBody(refreshToken, options),
			)
			return connectionOf(data, options.firstClass)
		},
	}
}
