// Client for DB's "vendo"/movas pricing API, as used by bahn.de itself.
//
// Transport-injected on purpose: the identical module runs in the WebView (via
// CapacitorHttp's patched fetch), inside the Background Runner (its own fetch),
// and behind the dev relay in a browser. Request shapes were captured from
// bahn.de's own frontend in Chrome DevTools, then each option below was
// re-verified against the live API on 2026-08-05 - see docs/db-api-findings.md
// for the measurements.

import { RateLimitError, type Meter } from './throttle.js'
import { createVendoFareApi } from './db-vendo-fares.js'
import { BlockedError } from './db-errors.js'
import { followLaterPages, type LaterPages } from './journey-pages.js'
import { sharedJourneyId } from './share-import.js'
import type {
	BahnCard, Connection, DayFares, FareOffer, FareOptions, Leg, Notice, Occupancy,
	ProductKey, Realtime, Station, Transport, Traveller,
} from './types.js'
import { fareQuoteItinerary } from './types.js'
import { cachedFareLadder, shareFareLadderCache } from './first-class-fares.js'
import { requestedBahnCardLabel } from './fare-bahncard.js'

const DB_ORIGIN = 'https://int.bahn.de'
const LOCATIONS_ENDPOINT = `${DB_ORIGIN}/web/api/reiseloesung/orte`
const BESTPRICE_ENDPOINT = `${DB_ORIGIN}/web/api/angebote/tagesbestpreis`
const JOURNEYS_ENDPOINT = `${DB_ORIGIN}/web/api/angebote/fahrplan`

import { uicFromLid } from './provider-network.js'

export { BlockedError } from './db-errors.js'

interface RawLocation {
	id: string
	extId: string
	name: string
	lat?: number
	lon?: number
	products?: string[]
}

interface RawMessage {
	text?: string
	textLang?: string
	ueberschrift?: string
	prioritaet?: string
}

interface RawInterval {
	ab: string
	bis: string
	preis?: { betrag?: number } | null
	bestpreis?: boolean
	teilpreis?: boolean
	verbindungen?: RawConnection[]
}

interface RawCondition {
	anzeigeUeberschrift?: string
	textKurz?: string
	textLang?: string
}

interface RawMoney {
	betrag?: number
	waehrung?: string
}

interface RawReservationFee {
	angebotsTyp?: string
	buchbarkeit?: string
	angebotAbgelaufen?: boolean
	preis?: RawMoney | null
}

interface RawSeatOffer {
	reservierungVerfuegbar?: boolean
	verbindungAusreserviert?: boolean
	angebot?: RawReservationFee | null
}

interface RawReservationDirection {
	sitzplatzAngebote?: RawSeatOffer[]
	fahrtAngebote?: Array<{ buchbarkeit?: string, angebotAbgelaufen?: boolean }>
}

interface RawOffer {
	name?: string
	klasse?: string
	preis?: RawMoney | null
	teilpreis?: boolean
	konditionsAnzeigen?: RawCondition[]
	hinfahrt?: RawReservationDirection
	buchbarkeit?: string
	angebotAbgelaufen?: boolean
}

interface RawLoad {
	klasse?: string
	stufe?: number
}

/** A planned time and, once the train is running, DB's prognosis for it. */
interface RawTime {
	sollzeit?: string
	echtzeit?: string
}

/**
 * A typed realtime note. `value` is DB's own German sentence, which is better
 * than anything reconstructed from the key - "NJ 40490 faehrt abweichend von
 * Nuernberg Hbf ab Gleis 6." reads better than a platform pair.
 */
interface RawNote {
	key?: string
	value?: string
}

interface RawHalt {
	id?: string
	extId?: string
	name?: string
	gleis?: string
	ezGleis?: string
	abfahrt?: RawTime
	ankunft?: RawTime
}

interface RawAttribute {
	kategorie?: string
	key?: string
	value?: string
}

interface RawSection {
	startHalt?: { name?: string, extId?: string, gleis?: string, abfahrt?: RawTime }
	zielHalt?: { name?: string, extId?: string, gleis?: string, ankunft?: RawTime }
	verkehrsmittel?: { name?: string, nummer?: string, produktGattung?: string, kategorie?: string, richtung?: string, zugattribute?: RawAttribute[] }
	halte?: RawHalt[]
	auslastungsmeldungen?: RawLoad[]
	himMeldungen?: RawMessage[]
	priorisierteMeldungen?: RawMessage[]
	/** Realtime notes for this leg - the delay reason lives here. */
	risNotizen?: RawNote[]
	/** DB's verdict on whether the change AFTER this section stays on one platform. */
	samePlatform?: boolean
	originCancelled?: boolean
	destinationCancelled?: boolean
}

interface RawJourney {
	ctxRecon?: string
	umstiegsAnzahl?: number
	verbindungsDauerInSeconds?: number
	verbindungsAbschnitte?: RawSection[]
	auslastungsmeldungen?: RawLoad[]
	himMeldungen?: RawMessage[]
	priorisierteMeldungen?: RawMessage[]
	/** Journey-wide realtime notes, e.g. a platform change. */
	risNotizen?: RawNote[]
	/** DB's own severity for the whole journey, present only when something is up. */
	ereignisZusammenfassung?: { prioritaet?: string } | null
	hasTeilpreis?: boolean
	serviceDays?: Array<{ planningPeriodEnd?: string, regular?: string, irregular?: string }>
	reiseAngebote?: RawOffer[]
	/** Present on the fahrplan endpoint, absent on tagesbestpreis. */
	angebotsPreis?: { betrag?: number } | null
}

