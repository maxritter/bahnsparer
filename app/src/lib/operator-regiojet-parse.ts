import type { RegioJetStationRecord } from './operator-regiojet-stations.generated.js'
import type { OperatorRoute, OperatorTrip } from './operators.js'

export const REGIOJET_ID = 'regiojet'

export interface RegioJetRoute extends OperatorRoute {
	from: RegioJetStationRecord
	to: RegioJetStationRecord
}

export interface RawRoute {
	id?: string | number
	departureStationId?: number
	arrivalStationId?: number
	departureTime?: string
	arrivalTime?: string
	freeSeatsCount?: number
	priceFrom?: number
	vehicleTypes?: string[]
	transfersCount?: number
	bookable?: boolean
}

export interface RawPriceClass {
	seatClassKey?: string
	price?: number
	freeSeatsCount?: number
	bookable?: boolean
	tariffs?: unknown[]
}

export interface CheckedRoute extends RawRoute {
	departureTime: string
	arrivalTime: string
	priceFrom: number
}

export interface DetailQuote {
	price: number
	className?: string
	seatIncluded: boolean
}

export interface BuildTripParams {
	id: string
	item: CheckedRoute
	route: RegioJetRoute
	price: number
	className?: string
	seatIncluded: boolean
}

type BookablePriceClass = RawPriceClass & { seatClassKey: string, price: number }

const BUSINESS_CLASS_KEYS = new Set(['C2', 'TRAIN_BUSINESS'])
const COUCHETTE_PREFIX = 'TRAIN_COUCHETTE_'
const BUSINESS_CLASS_LABEL = 'Business'
const COUCHETTE_LABEL = 'Liegewagen'

const validInstant = (value: unknown): value is string =>
	typeof value === 'string' && Number.isFinite(Date.parse(value))

export const rawId = (item: RawRoute): string =>
	typeof item.id === 'string' || typeof item.id === 'number' ? String(item.id) : ''

const singleTrain = (vehicleTypes: unknown): boolean =>
	Array.isArray(vehicleTypes) && vehicleTypes.length === 1 && vehicleTypes[0] === 'TRAIN'

const servesStations = (item: RawRoute, route: RegioJetRoute): boolean =>
	item.departureStationId === Number(route.from.id) && item.arrivalStationId === Number(route.to.id)

const directTrain = (item: RawRoute): boolean =>
	item.transfersCount === 0 && singleTrain(item.vehicleTypes)

const hasEnoughSeats = (count: unknown, partySize: number): boolean =>
	typeof count === 'number' && Number.isFinite(count) && count >= partySize && count > 0

const positivePrice = (value: unknown): value is number =>
	typeof value === 'number' && Number.isFinite(value) && value > 0

const departsOnDay = (item: RawRoute, isoDay: string): boolean =>
	validInstant(item.departureTime) && validInstant(item.arrivalTime) &&
	item.departureTime.slice(0, 10) === isoDay

export const matchesRoute = (item: RawRoute, route: RegioJetRoute): boolean =>
	servesStations(item, route) && directTrain(item)

export const bookableOnDay = (item: RawRoute, isoDay: string, partySize: number): item is CheckedRoute =>
	item.bookable !== false &&
	hasEnoughSeats(item.freeSeatsCount, partySize) &&
	positivePrice(item.priceFrom) &&
	departsOnDay(item, isoDay)

export const isOvernight = (departure: string, arrival: string): boolean =>
	departure.slice(0, 10) !== arrival.slice(0, 10)

export const buildTrip = ({
	id, item, route, price, className, seatIncluded,
}: BuildTripParams): OperatorTrip | null => {
	const durationMs = Date.parse(item.arrivalTime) - Date.parse(item.departureTime)
	if (durationMs <= 0) {
		return null
	}
	return {
		id,
		providerId: REGIOJET_ID,
		operator: 'RegioJet',
		departure: item.departureTime,
		arrival: item.arrivalTime,
		durationMs,
		price: Number(price.toFixed(2)),
		changes: 0,
		departureStation: route.from.name,
		arrivalStation: route.to.name,
		departureStopId: route.from.id,
		arrivalStopId: route.to.id,
		...(className ? { className } : {}),
		...(seatIncluded ? { seatIncluded: true } : {}),
	}
}

