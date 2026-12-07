import type { DbApi } from './db-api.js'
import {
	canConfirmDeutschlandTicketCoverage, canRetainDeutschlandTicketCoverage, deutschlandTicketCanCover,
	samePhysicalConnection,
} from './dticket-coverage.js'
import { holdsTicket } from './dticket-party.js'
import { isFlixLeg } from './flix-db-fares.js'
import { requestedBahnCardLabel } from './fare-bahncard.js'
import { uniqueDirectFlixTrip } from './flix-train-match.js'
import type { FlixTicketQuote } from './flix-ticket-quote.js'
import { transferMinutes } from './filters-format.js'
import type { OperatorProvider } from './operators.js'
import { matchesJourney } from './regional-ticket-recommendations-fit.js'
import { connectionShopLink } from './shop-link.js'
import { sellerExplicitInstant } from './seller-request.js'
import { wallClock } from './journey-plan-change.js'
import { invalidateFareLadder } from './first-class-fares.js'
import type { RequestPool } from './throttle.js'
import { fareQuoteItinerary, type Connection, type FareOffer, type FareOptions, type Leg, type Station, type Traveller } from './types.js'

export interface FlixBookingInput {
	api: DbApi
	pool: RequestPool
	connection: Connection
	origin: Station
	destination: Station
	options: FareOptions
	provider?: OperatorProvider
	refresh?: boolean
}

export interface SelectedTicket {
	from: string
	to: string
	departure: string
	name: string
	price: number
	href: string | null
	conditions: string[]
	coveredHolders?: number
}

export interface IndependentFare {
	flix: SelectedTicket
	db: SelectedTicket | null
	flixFirst: boolean
	changeMinutes: number | null
	price: number
}

export interface FlixBooking {
	quoted: FlixTicketQuote | null
	independent: IndependentFare | null
}

const endStation = (leg: Leg, atStart: boolean): Station | null => {
	const extId = atStart ? leg.fromExtId : leg.toExtId
	const name = atStart ? leg.from : leg.to
	return extId && name ? { id: `A=1@L=${extId}@`, extId, name } : null
}

// Flix resolves a city from coordinates. Keep exact stop matching for the actual train.
const locatedStation = async (input: FlixBookingInput, stop: Station): Promise<Station | undefined> => {
	const known = [input.origin, input.destination].find(s =>
		(s.extId === stop.extId || s.name === stop.name) && s.lat !== undefined && s.lon !== undefined)
	if (known) return known
	const matches = await input.pool.run(() => input.api.locations(stop.name))
	return matches.find(s => s.extId === stop.extId && s.lat !== undefined && s.lon !== undefined)
}

const flixTicket = async (input: FlixBookingInput, leg: Leg): Promise<SelectedTicket | null> => {
	const { provider, options } = input
	const start = endStation(leg, true)
	const end = endStation(leg, false)
	if (!provider || provider.id !== 'flix' || !start || !end || provider.blocks(options)) return null
	const [from, to] = await Promise.all([locatedStation(input, start), locatedStation(input, end)])
	const route = from && to && provider.serves(from, to)
	if (!route) return null
	const day = wallClock(leg.departure).slice(0, 10)
	const trips = input.refresh && provider.refreshDay
		? await provider.refreshDay(route, day, options) : await provider.day(route, day, options)
	const trip = uniqueDirectFlixTrip(leg, trips)
	if (!trip) return null
	const link = provider.bookingLink(route, day, options, trip)
	if (!link.href || !Number.isFinite(trip.price) || trip.price < 0) return null
	return { from: leg.from, to: leg.to, departure: trip.departure, name: leg.line,
		price: trip.price, href: link.href, conditions: [] }
}

const confirmedFare = (candidate: Connection, offer: FareOffer, options: FareOptions): boolean => {
	const proof = offer.regionalEvidence
	return !!proof && proof.currency === 'EUR' && proof.partyKey === JSON.stringify(options.travellers)
		&& proof.coverageKnown && proof.classKnown && !proof.explicitlyUnavailable && matchesJourney(candidate, offer)
		&& offer.firstClass === options.firstClass && !offer.partial && !offer.isBahnCardOffer
		&& (offer.bahncardSaving === null || (options.travellers.some(traveller => traveller.bahncard) &&
			offer.bahncardRequirement === requestedBahnCardLabel(options, options.firstClass)))
		&& !offer.requiresSecondClassTicket && Number.isFinite(offer.price) && offer.price >= 0
}

const supportedTicketHolder = (traveller: Traveller): boolean => traveller.type === 'ERWACHSENER' && holdsTicket(traveller)

const sameCoveredMovement = (expected: Connection, row: Connection): boolean => {
	if (!samePhysicalConnection(expected, row)) return false
	const rail = row.legs.filter(leg => leg.product !== 'WALK')
	return expected.legs.every((leg, index) => {
		const actual = rail[index]
		return !!actual && !!leg.fromExtId && !!leg.toExtId &&
			leg.fromExtId === actual.fromExtId && leg.toExtId === actual.toExtId &&
			(leg.number ? leg.number === actual.number : Boolean(leg.line) && leg.line === actual.line)
	})
}

