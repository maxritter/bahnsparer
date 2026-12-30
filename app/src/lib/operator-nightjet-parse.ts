import type { NightjetTrainRecord } from './operator-nightjet-stations.generated.js'
import { NIGHTJET_ID, type NightjetRoute } from './operator-nightjet-stations.js'
import type { OperatorTrip } from './operators.js'
import type { SellerItinerary } from './seller-match.js'

export const NIGHTJET_NAME = '\u00d6BB Nightjet'
const EURONIGHT_NAME = 'EuroNight'

type AccommodationKey = 'se' | 'le' | 'be'

interface RawTierOffer {
	name?: unknown
	price?: unknown
}

interface RawDayOffer {
	departure?: unknown
	arrival?: unknown
	bestOffers?: Partial<Record<AccommodationKey, RawTierOffer>> | null
}

interface SelectedTier {
	key: AccommodationKey
	label: string
	price: number
	tariff: string
}

const TIERS: ReadonlyArray<{ key: AccommodationKey, label: string }> = [
	{ key: 'se', label: 'Sitzwagen' },
	{ key: 'le', label: 'Liegewagen' },
	{ key: 'be', label: 'Schlafwagen' },
]

const lastSundayUtcDay = (year: number, monthIndex: number): number => {
	const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0))
	return lastDay.getUTCDate() - lastDay.getUTCDay()
}

/**
 * Epoch ms of 00:00 local Europe/Vienna time on `isoDay`, or null for an invalid date.
 *
 * Nightjet's `/destinations/offers/.../{time}?forward=true` skips departures
 * earlier than `{time}`. Passing UTC midnight during CEST (+02:00) corresponds
 * to 02:00 local time and skips after-midnight intermediate stops (e.g. Bonn at
 * 00:15 on NJ 403), so Europe/Vienna midnight is required.
 */
export const viennaMidnightMs = (isoDay: string): number | null => {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay)
	if (!match) {
		return null
	}
	const year = Number(match[1])
	const month = Number(match[2])
	const day = Number(match[3])
	const utcMidnight = Date.UTC(year, month - 1, day)
	const check = new Date(utcMidnight)
	if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
		return null
	}
	// EU DST in Europe/Vienna: 00:00 local time is CEST (+02:00) from the Monday
	// after the last Sunday of March through the last Sunday of October.
	const marchSwitch = Date.UTC(year, 2, lastSundayUtcDay(year, 2))
	const octoberSwitch = Date.UTC(year, 9, lastSundayUtcDay(year, 9))
	const offsetHours = utcMidnight > marchSwitch && utcMidnight <= octoberSwitch ? 2 : 1
	return utcMidnight - offsetHours * 3600_000
}

const shortTariffLabel = (rawName: unknown): string => {
	if (typeof rawName !== 'string') {
		return ''
	}
	const lower = rawName.toLowerCase()
	if (lower.includes('komfort')) {
		return 'Komfortticket'
	}
	if (lower.includes('sparschiene')) {
		return 'Sparschiene'
	}
	if (lower.includes('standard')) {
		return 'Standardticket'
	}
	return ''
}

const positivePrice = (value: unknown): value is number =>
	typeof value === 'number' && Number.isFinite(value) && value > 0

const cheapestTier = (
	bestOffers: RawDayOffer['bestOffers'],
): SelectedTier | null => {
	if (typeof bestOffers !== 'object' || bestOffers === null) {
		return null
	}
	let best: SelectedTier | null = null
	for (const tier of TIERS) {
		const raw = bestOffers[tier.key]
		if (!raw || !positivePrice(raw.price)) {
			continue
		}
		const price = Number(raw.price.toFixed(2))
		if (best === null || price < best.price) {
			best = {
				key: tier.key,
				label: tier.label,
				price,
				tariff: shortTariffLabel(raw.name),
			}
		}
	}
	return best
}

const validInstant = (value: unknown): value is string =>
	typeof value === 'string' && Number.isFinite(Date.parse(value))

