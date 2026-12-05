import { addDays, berlinOffsetMs } from './calendar.js'
import { berlinWallClock } from './shop-link.js'
import { fareQuoteItinerary, type Connection, type FareOffer, type FareOptions } from './types.js'
import { regionalTicketProduct, type RegionalTicketProduct } from './regional-ticket-catalog.js'

export interface RegionalTicketRequest {
	direction: 'outbound' | 'inbound'
	connection: Connection
	options: FareOptions
	offers: FareOffer[]
}
export interface RegionalTicketOption {
	product: RegionalTicketProduct
	price: number
	firstClass: boolean
	validFrom: number
	validUntil: number
	directions: Array<'outbound' | 'inbound'>
	partyKey: string
}
export interface RegionalTicketResult {
	kind: 'none' | 'ready' | 'unknown'
	offers: RegionalTicketOption[]
}

const scheduledInstant = (value: string): number => {
	// Unzoned web-API times are German wall-clock times, not the device timezone.
	const local = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value)
	if (local) return validDay(local[1]) && validClock(local[2], local[3]) && Number(local[4] ?? 0) < 60
		? wallInstant(local[1], Number(local[2]), Number(local[3])) + Number(local[4] ?? 0) * 1000 : Number.NaN
	return new Date(value).getTime()
}
const sameInstant = (a: string, b: string): boolean => Number.isFinite(scheduledInstant(a)) &&
	Number.isFinite(scheduledInstant(b)) && scheduledInstant(a) === scheduledInstant(b)

/** Compare the actual provider response, never just the request token or endpoints. */
const matchesJourney = (connection: Connection, offer: FareOffer): boolean => {
	const actual = offer.regionalEvidence?.itinerary
	const expected = fareQuoteItinerary(connection)
	if (!actual || !expected || actual.legs.length === 0 || actual.legs.length !== expected.legs.length ||
		!sameInstant(actual.departure, expected.departure) || !sameInstant(actual.arrival, expected.arrival)) return false
	return actual.legs.every((leg, i) => {
		const chosen = expected.legs[i]
		return Boolean(leg.fromExtId && leg.toExtId) && leg.fromExtId === chosen.fromExtId &&
			leg.toExtId === chosen.toExtId && leg.product === chosen.product && leg.line === chosen.line &&
			leg.category === chosen.category && leg.number === chosen.number &&
			sameInstant(leg.departure, chosen.departure) && sameInstant(leg.arrival, chosen.arrival)
	})
}

const centralIc = (connection: Connection): boolean => connection.legs.filter(l => l.product !== 'WALK')
	.every(leg => ['REGIONAL', 'SBAHN'].includes(leg.product) ||
		(leg.product === 'EC_IC' && ['IC', 'EC'].includes(leg.category ?? '') &&
			((leg.from === 'Erfurt Hbf' && leg.to === 'Gera Hbf') ||
				(leg.from === 'Gera Hbf' && leg.to === 'Erfurt Hbf'))))

/** Cheap eligibility gate only; the quote still has to prove every movement. */
export const canCheckRegionalTickets = (connection: Connection): boolean => {
	const legs = connection.legs.filter(leg => leg.product !== 'WALK')
	return legs.length > 0 && !connection.cancelled &&
		(legs.every(leg => ['REGIONAL', 'SBAHN', 'BUS', 'UBAHN', 'TRAM'].includes(leg.product)) || centralIc(connection))
}

const partyFits = (product: RegionalTicketProduct, options: FareOptions): boolean => {
	if (options.bikeCarriage || options.travellers.length === 0) return false
	let adults = 0, children = 0, infants = 0, dogs = 0
	for (const t of options.travellers) {
		if (typeof t.age === 'number' && (!Number.isFinite(t.age) || t.age < 0)) return false
		if (t.type === 'KIND') {
			if (t.age !== undefined && (t.age < 6 || t.age > 14)) return false
			children++
		} else if (t.type === 'KLEINKIND') {
			if (t.age !== undefined && t.age >= 6) return false
			infants++
		} else if (t.type === 'HUND') dogs++
		else if (['ERWACHSENER', 'SENIOR', 'JUGENDLICHER'].includes(t.type)) adults++
		else return false
	}
	if (product.party === 'single') return adults + children === 1
	if (product.party === 'nrw') return adults + children >= 1 && adults + children <= 5
	if (product.party === 'hessen') return infants <= 3 && adults + children >= 1 && adults + children <= 5
	const paid = adults + dogs + Math.max(0, children - (adults > 0 ? 3 : 0))
	return paid >= 1 && paid <= 5
}

