import { addDays } from './calendar.js'
import { resolveProviderStation } from './operator-route.js'
import {
	GOVOLTA_CONNECTIONS, GOVOLTA_STATIONS, type GoVoltaStationRecord,
} from './operator-govolta-stations.js'
import type {
	OperatorBlocker, OperatorBookingLink, OperatorProvider, OperatorRoute, OperatorTrip,
} from './operators.js'
import type { FareOptions, Station, Transport } from './types.js'

export const GOVOLTA_ID = 'govolta'

const GOVOLTA_ORIGIN = 'https://govolta.nl'
const HORIZON_SPAN_DAYS = 59
const MAX_PASSENGERS = 9
const CACHE_TTL_MS = 5 * 60_000
const MAX_CACHE_ENTRIES = 64

type GoVoltaServiceClass = 'economy' | 'comfort'

interface GoVoltaRoute extends OperatorRoute {
	from: GoVoltaStationRecord
	to: GoVoltaStationRecord
}

interface RawFlowDay {
	service_date?: string
	departure_id?: string | null
	sellable?: boolean
	priceable?: boolean
	status?: string | null
	places_fit?: boolean
	currency?: string | null
	total_price_minor?: number | null
	mandatory_charges_minor?: number | null
}

interface RawFlowResponse {
	days?: RawFlowDay[]
}

interface HorizonWindow {
	from: string
	to: string
	at: number
	days: Promise<Map<string, RawFlowDay>>
}

interface CachedTimes {
	at: number
	value: Promise<DayTimes | null>
}

interface DayTimes {
	departure: string
	arrival: string
	durationMs: number
	departureStation: string | null
	arrivalStation: string | null
}

const isRoute = (route: OperatorRoute): route is GoVoltaRoute => route.providerId === GOVOLTA_ID

const passengerCount = (options: FareOptions): number | null => {
	if (
		options.bikeCarriage ||
		options.travellers.some(traveller => traveller.type === 'HUND' || traveller.type === 'KLEINKIND')
	) {
		return null
	}
	const count = options.travellers.length
	return count > 0 && count <= MAX_PASSENGERS ? count : null
}

const serviceClassOf = (firstClass: boolean): GoVoltaServiceClass =>
	firstClass ? 'comfort' : 'economy'

const lastSunday = (year: number, month: number): number => {
	const lastDay = new Date(Date.UTC(year, month + 1, 0))
	return lastDay.getUTCDate() - lastDay.getUTCDay()
}

const centralEuropeanOffset = (isoDay: string): '+01:00' | '+02:00' => {
	const year = Number(isoDay.slice(0, 4))
	const marchChange = `${year}-03-${String(lastSunday(year, 2)).padStart(2, '0')}`
	const octoberChange = `${year}-10-${String(lastSunday(year, 9)).padStart(2, '0')}`
	return isoDay > marchChange && isoDay <= octoberChange ? '+02:00' : '+01:00'
}

const localInstant = (isoDay: string, hhmm: string): string =>
	`${isoDay}T${hhmm}:00${centralEuropeanOffset(isoDay)}`

const goVoltaRoute = (origin: Station, destination: Station): OperatorRoute | null => {
	const from = resolveProviderStation(origin, GOVOLTA_STATIONS, 12) as GoVoltaStationRecord | null
	const to = resolveProviderStation(destination, GOVOLTA_STATIONS, 12) as GoVoltaStationRecord | null
	if (!from || !to || from.id === to.id) {
		return null
	}
	if (!GOVOLTA_CONNECTIONS[from.id]?.includes(to.id)) {
		return null
	}
	const route: GoVoltaRoute = { providerId: GOVOLTA_ID, from, to }
	return route
}

const blockReason = (options: FareOptions): string => {
	if (options.bikeCarriage) {
		return 'GoVolta liefert in diesem Formular keinen Fahrradpreis.'
	}
	if (options.travellers.some(traveller => traveller.type === 'HUND')) {
		return 'GoVolta liefert in diesem Formular keinen Hundepreis.'
	}
	if (options.travellers.some(traveller => traveller.type === 'KLEINKIND')) {
		return 'GoVolta liefert in diesem Formular keinen Kleinkindpreis.'
	}
	return 'Diese Reisegruppe kann bei GoVolta nicht vollst\u00e4ndig bepreist werden.'
}