interface RawConnection {
	abPreis?: { betrag?: number } | null
	/** The class this price was quoted for, DB's own answer to what we asked. */
	klasse?: string
	/**
	 * The day endpoint's partial-fare flag lives HERE, beside the price, and
	 * the journey inside carries no `hasTeilpreis` at all (measured 2026-09-02,
	 * Coburg -> Berlin Suedkreuz: an ICE plus FlixTrain leg at "ab 30,99").
	 */
	teilpreis?: boolean
	verbindung?: RawJourney
}

const jsonHeaders = (): Record<string, string> => ({
	Accept: 'application/json',
	'Accept-Language': 'de',
	'Content-Type': 'application/json; charset=UTF-8',
})

// bahn.de sends the short location identifier, without the volatile "@p=<ts>"
// and "@i=<id>" markers the locations endpoints append. int.bahn.de appends both
// together as a suffix; the Vendo nearby endpoint appends "@i=" WITHOUT "@p=", so
// the two markers are stripped independently rather than as a fixed pair - the
// old anchored "@p=..@i=..@$" regex left the Vendo "@i=" in place, which then did
// not match the id int.bahn.de expects in a fare request (measured 2026-08-12).
export const toShortLid = (id: string): string =>
	id.replace(/@p=\d+/g, '').replace(/@i=[^@]*/g, '')

/**
 * Onboard facilities worth showing. DB sends a long, partly duplicated list of
 * `zugattribute`; only the categories a traveller actually decides on are kept,
 * and each is reduced to a short label so a row of them stays readable.
 */
const AMENITY_LABELS: Record<string, string> = {
	BORDBISTRO: 'Bordbistro',
	BORDRESTAURANT: 'Bordrestaurant',
	FAHRRADMITNAHME: 'Fahrrad',
	BARRIEREFREI: 'Barrierefrei',
	SPRINTER: 'Sprinter',
}

const amenitiesOf = (attributes: RawAttribute[] | undefined): string[] => {
	if (!attributes) return []
	const labels: string[] = []
	for (const attribute of attributes) {
		const label = AMENITY_LABELS[attribute.kategorie ?? '']
		if (label && labels.indexOf(label) === -1) labels.push(label)
	}
	return labels
}

const operatorOf = (attributes: RawAttribute[] | undefined): string | null =>
	attributes?.find(attribute => attribute.kategorie === 'BEF\u00d6RDERER')?.value?.trim() || null

const firstClassUnavailable = (attributes: RawAttribute[] | undefined): boolean =>
	attributes?.some(attribute =>
		(attribute.key === 'K2' || attribute.key === 'J2') &&
		/nur 2\. klasse/i.test(attribute.value ?? '')) ?? false

const occupancyOf = (loads: RawLoad[] | undefined): Occupancy | null => {
	if (!loads?.length) return null
	let first = 0
	let second = 0
	for (const load of loads) {
		const level = typeof load.stufe === 'number' ? load.stufe : 0
		if (load.klasse === 'KLASSE_1') first = Math.max(first, level)
		if (load.klasse === 'KLASSE_2') second = Math.max(second, level)
	}
	return first === 0 && second === 0 ? null : { first, second }
}

const PRIORITIES: Record<string, Notice['priority']> = {
	HOCH: 'HOCH',
	MITTEL: 'MITTEL',
	NIEDRIG: 'NIEDRIG',
}

const collectNotices = (...groups: Array<RawMessage[] | undefined>): Notice[] => {
	const seen: Record<string, true> = {}
	const notices: Notice[] = []
	for (const group of groups) {
		for (const message of group ?? []) {
			const text = (message.text ?? message.textLang ?? '').trim()
			if (!text || seen[text]) continue
			seen[text] = true
			notices.push({ text, priority: PRIORITIES[message.prioritaet ?? ''] ?? 'NIEDRIG' })
		}
	}
	const rank = { HOCH: 0, MITTEL: 1, NIEDRIG: 2 }
	return notices.sort((a, b) => rank[a.priority] - rank[b.priority])
}

/**
 * DB's prognosis for one time, or null when it has none.
 *
 * Null is load-bearing: a train that has not started carries no `echtzeit` at
 * all, and reporting that as zero minutes would render "on time" for every
 * connection in a calendar built weeks ahead.
 */
const realtimeOf = (time: RawTime | undefined): Realtime | null => {
	const planned = time?.sollzeit
	const actual = time?.echtzeit
	if (!planned || !actual) return null
	const delta = new Date(actual).getTime() - new Date(planned).getTime()
	if (Number.isNaN(delta)) return null
	return { actual, delayMinutes: Math.round(delta / 60000) }
}

/** DB's realtime sentences, reshaped so they join the ordinary notice list. */
const notesAsMessages = (notes: RawNote[] | undefined): RawMessage[] =>
	(notes ?? []).map(note => ({ text: note.value }))

const lastOf = <T>(items: T[] | undefined): T | undefined =>
	items && items.length > 0 ? items[items.length - 1] : undefined