export const routesFrom = (body: string): RawRoute[] => {
	let parsed: { routes?: RawRoute[] }
	try {
		parsed = JSON.parse(body) as { routes?: RawRoute[] }
	} catch {
		throw new Error('RegioJet -> invalid JSON')
	}
	if (!Array.isArray(parsed.routes)) {
		throw new TypeError('RegioJet -> invalid response')
	}
	return parsed.routes
}

export const priceClassesFrom = (body: string): RawPriceClass[] => {
	let parsed: { priceClasses?: unknown }
	try {
		parsed = JSON.parse(body) as { priceClasses?: unknown }
	} catch {
		throw new Error('RegioJet -> invalid JSON')
	}
	if (!Array.isArray(parsed.priceClasses)) {
		throw new TypeError('RegioJet -> invalid detail response')
	}
	return parsed.priceClasses as RawPriceClass[]
}

const hasSeatClassKey = (entry: RawPriceClass): entry is RawPriceClass & { seatClassKey: string } =>
	typeof entry.seatClassKey === 'string' && entry.seatClassKey.length > 0

const hasBookableInventory = (entry: RawPriceClass, partySize: number): entry is RawPriceClass & { price: number } =>
	entry.bookable === true &&
	hasEnoughSeats(entry.freeSeatsCount, partySize) &&
	positivePrice(entry.price)

const matchesPartyTariffs = (entry: RawPriceClass, partySize: number): boolean =>
	!Array.isArray(entry.tariffs) || entry.tariffs.length === partySize

const isBookableClass = (entry: RawPriceClass, partySize: number): entry is BookablePriceClass =>
	hasSeatClassKey(entry) &&
	hasBookableInventory(entry, partySize) &&
	matchesPartyTariffs(entry, partySize)

const cheapestPriceClass = (
	classes: ReadonlyArray<BookablePriceClass>,
): { price: number, seatClassKey: string } | null => {
	let best: { price: number, seatClassKey: string } | null = null
	for (const entry of classes) {
		if (best === null || entry.price < best.price) {
			best = { price: entry.price, seatClassKey: entry.seatClassKey }
		}
	}
	return best
}

const isWomenOnlyClass = (key: string): boolean => /FOR_WOMEN/i.test(key)
const isCouchetteClass = (key: string): boolean => key.startsWith(COUCHETTE_PREFIX)
const isBusinessClass = (key: string): boolean => BUSINESS_CLASS_KEYS.has(key)

export const selectDetailQuote = (
	priceClasses: readonly RawPriceClass[],
	firstClass: boolean,
	partySize: number,
): DetailQuote | null => {
	const available = priceClasses.filter(entry => isBookableClass(entry, partySize))
	if (firstClass) {
		const business = cheapestPriceClass(available.filter(entry => isBusinessClass(entry.seatClassKey)))
		return business ? { price: business.price, className: BUSINESS_CLASS_LABEL, seatIncluded: true } : null
	}
	const seats = available.filter(entry =>
		!isBusinessClass(entry.seatClassKey) &&
		!isCouchetteClass(entry.seatClassKey) &&
		!isWomenOnlyClass(entry.seatClassKey))
	const cheapestSeat = cheapestPriceClass(seats)
	if (cheapestSeat) {
		return { price: cheapestSeat.price, seatIncluded: true }
	}
	const couchettes = available.filter(entry =>
		isCouchetteClass(entry.seatClassKey) && !isWomenOnlyClass(entry.seatClassKey))
	const cheapestCouchette = cheapestPriceClass(couchettes)
	return cheapestCouchette ? { price: cheapestCouchette.price, className: COUCHETTE_LABEL, seatIncluded: false } : null
}