const loadHorizon = async (
	transport: Transport,
	route: GoVoltaRoute,
	serviceClass: GoVoltaServiceClass,
	fromDay: string,
	toDay: string,
	passengers: number,
): Promise<Map<string, RawFlowDay>> => {
	// Hand-built rather than URLSearchParams: this module is loaded in the
	// Background Runner, whose JS runtime ships only a minimal Web API subset.
	const query = [
		`origin=${encodeURIComponent(route.from.id)}`,
		`destination=${encodeURIComponent(route.to.id)}`,
		`service_class=${encodeURIComponent(serviceClass)}`,
		`from=${encodeURIComponent(fromDay)}`,
		`to=${encodeURIComponent(toDay)}`,
		`places=${passengers}`,
	].join('&')
	const response = await transport({
		url: `${GOVOLTA_ORIGIN}/api/flow/fares/from?${query}`,
		method: 'GET',
		headers: { Accept: 'application/json' },
		body: null,
	})
	if (response.status !== 200) {
		throw new Error(`GoVolta -> HTTP ${response.status}`)
	}
	const parsed = JSON.parse(response.body) as RawFlowResponse
	const byDay = new Map<string, RawFlowDay>()
	for (const entry of parsed.days ?? []) {
		if (typeof entry.service_date === 'string') {
			byDay.set(entry.service_date, entry)
		}
	}
	return byDay
}

const bookingHref = (route: GoVoltaRoute, isoDay: string, passengers: number): string => {
	const query = [
		`van=${encodeURIComponent(route.from.id)}`,
		`naar=${encodeURIComponent(route.to.id)}`,
		`heen=${encodeURIComponent(isoDay)}`,
		`reizigers=${passengers}`,
	].join('&')
	return `${GOVOLTA_ORIGIN}/en/boeken/heen?${query}`
}

const parseHeenTimes = (html: string, isoDay: string, departureId: string | null): DayTimes | null => {
	const articles = [...html.matchAll(/<article[^>]*data-vertrek="([^"]+)"[^>]*>([\s\S]*?)<\/article>/g)]
	const matched = departureId
		? articles.find(article => article[1] === departureId)
		: (articles.length === 1 ? articles[0] : undefined)
	if (!matched) {
		return null
	}
	const body = matched[2] ?? ''
	const times = [...body.matchAll(/class="sf-vk__tijd">(\d{2}:\d{2})</g)].map(match => match[1])
	if (times.length < 2) {
		return null
	}
	const [depClock, arrClock] = times
	const departure = localInstant(isoDay, depClock)
	const arrivalDay = arrClock < depClock ? addDays(isoDay, 1) : isoDay
	const arrival = localInstant(arrivalDay, arrClock)
	const durationMs = Date.parse(arrival) - Date.parse(departure)
	if (!Number.isFinite(durationMs) || durationMs <= 0) {
		return null
	}
	const stationBlock = /class="sf-vk__stations">([\s\S]*?)<\/p>/.exec(body)?.[1] ?? ''
	const stations = [...stationBlock.matchAll(/<span>([^<]+)<\/span>/g)].map(match => match[1].trim())
	return {
		departure,
		arrival,
		durationMs,
		departureStation: stations[0] || null,
		arrivalStation: stations[1] || null,
	}
}

const loadDayTimes = async (
	transport: Transport,
	route: GoVoltaRoute,
	isoDay: string,
	passengers: number,
	departureId: string | null,
): Promise<DayTimes | null> => {
	try {
		const response = await transport({
			url: bookingHref(route, isoDay, passengers),
			method: 'GET',
			headers: { Accept: 'text/html' },
			body: null,
		})
		if (response.status !== 200) {
			return null
		}
		return parseHeenTimes(response.body, isoDay, departureId)
	} catch {
		return null
	}
}

const fareEuro = (day: RawFlowDay | undefined): number | null => {
	if (
		!day ||
		day.sellable !== true ||
		day.priceable !== true ||
		day.status !== 'ok' ||
		day.places_fit !== true ||
		day.currency !== 'EUR'
	) {
		return null
	}
	const total = day.total_price_minor
	const charges = day.mandatory_charges_minor ?? 0
	if (typeof total !== 'number' || !Number.isFinite(total) || total <= 0) {
		return null
	}
	if (typeof charges !== 'number' || !Number.isFinite(charges) || charges < 0) {
		return null
	}
	return Number(((total + charges) / 100).toFixed(2))
}

const buildTrip = (
	route: GoVoltaRoute,
	isoDay: string,
	options: FareOptions,
	found: RawFlowDay,
	price: number,
	times: DayTimes | null,
): OperatorTrip => ({
	id: found.departure_id ?? `${route.from.id}-${route.to.id}-${isoDay}`,
	providerId: GOVOLTA_ID,
	operator: 'GoVolta',
	departure: times?.departure ?? '',
	arrival: times?.arrival ?? '',
	durationMs: times?.durationMs ?? 0,
	price,
	changes: 0,
	departureStation: times?.departureStation ?? route.from.name,
	arrivalStation: times?.arrivalStation ?? route.to.name,
	departureStopId: route.from.id,
	arrivalStopId: route.to.id,
	className: options.firstClass ? 'Comfort bei GoVolta' : 'Economy bei GoVolta',
})