const parseLeg = (section: RawSection): Leg => ({
	line: section.verkehrsmittel?.name ?? 'Fu\u00dfweg',
	product: section.verkehrsmittel?.produktGattung ?? 'WALK',
	category: section.verkehrsmittel?.kategorie ?? null,
	number: section.verkehrsmittel?.nummer ?? null,
	from: section.startHalt?.name ?? '',
	to: section.zielHalt?.name ?? '',
	fromExtId: section.startHalt?.extId ?? null,
	toExtId: section.zielHalt?.extId ?? null,
	// startHalt carries no handle; the stop list does, and its ends are this
	// leg's ends - the same pair the platform fields below are read from.
	fromUic: uicFromLid(section.halte?.[0]?.id ?? ''),
	toUic: uicFromLid(lastOf(section.halte)?.id ?? ''),
	departure: section.startHalt?.abfahrt?.sollzeit ?? '',
	arrival: section.zielHalt?.ankunft?.sollzeit ?? '',
	fromPlatform: section.startHalt?.gleis ?? section.halte?.[0]?.gleis ?? null,
	toPlatform: section.zielHalt?.gleis ?? lastOf(section.halte)?.gleis ?? null,
	// ezGleis only ever appears on the stop list, never on startHalt/zielHalt.
	fromPlatformActual: section.halte?.[0]?.ezGleis ?? null,
	toPlatformActual: lastOf(section.halte)?.ezGleis ?? null,
	departureRealtime: realtimeOf(section.startHalt?.abfahrt),
	arrivalRealtime: realtimeOf(section.zielHalt?.ankunft),
	samePlatformAfter: section.samePlatform === true,
	direction: section.verkehrsmittel?.richtung ?? null,
	amenities: amenitiesOf(section.verkehrsmittel?.zugattribute),
	operator: operatorOf(section.verkehrsmittel?.zugattribute),
	firstClassUnavailable: firstClassUnavailable(section.verkehrsmittel?.zugattribute),
	occupancy: occupancyOf(section.auslastungsmeldungen),
	cancelled: section.originCancelled === true || section.destinationCancelled === true,
})

const parseJourney = (
	journey: RawJourney | undefined,
	price: number | null,
	firstClass: boolean,
	/** The caller's own evidence that `price` covers only part of the route. */
	partial = false,
): Connection | null => {
	const sections = journey?.verbindungsAbschnitte
	if (!sections?.length) return null
	const departure = sections[0].startHalt?.abfahrt?.sollzeit
	const arrival = sections[sections.length - 1].zielHalt?.ankunft?.sollzeit
	if (!departure || !arrival) return null

	const durationSeconds = journey?.verbindungsDauerInSeconds
	const durationMs = typeof durationSeconds === 'number'
		? durationSeconds * 1000
		: new Date(arrival).getTime() - new Date(departure).getTime()

	const legs = sections.map(parseLeg)

	return {
		departure,
		arrival,
		durationMs,
		// umstiegsAnzahl is authoritative; leg count includes walking sections.
		changes: journey?.umstiegsAnzahl ?? Math.max(0, sections.length - 1),
		price,
		firstClass,
		refreshToken: journey?.ctxRecon,
		occupancy: occupancyOf(journey?.auslastungsmeldungen),
		departureRealtime: realtimeOf(sections[0].startHalt?.abfahrt),
		arrivalRealtime: realtimeOf(sections[sections.length - 1].zielHalt?.ankunft),
		disruption: PRIORITIES[journey?.ereignisZusammenfassung?.prioritaet ?? ''] ?? null,
		notices: collectNotices(
			journey?.himMeldungen,
			journey?.priorisierteMeldungen,
			// Realtime notes at journey and leg level only. The same list exists
			// per stop, where it carries boarding rules like "Haelt nur zum
			// Einsteigen" - true, but one line per stop drowns the disruption.
			notesAsMessages(journey?.risNotizen),
			...sections.map(section => section.himMeldungen),
			...sections.map(section => section.priorisierteMeldungen),
			...sections.map(section => notesAsMessages(section.risNotizen)),
		),
		hasPartialPrice: partial || journey?.hasTeilpreis === true,
		cancelled: legs.some(leg => leg.cancelled),
		lastBookableDay: journey?.serviceDays?.[0]?.planningPeriodEnd,
		// `irregular` names the exact days; `regular` only ever said "nicht
		// taeglich", which tells a traveller nothing they can act on.
		runsOn: journey?.serviceDays?.[0]?.irregular ?? journey?.serviceDays?.[0]?.regular ?? null,
		stopovers: sections.flatMap(section => (section.halte ?? []).map(halt => ({
			id: halt.id ?? '',
			extId: halt.extId ?? '',
			name: halt.name ?? '',
			departure: halt.abfahrt?.sollzeit ?? null,
			arrival: halt.ankunft?.sollzeit ?? null,
		}))),
		legs,
	}
}

const messagesOf = (raw: RawMessage[] | undefined): string[] => {
	const texts: string[] = []
	for (const message of raw ?? []) {
		const text = (message.textLang ?? message.text ?? '').trim()
		if (text && texts.indexOf(text) === -1) texts.push(text)
	}
	return texts
}

/** API discount code and the class the card was bought for. */
const BAHNCARD_CODES: Record<BahnCard, { art: string, klasse: 'KLASSE_1' | 'KLASSE_2' }> = {
	BC25_2: { art: 'BAHNCARD25', klasse: 'KLASSE_2' },
	BC25_1: { art: 'BAHNCARD25', klasse: 'KLASSE_1' },
	BC50_2: { art: 'BAHNCARD50', klasse: 'KLASSE_2' },
	BC50_1: { art: 'BAHNCARD50', klasse: 'KLASSE_1' },
	BCB25_2: { art: 'BAHNCARDBUSINESS25', klasse: 'KLASSE_2' },
	BCB25_1: { art: 'BAHNCARDBUSINESS25', klasse: 'KLASSE_1' },
	BCB50_2: { art: 'BAHNCARDBUSINESS50', klasse: 'KLASSE_2' },
	BCB50_1: { art: 'BAHNCARDBUSINESS50', klasse: 'KLASSE_1' },
}