/** German wall-clock boundaries, with the app's existing DST rules. */
const wallInstant = (day: string, hours: number, minutes = 0): number => {
	const wall = new Date(`${day}T${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:00Z`).getTime()
	let instant = wall - berlinOffsetMs(new Date(wall))
	instant = wall - berlinOffsetMs(new Date(instant))
	return instant
}
const MONTHS: Record<string, string> = {
	jan: '01', januar: '01', feb: '02', februar: '02', m\u00e4r: '03', m\u00e4rz: '03', mrz: '03',
	apr: '04', april: '04', mai: '05', jun: '06', juni: '06', jul: '07', juli: '07',
	aug: '08', august: '08', sep: '09', sept: '09', september: '09', okt: '10', oktober: '10',
	nov: '11', november: '11', dez: '12', dezember: '12',
}
const datedText = (text: string): string => text.toLowerCase().replace(
	/(\d{1,2})\.\s*([a-z\u00e4]+)\.?\s+(\d{4})/g,
	(all, day: string, month: string, year: string) => MONTHS[month]
		? `${day.padStart(2, '0')}.${MONTHS[month]}.${year}` : all,
)
const validDay = (day: string): boolean => {
	const date = new Date(`${day}T12:00:00Z`)
	return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day
}
const validClock = (hours: string, minutes: string): boolean => Number(hours) < 24 && Number(minutes) < 60
const isoDay = (day: string, month: string, year: string): string => `${year}-${month}-${day}`
const providerText = (offer: FareOffer): string => datedText(
	(offer.regionalEvidence?.conditions ?? []).map(c => `${c.shortText} ${c.longText}`).join(' '),
)

const validity = (product: RegionalTicketProduct, offer: FareOffer): [number, number] | null => {
	const text = providerText(offer)
	// The dated provider range wins over generic weekday/holiday assumptions.
	const range = /(?:am|vom)\s+(\d{2})\.(\d{2})\.(\d{4}).{0,30}?(?:ab|von)\s+(\d{1,2}):(\d{2})\s*(?:-|\u2013|bis)\s*(\d{1,2}):(\d{2})/.exec(text)
	if (range) {
		const day = isoDay(range[1], range[2], range[3])
		if (!validDay(day)) return null
		const startHour = Number(range[4]), endHour = Number(range[6])
		if (startHour > 23 || endHour > 23 || Number(range[5]) > 59 || Number(range[7]) > 59) return null
		const startMinute = startHour * 60 + Number(range[5])
		const endMinute = endHour * 60 + Number(range[7])
		const untilDay = /folgetag|n\u00e4chsten tag/.test(text) || endMinute <= startMinute ? addDays(day, 1) : day
		return [wallInstant(day, startHour, Number(range[5])), wallInstant(untilDay, endHour, Number(range[7]))]
	}
	const start = /(?:g\u00fcltig\s+)?ab\s+(\d{2})\.(\d{2})\.(\d{4}),?\s*(\d{1,2}):(\d{2})/.exec(text)
	const end = /(?:g\u00fcltig\s+)?bis\s+(\d{2})\.(\d{2})\.(\d{4}),?\s*(\d{1,2}):(\d{2})/.exec(text)
	if (start && (!validDay(isoDay(start[1], start[2], start[3])) || !validClock(start[4], start[5]))) return null
	if (end && (!validDay(isoDay(end[1], end[2], end[3])) || !validClock(end[4], end[5]))) return null
	if (start && end) return [wallInstant(isoDay(start[1], start[2], start[3]), Number(start[4]), Number(start[5])),
		wallInstant(isoDay(end[1], end[2], end[3]), Number(end[4]), Number(end[5])) + 60_000]
	if (product.time === 'rolling') return start
		? [wallInstant(isoDay(start[1], start[2], start[3]), Number(start[4]), Number(start[5])),
			wallInstant(isoDay(start[1], start[2], start[3]), Number(start[4]), Number(start[5])) + 24 * 3600_000]
		: null
	// A dated validity sentence is required even when the rule is a fixed daily window.
	const date = /(?:am|ab|vom)\s*:?\s*(\d{2})\.(\d{2})\.(\d{4})/.exec(text)
	if (!date || /ab sofort/.test(text)) return null
	const day = isoDay(date[1], date[2], date[3])
	if (!validDay(day)) return null
	const weekday = new Date(`${day}T12:00:00Z`).getUTCDay()
	if (product.time === 'night' || product.time === 'bayern-night') {
		// Bayern's 06/07 boundary has holiday exceptions: without an explicit range do not guess.
		return product.time === 'night' ? [wallInstant(day, 18), wallInstant(addDays(day, 1), 7)] : null
	}
	const from = product.time === 'all-day' || weekday === 0 || weekday === 6 || /ganzt\u00e4gig|ab 0(?:0)?[: ]/.test(text) ? 0 : 9
	return [wallInstant(day, from), wallInstant(addDays(day, 1), product.time === 'hessen' ? 5 : 3)]
}