const itineraryFor = (
	route: NightjetRoute,
	train: NightjetTrainRecord,
	departure: string,
	arrival: string,
): SellerItinerary => {
	const [trainCategory, trainNumber] = train.trainNumber.trim().split(/\s+/)
	return {
		legs: [{
			mode: 'rail',
			origin: {
				identifiers: [`eva:${route.from.id}`, `db:${route.from.id}`, `nightjet:${route.from.id}`],
				displayName: route.origin.name,
			},
			destination: {
				identifiers: [`eva:${route.to.id}`, `db:${route.to.id}`, `nightjet:${route.to.id}`],
				displayName: route.destination.name,
			},
			departure,
			arrival,
			trainCategory: trainCategory ?? 'NJ',
			trainNumber: trainNumber ?? null,
		}],
	}
}

const formatClassName = (trainNumber: string, tier: SelectedTier): string =>
	tier.tariff
		? `${trainNumber} \u00b7 ${tier.label} (${tier.tariff})`
		: `${trainNumber} \u00b7 ${tier.label}`

const tripFromOffer = (
	raw: RawDayOffer,
	train: NightjetTrainRecord,
	route: NightjetRoute,
	isoDay: string,
): OperatorTrip | null => {
	if (!validInstant(raw.departure) || !validInstant(raw.arrival)) {
		return null
	}
	// `?forward=true` jumps to the next running day when a train does not run
	// on `isoDay`. Drop any departure on another calendar day so it never leaks
	// onto the requested day.
	if (raw.departure.slice(0, 10) !== isoDay) {
		return null
	}
	const durationMs = Date.parse(raw.arrival) - Date.parse(raw.departure)
	if (durationMs <= 0) {
		return null
	}
	const tier = cheapestTier(raw.bestOffers)
	if (!tier) {
		return null
	}
	return {
		id: `${train.trainNumber.replaceAll(/\s+/g, '-')}-${raw.departure}-${tier.key}`,
		providerId: NIGHTJET_ID,
		operator: train.partner ? EURONIGHT_NAME : NIGHTJET_NAME,
		departure: raw.departure,
		arrival: raw.arrival,
		durationMs,
		price: tier.price,
		changes: 0,
		departureStation: route.origin.name,
		arrivalStation: route.destination.name,
		departureStopId: route.from.id,
		arrivalStopId: route.to.id,
		className: formatClassName(train.trainNumber, tier),
		itinerary: itineraryFor(route, train, raw.departure, raw.arrival),
	}
}

/** Parse one `/destinations/offers/...` JSON body strictly into same-day bookable trips. */
export const parseNightjetOffers = (
	body: string,
	train: NightjetTrainRecord,
	route: NightjetRoute,
	isoDay: string,
): OperatorTrip[] => {
	let parsed: unknown
	try {
		parsed = JSON.parse(body) as unknown
	} catch {
		throw new Error(`${NIGHTJET_NAME} -> invalid JSON`)
	}
	if (!Array.isArray(parsed)) {
		throw new TypeError(`${NIGHTJET_NAME} -> invalid response`)
	}
	const trips: OperatorTrip[] = []
	for (const item of parsed) {
		if (typeof item !== 'object' || item === null) {
			continue
		}
		const trip = tripFromOffer(item as RawDayOffer, train, route, isoDay)
		if (trip) {
			trips.push(trip)
		}
	}
	return trips
}

const isBetterWing = (candidate: OperatorTrip, current: OperatorTrip): boolean => {
	if (candidate.price !== current.price) {
		return candidate.price < current.price
	}
	const candidateOwn = candidate.operator === NIGHTJET_NAME ? 0 : 1
	const currentOwn = current.operator === NIGHTJET_NAME ? 0 : 1
	if (candidateOwn !== currentOwn) {
		return candidateOwn < currentOwn
	}
	return candidate.id.localeCompare(current.id, 'en') < 0
}

/**
 * Deduplicate coupled Nightjet/EuroNight train wings that share the exact same
 * physical departure and arrival times (e.g. NJ 491 + NJ 40491 on Hamburg -> Nuernberg).
 */
export const deduplicateNightjetTrips = (trips: readonly OperatorTrip[]): OperatorTrip[] => {
	const bySlot = new Map<string, OperatorTrip>()
	for (const trip of trips) {
		const key = `${Date.parse(trip.departure)}|${Date.parse(trip.arrival)}`
		const existing = bySlot.get(key)
		if (!existing || isBetterWing(trip, existing)) {
			bySlot.set(key, trip)
		}
	}
	return [...bySlot.values()].sort((left, right) =>
		(left.price - right.price) || (left.durationMs - right.durationMs))
}