interface RequestTraveller {
	typ: string
	ermaessigungen: Array<{ art: string, klasse: string }>
	alter: string[]
	anzahl: number
}

/**
 * Collapses one entry per person into DB's grouped `reisende` shape.
 *
 * bahn.de groups identical travellers with an `anzahl` count, and the API
 * prices a group of two adults as exactly twice one adult - so the grouping is
 * a faithful encoding, not an approximation.
 */
export const groupTravellers = (travellers: Traveller[]): RequestTraveller[] => {
	const order: string[] = []
	const groups: Record<string, RequestTraveller> = {}
	for (const traveller of travellers) {
		const key = `${traveller.type}|${traveller.bahncard ?? ''}`
		if (!groups[key]) {
			const card = traveller.bahncard ? BAHNCARD_CODES[traveller.bahncard] : null
			groups[key] = {
				typ: traveller.type === 'KIND' ? 'FAMILIENKIND' : traveller.type,
				ermaessigungen: [card
					? { art: card.art, klasse: card.klasse }
					: { art: 'KEINE_ERMAESSIGUNG', klasse: 'KLASSENLOS' }],
				alter: [],
				anzahl: 0,
			}
			order.push(key)
		}
		groups[key].anzahl++
	}
	return order.map(key => groups[key])
}

export interface FareRequestExtras {
	/**
	 * Price only the part a Deutschlandticket does not already cover. Verified
	 * to work on the journeys endpoint only - tagesbestpreis answers an empty
	 * interval list plus an explanatory message.
	 */
	deutschlandTicketOwned?: boolean
}

/** Options for `journeysAt`: request extras plus today's later pages. */
export type JourneyRequestExtras = FareRequestExtras & LaterPages

/** Shared request body for both fare endpoints, so they cannot drift apart. */
export const fareRequestBody = (
	from: string,
	to: string,
	isoDateTime: string,
	options: FareOptions,
	extras: FareRequestExtras = {},
): string => {
	const travelClass = options.firstClass ? 'KLASSE_1' : 'KLASSE_2'
	const products: ProductKey[] = options.products.length ? options.products : ['ICE']

	const body: Record<string, unknown> = {
		abfahrtsHalt: from,
		anfrageZeitpunkt: isoDateTime,
		ankunftsHalt: to,
		ankunftSuche: options.arriveBy ? 'ANKUNFT' : 'ABFAHRT',
		klasse: travelClass,
		produktgattungen: products,
		reisende: groupTravellers(options.travellers),
		schnelleVerbindungen: true,
		autonomeReservierungOnly: false,
		bikeCarriage: options.bikeCarriage,
		reservierungsKontingenteVorhanden: false,
		nurDeutschlandTicketVerbindungen: options.deutschlandTicketOnly,
		deutschlandTicketVorhanden: extras.deutschlandTicketOwned === true,
	}

	// Only sent when set: DB treats an absent key as "no constraint", and
	// sending an explicit null is not the same thing. An empty `zwischenhalte`
	// array in particular must never be sent - bahn.de's own mapper returns
	// undefined for an empty via list.
	if (options.maxTransfers !== null) body.maxUmstiege = options.maxTransfers
	if (options.minTransferMinutes !== null) body.minUmstiegszeit = options.minTransferMinutes
	if (options.via.length > 0) {
		body.zwischenhalte = options.via.map(stop => (stop.dwellMinutes !== null
			? { id: stop.id, aufenthaltsdauer: stop.dwellMinutes }
			: { id: stop.id }))
	}

	return JSON.stringify(body)
}

export interface DbApi {
	locations (query: string, opt?: { limit?: number }): Promise<Station[]>
	bestPriceForDay (from: string, to: string, isoDay: string, options: FareOptions): Promise<DayFares>
	/**
	 * Priced journeys departing around a specific time. Needed for split
	 * ticketing: tagesbestpreis returns a whole-day minimum, which may belong to
	 * a different train than the one being split. Also the only endpoint that
	 * honours `deutschlandTicketOwned`.
	 */
	journeysAt (
		from: string,
		to: string,
		isoDateTime: string,
		options: FareOptions,
		extras?: JourneyRequestExtras,
	): Promise<Connection[]>
	/**
	 * Every purchasable fare for one exact connection. The journeys endpoint
	 * always returns `reiseAngebote: []`; recon is the only source of the fare
	 * names, their conditions, and DB's own BahnCard saving figure.
	 */
	fareLadder (refreshToken: string, isoDateTime: string, options: FareOptions): Promise<FareOffer[]>
	/** DB's live fee for reserving this exact selected connection, when bookable. */
	reservationPrice? (connection: Connection, options: FareOptions): Promise<number | null>
	/** Resolve the exact connection carried by a DB Navigator share. */
	journeyFromShare (sharedText: string, options: FareOptions): Promise<Connection | null>
}

const RECON_ENDPOINT = `${DB_ORIGIN}/web/api/angebote/recon`
const SHARED_JOURNEY_ENDPOINT = `${DB_ORIGIN}/web/api/angebote/verbindung`