const trafficFits = (product: RegionalTicketProduct, connection: Connection, offer: FareOffer): boolean => {
	const legs = connection.legs.filter(leg => leg.product !== 'WALK')
	if (legs.some(leg => leg.product === 'ICE')) return false
	if (legs.some(leg => leg.product === 'EC_IC')) return product.traffic === 'central' && centralIc(connection)
	if (legs.every(leg => ['REGIONAL', 'SBAHN'].includes(leg.product))) return true
	// Broader local transit needs the provider's actual inclusion condition as well.
	return product.traffic === 'transit' && /inkl\.?\s*verbundnutzung|verkehrsverbund|hamburg ab/.test(providerText(offer)) &&
		legs.every(leg => ['REGIONAL', 'SBAHN', 'BUS', 'UBAHN', 'TRAM'].includes(leg.product))
}

export const regionalTicketOptions = (requests: RegionalTicketRequest[]): RegionalTicketResult => {
	const accepted: RegionalTicketOption[] = []
	let unknown = false
	for (const request of requests) {
		const { connection, options } = request
		for (const offer of request.offers) {
			const product = regionalTicketProduct(offer.name, connection.departure.slice(0, 10))
			if (!product) continue
			const evidence = offer.regionalEvidence
			const window = validity(product, offer)
			const firstClass = connection.firstClass ?? options.firstClass
			if (!canCheckRegionalTickets(connection) || !evidence || evidence.currency !== 'EUR' ||
				evidence.coverageKnown !== true || evidence.classKnown !== true ||
				evidence.explicitlyUnavailable || !Number.isFinite(offer.price) || offer.price <= 0 || offer.partial ||
				offer.requiresSecondClassTicket || offer.isBahnCardOffer || offer.bahncardSaving !== null || offer.firstClass !== firstClass ||
				(firstClass && !product.firstClassPurchaseUrl) || evidence.partyKey !== JSON.stringify(options.travellers) ||
				!matchesJourney(connection, offer) || !trafficFits(product, connection, offer) || !partyFits(product, options) || !window) {
				unknown = true
				continue
			}
			const [validFrom, validUntil] = window
			if (!Number.isFinite(validFrom) || !Number.isFinite(validUntil) || validFrom >= validUntil ||
				scheduledInstant(connection.departure) < validFrom || scheduledInstant(connection.arrival) > validUntil) {
				unknown = true
				continue
			}
			const candidate: RegionalTicketOption = {
				product, price: offer.price, firstClass, validFrom, validUntil,
				directions: [request.direction], partyKey: evidence.partyKey,
			}
			const shared = accepted.find(option => option.product.id === product.id && option.firstClass === firstClass &&
				option.price === candidate.price && option.partyKey === candidate.partyKey &&
				option.validFrom === validFrom && option.validUntil === validUntil)
			if (shared) {
				if (!shared.directions.includes(request.direction)) shared.directions.push(request.direction)
			} else accepted.push(candidate)
		}
	}
	accepted.sort((a, b) => a.price - b.price || a.product.name.localeCompare(b.product.name))
	return { kind: accepted.length ? 'ready' : unknown ? 'unknown' : 'none', offers: accepted }
}

export const regionalTicketValidityLabel = (option: RegionalTicketOption): string => {
	const start = berlinWallClock(new Date(option.validFrom).toISOString())
	const end = berlinWallClock(new Date(option.validUntil).toISOString())
	return `${start.slice(8, 10)}.${start.slice(5, 7)}. ${start.slice(11, 16)} \u2013 ${end.slice(8, 10)}.${end.slice(5, 7)}. ${end.slice(11, 16)}`
}