const bookingLink = (
	route: OperatorRoute,
	isoDay: string,
	options: FareOptions,
): OperatorBookingLink => {
	if (!isRoute(route)) {
		return { href: '', precision: 'route-day' }
	}
	const passengers = passengerCount(options) ?? 1
	return {
		href: bookingHref(route, isoDay, passengers),
		precision: 'route-day',
	}
}

const trimMap = <K, V>(map: Map<K, V>, maxEntries: number): void => {
	while (map.size > maxEntries) {
		const oldest = map.keys().next().value
		if (oldest === undefined) {
			break
		}
		map.delete(oldest)
	}
}

export const createGoVoltaProvider = (transport: Transport): OperatorProvider => {
	const windows = new Map<string, HorizonWindow[]>()
	const timesCache = new Map<string, CachedTimes>()

	const horizonKey = (
		route: GoVoltaRoute,
		serviceClass: GoVoltaServiceClass,
		passengers: number,
	): string => `${route.from.id}|${route.to.id}|${serviceClass}|${passengers}`

	const timesKey = (
		route: GoVoltaRoute,
		isoDay: string,
		passengers: number,
		departureId: string | null,
	): string => `${route.from.id}|${route.to.id}|${isoDay}|${passengers}|${departureId ?? ''}`

	const horizonDay = async (
		route: GoVoltaRoute,
		isoDay: string,
		serviceClass: GoVoltaServiceClass,
		passengers: number,
		refresh = false,
	): Promise<RawFlowDay | undefined> => {
		const now = Date.now()
		const key = horizonKey(route, serviceClass, passengers)
		const list = (windows.get(key) ?? []).filter(window => now - window.at < CACHE_TTL_MS)
		if (refresh) {
			const kept = list.filter(window => isoDay < window.from || isoDay > window.to)
			windows.set(key, kept)
		} else {
			windows.set(key, list)
			const existing = list.find(window => isoDay >= window.from && isoDay <= window.to)
			if (existing) {
				return (await existing.days).get(isoDay)
			}
		}
		const activeList = windows.get(key) ?? []
		const toDay = addDays(isoDay, HORIZON_SPAN_DAYS)
		const entry: HorizonWindow = {
			from: isoDay,
			to: toDay,
			at: now,
			days: loadHorizon(transport, route, serviceClass, isoDay, toDay, passengers),
		}
		entry.days = entry.days.catch(error => {
			const current = windows.get(key)
			if (current) {
				const idx = current.indexOf(entry)
				if (idx >= 0) {
					current.splice(idx, 1)
				}
			}
			throw error
		})
		activeList.push(entry)
		windows.set(key, activeList)
		trimMap(windows, MAX_CACHE_ENTRIES)
		return (await entry.days).get(isoDay)
	}

	const dayTimes = (
		route: GoVoltaRoute,
		isoDay: string,
		passengers: number,
		departureId: string | null,
		refresh = false,
	): Promise<DayTimes | null> => {
		const now = Date.now()
		const key = timesKey(route, isoDay, passengers, departureId)
		if (refresh) {
			timesCache.delete(key)
		} else {
			const cached = timesCache.get(key)
			if (cached && now - cached.at < CACHE_TTL_MS) {
				return cached.value
			}
		}
		const request = loadDayTimes(transport, route, isoDay, passengers, departureId).then(times => {
			if (times === null && timesCache.get(key)?.value === request) {
				timesCache.delete(key)
			}
			return times
		})
		timesCache.set(key, { at: now, value: request })
		trimMap(timesCache, MAX_CACHE_ENTRIES)
		return request
	}

	const quoteDay = async (
		route: OperatorRoute,
		isoDay: string,
		options: FareOptions,
		withTimes: boolean,
		refresh = false,
	): Promise<OperatorTrip[]> => {
		if (!isRoute(route)) {
			return []
		}
		const passengers = passengerCount(options)
		if (passengers === null) {
			return []
		}
		const found = await horizonDay(route, isoDay, serviceClassOf(options.firstClass), passengers, refresh)
		const price = fareEuro(found)
		if (!found || price === null) {
			return []
		}
		const times = withTimes
			? await dayTimes(route, isoDay, passengers, found.departure_id ?? null, refresh)
			: null
		return [buildTrip(route, isoDay, options, found, price, times)]
	}

	return {
		id: GOVOLTA_ID,
		name: 'GoVolta',
		products: ['EC_IC'],
		serves: goVoltaRoute,

		blocks (options: FareOptions): OperatorBlocker | null {
			return passengerCount(options) === null ? 'party' : null
		},

		blockReason,

		day (route, isoDay, options): Promise<OperatorTrip[]> {
			return quoteDay(route, isoDay, options, true)
		},

		refreshDay (route, isoDay, options): Promise<OperatorTrip[]> {
			return quoteDay(route, isoDay, options, true, true)
		},

		scanDay (route, isoDay, options): Promise<OperatorTrip[]> {
			return quoteDay(route, isoDay, options, false)
		},

		bookingLink,
	}
}