const reconRequestBody = (refreshToken: string, isoDateTime: string, options: FareOptions): string =>
	JSON.stringify({
		ctxRecon: refreshToken,
		klasse: options.firstClass ? 'KLASSE_1' : 'KLASSE_2',
		reisende: groupTravellers(options.travellers),
		anfrageZeitpunkt: isoDateTime,
		reservierungsKontingenteVorhanden: false,
		deutschlandTicketVorhanden: false,
		nurDeutschlandTicketVerbindungen: false,
		autonomeReservierungOnly: false,
	})

const reservationRequestBody = (connection: Connection, options: FareOptions): string | null => {
	if (!connection.refreshToken) return null
	return JSON.stringify({
		ctxRecon: connection.refreshToken,
		klasse: options.firstClass ? 'KLASSE_1' : 'KLASSE_2',
		// The provider comparison is explicitly per seat. Sending the search
		// party here would compare DB's group total with one provider seat.
		reisende: groupTravellers([{ type: 'ERWACHSENER', bahncard: null }]),
		anfrageZeitpunkt: connection.departure,
		reservierungsKontingenteVorhanden: true,
		deutschlandTicketVorhanden: false,
		nurDeutschlandTicketVerbindungen: false,
		autonomeReservierungOnly: true,
	})
}

/** BahnCard products DB advertises next to the ticket fares. */
const isBahnCardProduct = (name: string): boolean => /bahncard/i.test(name)

const BAHNCARD_SAVING = /([\d.]+),(\d{2})\s*(?:€|EUR)\s*Ersparnis/i

/**
 * DB's own words for "this first-class fare is an upgrade, not a ticket".
 *
 * Measured against int.bahn.de on 2026-08-18, one day, four tariff areas. Each
 * upgrade fare states the requirement in `konditionsAnzeigen[].textKurz`, and
 * none of the full fares on the same connections did:
 *
 *   NRW      NRWupgrade1.KlasseFahrt      "Gültig nur mit einem Fahrausweis der 2. Klasse"
 *   Bayern   1.Klasse-Übergang Nahverkehr "Vorliegen eines 2.Klasse Tickets nötig"
 *   BW       bwEINFACH, Übergang 1. Kl.   "Vorliegen eines 2.Klasse Tickets nötig"
 *   Nds/HB   Einfache Fahrt Übergang      "Vorliegen eines 2.Klasse Tickets nötig"
 */
const NEEDS_SECOND_CLASS = /(nur mit einem fahrausweis der 2\.\s*klasse|vorliegen eines 2\.\s*klasse)/i

/**
 * The same four fares carry it in their NAME as well, and no full fare in the
 * measured set did - "Super Sparpreis", "Sparpreis", "Flexpreis", "Normalpreis",
 * "bwEINFACH", "Einfache Fahrt", "Baden-Württemberg-Ticket", "Bayern-Ticket
 * Nacht". Kept beside the condition rather than instead of it: a tariff area
 * that words its condition differently would otherwise be priced as a full
 * first-class ticket, which is the failure this exists to stop.
 */
const UPGRADE_NAME = /(upgrade|übergang)/i
const ACCEPTS_DEUTSCHLAND_TICKET = /gültig(?:\s+nur)?\s+mit\s+(?:einem\s+)?deutschland-?ticket/i
const REJECTS_DEUTSCHLAND_TICKET = /(?:nicht\s+gültig|ausgeschlossen|kein(?:e[msrn]?)?)\s+[^.]{0,40}deutschland-?ticket/i

const parseOffer = (offer: RawOffer): FareOffer | null => {
	const price = offer.preis?.betrag
	if (typeof price !== 'number' || !offer.name) return null
	const conditions: string[] = []
	let bahncardSaving: number | null = null
	let acceptsDeutschlandTicketAsBase = false
	for (const condition of offer.konditionsAnzeigen ?? []) {
		const fullText = [condition.textKurz, condition.textLang, condition.anzeigeUeberschrift]
			.filter((text): text is string => typeof text === 'string')
			.join(' ')
		if (ACCEPTS_DEUTSCHLAND_TICKET.test(fullText) && !REJECTS_DEUTSCHLAND_TICKET.test(fullText)) {
			acceptsDeutschlandTicketAsBase = true
		}
		const text = (condition.textKurz ?? condition.anzeigeUeberschrift ?? '').trim()
		if (!text) continue
		if (conditions.indexOf(text) === -1) conditions.push(text)
		const match = BAHNCARD_SAVING.exec(text)
		if (match) bahncardSaving = Number(`${match[1].replace('.', '')}.${match[2]}`)
	}
	const firstClass = offer.klasse === 'KLASSE_1'
	return {
		name: offer.name,
		firstClass,
		price,
		conditions,
		partial: offer.teilpreis === true,
		// Only ever asked of a first-class fare: second class has nothing to
		// upgrade from, and "Übergang" in a second-class name means a tariff
		// boundary rather than a class change.
		requiresSecondClassTicket: firstClass && (
			conditions.some(text => NEEDS_SECOND_CLASS.test(text)) || UPGRADE_NAME.test(offer.name)
		),
		acceptsDeutschlandTicketAsBase,
		bahncardSaving,
		isBahnCardOffer: isBahnCardProduct(offer.name),
	}
}