const coveredHoldersFor = async (
	{ api, pool }: FlixBookingInput, expected: Connection, start: Station, end: Station, options: FareOptions,
): Promise<number> => {
	const holders = options.travellers.filter(supportedTicketHolder)
	if (holders.length === 0 || options.firstClass || !canRetainDeutschlandTicketCoverage(expected) ||
		!deutschlandTicketCanCover(options.products, start.id, end.id)) return 0
	const rows = await pool.run(() => api.journeysAt(start.id, end.id, wallClock(expected.departure), {
		...options, travellers: holders, deutschlandTicketOnly: true,
	})).catch(() => [])
	const exact = rows.filter(row => sameCoveredMovement(expected, row))
	return exact.length > 0 && exact.every(row =>
		!row.cancelled && row.firstClass === false && canConfirmDeutschlandTicketCoverage(row, expected))
		? holders.length : 0
}

const dbTicket = async (input: FlixBookingInput, legs: Leg[]): Promise<SelectedTicket | null> => {
	const first = legs[0]
	const last = legs[legs.length - 1]
	const start = endStation(first, true)
	const end = endStation(last, false)
	if (!start || !end) return null
	const departure = sellerExplicitInstant(first.departure)
	if (!departure) return null
	const expected = {
		...input.connection, legs, changes: legs.length - 1, departure: first.departure, arrival: last.arrival,
	}
	const wholeParty = { ...input.options, arriveBy: false, via: [] }
	const coveredHolders = await coveredHoldersFor(input, expected, start, end, wholeParty)
	const options = coveredHolders > 0
		? { ...wholeParty, travellers: wholeParty.travellers.filter(traveller => !supportedTicketHolder(traveller)) }
		: wholeParty
	const route = { from: start.name, to: end.name, departure }
	if (options.travellers.length === 0 && coveredHolders > 0) {
		return { ...route, name: 'Deutschlandticket', price: 0, href: null, conditions: [], coveredHolders }
	}
	const movement = JSON.stringify(fareQuoteItinerary(expected))
	const rows = await input.pool.run(() => input.api.journeysAt(start.id, end.id, wallClock(first.departure), options))
	const match = rows.find(row => !row.cancelled && !row.hasPartialPrice && row.refreshToken
		&& JSON.stringify(fareQuoteItinerary(row)) === movement)
	if (!match?.refreshToken) return null
	const token = match.refreshToken
	if (input.refresh) invalidateFareLadder(input.api, token, first.departure, options)
	const fares = await input.pool.run(() => input.api.fareLadder(token, first.departure, options))
	const best = fares.filter(f => confirmedFare(match, f, options)).sort((a, b) => a.price - b.price)[0]
	if (!best) return null
	return { ...route, name: best.name, price: best.price, conditions: best.conditions,
		href: connectionShopLink(start, end, departure, options, { direct: legs.length === 1 }),
		...(coveredHolders > 0 && { coveredHolders }) }
}

const independentFare = async (input: FlixBookingInput): Promise<IndependentFare | null> => {
	const { connection, options, provider } = input
	if (!provider || provider.blocks(options) || connection.cancelled || options.bikeCarriage || options.deutschlandTicketOnly) return null
	const legs = connection.legs.filter(leg => leg.product !== 'WALK')
	const flix = legs.filter(isFlixLeg)
	if (flix.length !== 1) return null
	const rail = flix[0]
	const flixFirst = rail === legs[0]
	if (!flixFirst && rail !== legs.at(-1)) return null
	// An off-station access/egress or a walking transfer cannot disappear from the ticket breakdown.
	if (connection.legs[0] !== legs[0] || connection.legs.at(-1) !== legs.at(-1)) return null
	const dbLegs = legs.filter(leg => leg !== rail)
	const before = flixFirst ? rail : dbLegs.at(-1)
	const after = flixFirst ? dbLegs[0] : rail
	const changeMinutes = before && after ? transferMinutes(before.arrival, after.departure) : null
	if (dbLegs.length && (!before?.toExtId || before.toExtId !== after?.fromExtId || changeMinutes === null)) return null
	const [flixPart, db] = await Promise.all([flixTicket(input, rail), dbLegs.length ? dbTicket(input, dbLegs) : null])
	if (!flixPart || (dbLegs.length && !db)) return null
	return { flix: flixPart, db, flixFirst, changeMinutes, price: (Math.round(flixPart.price * 100) + Math.round((db?.price ?? 0) * 100)) / 100 }
}

export const loadFlixBooking = async (input: FlixBookingInput): Promise<FlixBooking> => {
	const { refreshToken, departure } = input.connection
	const readQuote = input.api.flixTicketQuote
	const [quoted, independent] = await Promise.all([
		readQuote && refreshToken
			? input.pool.run(() => readQuote(refreshToken, departure, input.options, input.connection)).catch(() => null)
			: null,
		independentFare(input).catch(() => null),
	])
	return { quoted, independent }
}