const sameScheduledMinute = (left: string | undefined, right: string): boolean =>
	typeof left === 'string' && left.slice(0, 16) === right.slice(0, 16)

/**
 * The recon answered for exactly the chosen journey: every train, in order.
 *
 * DB sells one reservation per direction whatever the number of trains and
 * prices it on the whole journey, so the fee is read for the whole journey -
 * the RE feeder before the ICE included (2026-09-06). Requiring a single
 * section threw the reference away on every connection with a change.
 */
const exactReservationJourney = (raw: RawJourney, connection: Connection): boolean => {
	if (raw.hasTeilpreis !== false) return false
	const expected = connection.legs.filter(leg => leg.product !== 'WALK')
	const actual = (raw.verbindungsAbschnitte ?? []).filter(section =>
		section.verkehrsmittel?.produktGattung !== 'WALK')
	if (expected.length === 0 || expected.length !== actual.length) return false
	return expected.every((train, index) => {
		const section = actual[index]
		return section.verkehrsmittel?.kategorie === train.category &&
			section.verkehrsmittel?.nummer === train.number &&
			section.startHalt?.extId === train.fromExtId &&
			section.zielHalt?.extId === train.toExtId &&
			sameScheduledMinute(section.startHalt?.abfahrt?.sollzeit, train.departure) &&
			sameScheduledMinute(section.zielHalt?.ankunft?.sollzeit, train.arrival)
	})
}

const reservationFee = (raw: RawJourney, connection: Connection, firstClass: boolean): number | null => {
	if (!exactReservationJourney(raw, connection)) return null
	const expectedClass = firstClass ? 'KLASSE_1' : 'KLASSE_2'
	const prices: number[] = []
	for (const offer of raw.reiseAngebote ?? []) {
		if (offer.klasse !== expectedClass || offer.preis?.waehrung !== 'EUR' ||
			typeof offer.preis.betrag !== 'number') continue
		for (const seat of offer.hinfahrt?.sitzplatzAngebote ?? []) {
			const fee = seat.angebot
			if (seat.reservierungVerfuegbar !== true || seat.verbindungAusreserviert === true ||
				fee?.angebotsTyp !== 'RESERVIERUNGSENTGELT' || fee.buchbarkeit !== 'BUCHBAR' ||
				fee.angebotAbgelaufen === true || fee.preis?.waehrung !== 'EUR' ||
				typeof fee.preis.betrag !== 'number' || fee.preis.betrag <= 0 ||
				Math.abs(fee.preis.betrag - offer.preis.betrag) > 0.001) continue
			prices.push(fee.preis.betrag)
		}
	}
	const unique = [...new Set(prices)]
	return unique.length === 1 ? unique[0] : null
}

export const createDbApi = ({ transport, meter, retries = 3, onBlocked, rejectionsMayHideBlock = false }: {
	transport: Transport
	meter?: Meter
	retries?: number
	/**
	 * Clears a block DB's bot manager has stored on this device, returning
	 * whether anything was cleared. Injected rather than imported because this
	 * module also runs in the Background Runner, whose engine ships no plugins
	 * and would die on the import - see `db-cookies.ts` for what it does.
	 */
	onBlocked?: () => Promise<boolean>
	/**
	 * The Background Runner's Android fetch rejects every HTTP error status with
	 * nothing but the URL ("KOTLIN FETCH ERROR: FileNotFoundException"), so an
	 * OPS_BLOCKED 403 never reaches the check below and the Vendo fallback never
	 * ran: on a blocked network every alert day failed (Pixel 7a, 2026-09-18).
	 * With this set, a rejection other than a deadline counts as a block.
	 */
	rejectionsMayHideBlock?: boolean
}): DbApi => {
	const callOnce = async (url: string, method = 'GET', body: string | null = null): Promise<unknown> => {
		const startedAt = Date.now()
		let response
		try {
			response = await transport({ url, method, headers: jsonHeaders(), body })
		} catch (error) {
			if (meter) meter.failed++
			if (rejectionsMayHideBlock && !(error instanceof Error && error.name === 'RequestTimeoutError')) {
				throw new BlockedError()
			}
			throw error
		}
		if (meter) {
			if (response.status === 429) meter.rateLimited++
			meter.record(Date.now() - startedAt)
		}
		if (response.status === 429) throw new RateLimitError(response.status)
		// The Android edge response changed from the JSON OPS_BLOCKED body to a
		// plain 403. These public offer endpoints have no authorization contract,
		// so a 403 is the same client verdict and must reach the Vendo fallback.
		if (response.status === 403 || response.status === 452) throw new BlockedError()
		if (response.status !== 200 && response.status !== 201) {
			throw new Error(`${url} -> HTTP ${response.status}: ${response.body.slice(0, 160)}`)
		}
		try {
			return JSON.parse(response.body)
		} catch {
			throw new Error(`${url} -> unparseable response (${response.body.length} bytes)`)
		}
	}

	/*
	 * A block earns exactly one retry, and only once something was cleared.
	 * DB's verdict rides in a cookie this device stores for up to a year, so the
	 * first request after a cleared jar is the one that can answer differently;
	 * a second attempt against the same jar would only re-ask a settled question.
	 * The retry is deliberately outside the 429 loop below - it is not a rate
	 * limit and must not consume an attempt or lengthen that backoff.
	 */
	const callOnceUnblocking = async (url: string, method?: string, body?: string | null): Promise<unknown> => {
		try {
			return await callOnce(url, method, body)
		} catch (error) {
			if (!(error instanceof Error) || error.name !== 'BlockedError') throw error
			if (!onBlocked || !(await onBlocked())) throw error
			return await callOnce(url, method, body)
		}
	}

	// Covers one-off calls such as locations(), which do not go through runPool.
	const call = async (url: string, method?: string, body?: string | null): Promise<unknown> => {
		for (let attempt = 0; ; attempt++) {
			try {
				return await callOnceUnblocking(url, method, body)
			} catch (error) {
				const isRateLimit = error instanceof Error && error.name === 'RateLimitError'
				if (!isRateLimit || attempt >= retries) throw error
				await new Promise(resolve => setTimeout(resolve, 800 * (2 ** attempt)))
			}
		}
	}

	const webApi: DbApi = {
		async locations (query, { limit = 6 } = {}) {
			// Hand-built rather than URLSearchParams: this module is also loaded
			// in the Background Runner, whose JS engine ships only a small subset
			// of Web APIs.
			const params = `suchbegriff=${encodeURIComponent(query)}&typ=ALL&limit=${encodeURIComponent(String(limit))}`
			const results = await call(`${LOCATIONS_ENDPOINT}?${params}`)
			// A bot check can answer 200 with something else; that is a failure,
			// not "no station", so the caller can try the other backend.
			if (!Array.isArray(results)) throw new Error(`${LOCATIONS_ENDPOINT} -> no station list`)
			return (results as RawLocation[]).map(result => ({
				id: toShortLid(result.id),
				extId: result.extId,
				name: result.name,
				lat: result.lat,
				lon: result.lon,
				products: result.products,
				// Read before toShortLid removes the marker it lives in.
				...(uicFromLid(result.id) ? { uic: uicFromLid(result.id)! } : {}),
			}))
		},

		async bestPriceForDay (from, to, isoDay, options) {
			const body = fareRequestBody(from, to, `${isoDay}T00:00:00`, options)
			const data = await call(BESTPRICE_ENDPOINT, 'POST', body) as {
				intervalle?: RawInterval[]
				nachrichten?: RawMessage[]
			}
			const intervals = (data.intervalle ?? []).map(interval => ({
				from: interval.ab,
				to: interval.bis,
				price: typeof interval.preis?.betrag === 'number' ? interval.preis.betrag : null,
				isBest: interval.bestpreis === true,
				partial: interval.teilpreis === true,
				connections: (interval.verbindungen ?? [])
					.map(raw => parseJourney(
						raw.verbindung,
						typeof raw.abPreis?.betrag === 'number' ? raw.abPreis.betrag : null,
						// DB's own answer where it gives one, the query otherwise. The
						// flag travels with the connection because a first-class row can
						// end up chosen inside a second-class search - and the booking
						// link then has to open the class the fare was quoted for.
						raw.klasse ? raw.klasse === 'KLASSE_1' : options.firstClass,
						raw.teilpreis === true,
					))
					.filter((connection): connection is Connection => connection !== null),
			}))
			// The LATEST planning end of the day, never the last connection's:
			// `planningPeriodEnd` belongs to one service, and a regional train
			// on a construction timetable ends its period weeks before the ICE
			// beside it. Taken as the sales horizon, that day locked both date
			// controls of the form (user report, Samsung, 2026-09-08).
			let lastBookableDay: string | null = null
			for (const interval of intervals) {
				for (const connection of interval.connections) {
					const end = connection.lastBookableDay
					if (end && (lastBookableDay === null || end > lastBookableDay)) lastBookableDay = end
				}
			}
			return { isoDay, messages: messagesOf(data.nachrichten), intervals, lastBookableDay }
		},

		async journeysAt (from, to, isoDateTime, options, extras) {
			const body = fareRequestBody(from, to, isoDateTime, options, extras)
			return followLaterPages(isoDateTime, async later => {
				const data = await call(JOURNEYS_ENDPOINT, 'POST', later === null
					? body
					: JSON.stringify({ ...JSON.parse(body), pagingReference: later })) as {
					verbindungen?: RawJourney[]
					verbindungReference?: { later?: string }
				}
				return {
					connections: (data.verbindungen ?? [])
						.map(journey => parseJourney(
							journey,
							typeof journey.angebotsPreis?.betrag === 'number' ? journey.angebotsPreis.betrag : null,
							options.firstClass,
						))
						.filter((connection): connection is Connection => connection !== null),
					later: data.verbindungReference?.later ?? null,
				}
			}, extras)
		},

		async fareLadder (refreshToken, isoDateTime, options) {
			const body = reconRequestBody(refreshToken, isoDateTime, options)
			const data = await call(RECON_ENDPOINT, 'POST', body) as { verbindungen?: RawJourney[] }
			const offers = (data.verbindungen ?? [])
				.flatMap(journey => (journey.reiseAngebote ?? []).map((raw, index, all): FareOffer | null => {
					const offer = parseOffer(raw)
					if (!offer) return null
					const card = all[index + 1]
					if (!offer.isBahnCardOffer && offer.bahncardSaving !== null) {
						offer.bahncardRequirement = card?.name && isBahnCardProduct(card.name) && card.klasse === raw.klasse
							? card.name.replace(/^Probe\s+/i, '')
							: requestedBahnCardLabel(options, offer.firstClass)
					}
					const unavailable = (value: { buchbarkeit?: string, angebotAbgelaufen?: boolean }): boolean =>
						value.angebotAbgelaufen === true ||
						(typeof value.buchbarkeit === 'string' && value.buchbarkeit !== 'BUCHBAR')
					return { ...offer, regionalEvidence: {
						itinerary: fareQuoteItinerary(parseJourney(journey, null, options.firstClass)),
						conditions: (raw.konditionsAnzeigen ?? []).map(condition => ({
							shortText: condition.textKurz ?? condition.anzeigeUeberschrift ?? '',
							longText: condition.textLang ?? '',
							type: condition.anzeigeUeberschrift ?? '',
						})),
						currency: raw.preis?.waehrung ?? null,
						partyKey: JSON.stringify(options.travellers),
						coverageKnown: typeof raw.teilpreis === 'boolean',
						classKnown: raw.klasse === 'KLASSE_1' || raw.klasse === 'KLASSE_2',
						explicitlyUnavailable: unavailable(raw) ||
							(raw.hinfahrt?.fahrtAngebote ?? []).some(unavailable),
					} }
				}))
				.filter((offer): offer is FareOffer => offer !== null)

			// DB repeats the same fare once per traveller group and once per
			// upsell context, so identical (name, class, price) rows collapse.
			const seen: Record<string, true> = {}
			return offers.filter(offer => {
				const key = `${offer.name}|${offer.firstClass}|${offer.price}|` +
					JSON.stringify([offer.regionalEvidence?.itinerary, offer.regionalEvidence?.explicitlyUnavailable])
				if (seen[key]) return false
				seen[key] = true
				return true
			})
		},

		async reservationPrice (connection, options) {
			const body = reservationRequestBody(connection, options)
			if (!body) return null
			const data = await call(RECON_ENDPOINT, 'POST', body) as { verbindungen?: RawJourney[] }
			const prices = (data.verbindungen ?? [])
				.map(journey => reservationFee(journey, connection, options.firstClass))
				.filter((price): price is number => price !== null)
			const unique = [...new Set(prices)]
			return unique.length === 1 ? unique[0] : null
		},

		async journeyFromShare (sharedText, options) {
			const id = sharedJourneyId(sharedText)
			if (!id) return null
			const shared = await call(`${SHARED_JOURNEY_ENDPOINT}/${id}`) as {
				hinfahrtRecon?: string
				hinfahrtDatum?: string
			}
			if (!shared.hinfahrtRecon || !shared.hinfahrtDatum) return null

			const data = await call(
				RECON_ENDPOINT,
				'POST',
				reconRequestBody(shared.hinfahrtRecon, shared.hinfahrtDatum, options),
			) as { verbindungen?: RawJourney[] }
			for (const journey of data.verbindungen ?? []) {
				const parsed = parseJourney(
					journey,
					typeof journey.angebotsPreis?.betrag === 'number' ? journey.angebotsPreis.betrag : null,
					options.firstClass,
				)
				if (parsed) return parsed
			}
			return null
		},
	}

	const vendoApi = createVendoFareApi({ transport, meter, retries })
	let useVendo = false
	const withVendoFallback = async <T>(web: () => Promise<T>, vendo: () => Promise<T>): Promise<T> => {
		if (useVendo) return await vendo()
		try {
			return await web()
		} catch (error) {
			if (!(error instanceof Error) || error.name !== 'BlockedError') throw error
			// The cookie recovery above already retried the web host once. Switching
			// API families here is therefore a fallback, not another blind retry.
			useVendo = true
			return await vendo()
		}
	}

	const api: DbApi = {
		// A station lookup is the one request with no page to fall back on: when it
		// fails, the field shows no list at all and the form then asks for a pick
		// from a list nobody saw (report, 2026-09-21). So any failure, not only a
		// block, gets one try on the other backend before the field gives up.
		locations: async (query, options) => {
			try {
				return await withVendoFallback(
					() => webApi.locations(query, options),
					() => vendoApi.locations(query, options),
				)
			} catch (error) {
				if (error instanceof Error && error.name === 'RateLimitError') throw error
				return useVendo
					? await webApi.locations(query, options)
					: await vendoApi.locations(query, options)
			}
		},
		bestPriceForDay: (from, to, isoDay, options) => withVendoFallback(
			() => webApi.bestPriceForDay(from, to, isoDay, options),
			() => vendoApi.bestPriceForDay(from, to, isoDay, options),
		),
		journeysAt: (from, to, isoDateTime, options, extras) => withVendoFallback(
			() => webApi.journeysAt(from, to, isoDateTime, options, extras),
			() => vendoApi.journeysAt(from, to, isoDateTime, options, extras),
		),
		fareLadder: (refreshToken, isoDateTime, options) => withVendoFallback(
			() => webApi.fareLadder(refreshToken, isoDateTime, options),
			() => vendoApi.fareLadder(refreshToken, isoDateTime, options),
		),
		reservationPrice: (connection, options) => withVendoFallback(
			() => webApi.reservationPrice?.(connection, options) ?? Promise.resolve(null),
			() => vendoApi.reservationPrice?.(connection, options) ?? Promise.resolve(null),
		),
		journeyFromShare: (sharedText, options) => withVendoFallback(
			() => webApi.journeyFromShare(sharedText, options),
			() => vendoApi.journeyFromShare(sharedText, options),
		),
	}
	const requestFareLadder = api.fareLadder
	shareFareLadderCache(api, transport)
	api.fareLadder = (token, at, options) => cachedFareLadder(api, token, at, options, requestFareLadder)
	return api
}
