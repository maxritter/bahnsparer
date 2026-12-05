import { RateLimitError, reservationProviderPool, type RequestPool } from './throttle.js'
import type {
	ReservationProvider, ReservationProviderQuote, ReservationRequest,
} from './reservation-providers.js'
import {
	CD_RESERVATION_CHECKOUT_ID, type CdReservationBookingResolver,
} from './cd-reservation-checkout.js'
import { parseAutomatedSellerCheckoutLink } from './seller-checkout-link.js'
import { sellerExplicitInstant } from './seller-request.js'
import type { Transport, TransportRequest } from './types.js'

// This adapter reproduces the public e-shop's read-only quote flow. It never
// calls basket, booking or payment operations. The HTML contract can change,
// so every parser is fail-closed and the UI marks the provider experimental.

const CD_ORIGIN = 'https://www.cd.cz'
export const CD_RESERVATION_URL = `${CD_ORIGIN}/en/spojeni-a-jizdenka/`
const FOREIGN_STATION_LIST_ID = 100003
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CD_CATEGORIES = new Set(['ICE', 'IC', 'EC', 'RJ'])

interface CdTrain {
	trainNum?: string
	trainTypeAndNum?: string
	from?: string
	fromSR70?: number
	to?: string
	toSr70?: number
	depDate?: string
	depTime?: string
	arrDate?: string
	arrTime?: string
	logos?: number
}

interface CdConnection {
	handle?: number
	id?: number
	trains?: CdTrain[]
}

interface CdConnectionModel {
	pageType?: number
	list?: CdConnection[]
}

interface CdJourneyModel {
	onlyReservation?: boolean
	isBuyOnlyReservation?: boolean
	serviceReservation?: { trainsThere?: Array<Record<string, unknown>> }
}

const germanStation = (extId: string | null): boolean => extId !== null && /^80\d{5}$/.test(extId)

const localParts = (iso: string): { date: string, time: string } | null => {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso)
	if (!match) return null
	return {
		date: `${Number(match[3])}.${Number(match[2])}.${match[1]}`,
		time: `${match[4]}:${match[5]}`,
	}
}

const withCountry = (name: string): string => /;\s*Germany$/i.test(name) ? name : `${name}; Germany`

const trainLabelMatches = (label: unknown, request: ReservationRequest): boolean => {
	if (typeof label !== 'string' || !request.train.category || !request.train.number) return false
	const normalized = label.trim().replace(/\s+/g, ' ').toLowerCase()
	const category = request.train.category.toLowerCase()
	const aliases = category === 'rj' ? ['rj', 'railjet'] : [category]
	return aliases.some(alias => normalized === `${alias} ${request.train.number}`.toLowerCase())
}

const tokenFromHtml = (html: string): string => {
	const input = /<input\b[^>]*\bname=["']__RequestVerificationToken["'][^>]*>/i.exec(html)?.[0]
	const token = input && /\bvalue=["']([^"']+)["']/i.exec(input)?.[1]
	if (!token) throw new Error('\u010cD lieferte kein Anfrage-Token')
	return token
}

const assignedModel = <T>(html: string, endPattern: RegExp): T => {
	const assignment = 'var model = '
	const endMatch = endPattern.exec(html)
	if (!endMatch || endMatch.index < 0) throw new Error('\u010cD-Antwort enth\u00e4lt kein lesbares Modell')
	const start = html.lastIndexOf(assignment, endMatch.index)
	if (start < 0) throw new Error('\u010cD-Antwort enth\u00e4lt kein Verbindungsmodell')
	const tail = html.slice(start + assignment.length, endMatch.index)
	const end = tail.lastIndexOf(';')
	if (end < 0) throw new Error('\u010cD-Verbindungsmodell ist unvollst\u00e4ndig')
	try {
		return JSON.parse(tail.slice(0, end)) as T
	} catch {
		throw new Error('\u010cD-Verbindungsmodell ist ung\u00fcltig')
	}
}

const searchBody = (request: ReservationRequest): string => {
	const departure = localParts(request.train.departure)
	if (!departure) throw new Error('Ung\u00fcltige Abfahrtszeit f\u00fcr \u010cD')
	return JSON.stringify({
		ttCombination: 25,
		formType: 1,
		isReturnOnly: false,
		isLoggedUser: false,
		stations: {
			from: { listID: FOREIGN_STATION_LIST_ID, name: withCountry(request.train.from), errorName: 'From' },
			to: { listID: FOREIGN_STATION_LIST_ID, name: withCountry(request.train.to), errorName: 'To' },
			vias: [],
		},
		services: {
			bike: false, children: false, wheelChair: false, refreshment: false, carTrain: false,
			silentComp: false, ladiesComp: false, powerSupply: false, wiFi: false, beds: false,
			serviceClass: request.firstClass ? 'Class1' : 'Class2',
		},
		dateTime: { isReturn: false, date: departure.date, time: departure.time, isDeparture: true },
		params: {
			onlyDirectConnections: true, onlyConnWithoutRes: false, useBed: 'NoLimit', deltaPMax: '-1',
			maxChanges: '0', minChangeTime: '-1', maxChangeTime: '240', onlyCD: false,
			onlyCDPartners: false, cdNonCom: true, trainTypes: [], historyTrain: true,
			addServiceReservation: false, addServiceDog: false, addServiceBike: false,
			addServiceSMS: false, showParams: false,
		},
		passengers: { passengers: [{
			id: 1, typeID: 5, count: request.seats, age: -1, ageState: 0, cardIDs: null,
			isFavourite: false, isPredefined: true, isSelected: true, nickname: '', phone: null,
			cardTypeID: 0, fullname: null, cardNumber: null, birthdate: null, avatar: null,
			image: null, companyName: null, order: 1, isDefault: false,
		}] },
		corporateEdit: {
			visible: false, discount: -1, ic: '', sap: 0, company: '', sideBuy: null,
			specialTrains: null, paymentInternal: false, internalPaymentData: null,
		},
		motoEdit: { visible: false, selectedType: 0, czsOnly: false },
	})
}

const exactConnection = (model: CdConnectionModel, request: ReservationRequest): CdConnection | null => {
	const departure = localParts(request.train.departure)
	const arrival = localParts(request.train.arrival)
	if (!departure || !arrival) return null
	const matches = (model.list ?? []).filter(connection => {
		const train = connection.trains?.[0]
		return connection.trains?.length === 1 &&
			train?.trainNum === request.train.number &&
			trainLabelMatches(train.trainTypeAndNum, request) &&
			String(train.fromSR70) === request.train.fromExtId &&
			String(train.toSr70) === request.train.toExtId &&
			train.depDate === departure.date && train.depTime === departure.time &&
			train.arrDate === arrival.date && train.arrTime === arrival.time
	})
	return matches.length === 1 ? matches[0] : null
}

const exactReservation = (
	model: CdJourneyModel,
	request: ReservationRequest,
): Record<string, unknown> | null => {
	if (model.onlyReservation !== true || model.isBuyOnlyReservation !== true) return null
	const departure = localParts(request.train.departure)
	const arrival = localParts(request.train.arrival)
	if (!departure || !arrival) return null
	const candidates = (model.serviceReservation?.trainsThere ?? []).filter(item =>
		trainLabelMatches(item.train, request) &&
		item.departure === departure.time && item.arrival === arrival.time &&
		Array.isArray(item.reservationTypeIDs) && item.reservationTypeIDs.includes(2))
	return candidates.length === 1 ? { ...candidates[0], reservationTypeID: 2 } : null
}

const formBody = (values: Array<[string, string | number | boolean | undefined]>): string => values
	.filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined)
	.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
	.join('&')

/** Create the first experimental adapter behind the reservation-provider boundary. */
export const createCdReservationProvider = ({
	transport, resolveExactBooking, pool = reservationProviderPool(),
}: {
	transport: Transport
	resolveExactBooking: CdReservationBookingResolver
	pool?: RequestPool
}): ReservationProvider => {
	let requestToken: string | null = null
	let transactionTail = Promise.resolve()

	const call = async (request: TransportRequest): Promise<string> => pool.run(async () => {
		const response = await transport(request)
		if (response.status === 429) throw new RateLimitError(response.status)
		if (response.status !== 200) throw new Error(`\u010cD -> HTTP ${response.status}`)
		return response.body
	})

	const quoteTransaction = async (request: ReservationRequest): Promise<ReservationProviderQuote> => {
		if (!requestToken) {
			const bootstrap = await call({ url: CD_RESERVATION_URL, method: 'GET', headers: {}, body: null })
			requestToken = tokenFromHtml(bootstrap)
		}
		const search = await call({
			url: CD_RESERVATION_URL,
			method: 'POST',
			headers: {
				Accept: 'application/json, text/javascript, */*; q=0.01',
				'Content-Type': 'application/json; charset=UTF-8',
				'X-Requested-With': 'XMLHttpRequest',
				'X-RequestToken-CD': requestToken,
			},
			body: searchBody(request),
		})
		let guid: string | undefined
		try {
			guid = (JSON.parse(search) as { guid?: string }).guid
		} catch {
			throw new Error('\u010cD-Suche lieferte keine g\u00fcltige Antwort')
		}
		if (!guid || !GUID.test(guid)) throw new Error('\u010cD-Suche lieferte keine Verbindungs-ID')

		const listHtml = await call({
			url: `${CD_RESERVATION_URL}spojeni-tam/${guid}`,
			method: 'GET', headers: {}, body: null,
		})
		requestToken = tokenFromHtml(listHtml)
		const list = assignedModel<CdConnectionModel>(listHtml, /var\s+isBackNavigation\b/)
		const connection = exactConnection(list, request)
		const train = connection?.trains?.[0]
		if (!connection || !train || connection.id === undefined) return { kind: 'unavailable' }

		await call({
			url: `${CD_RESERVATION_URL}selectconnection/`,
			method: 'POST',
			headers: {
				Accept: '*/*',
				'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
				'X-Requested-With': 'XMLHttpRequest',
			},
			body: formBody([
				['__RequestVerificationToken', requestToken],
				['model[guid]', guid],
				['model[pageType]', list.pageType ?? 0],
				['model[connID]', connection.id],
				['model[there]', true],
				['model[priceSelect]', false],
				['model[isBuyOnlyReservation]', true],
				['model[groupOrder]', false],
				['model[trainsLogos][0][trainNum]', train.trainNum],
				['model[trainsLogos][0][logos]', train.logos ?? 0],
			]),
		})

		const journeyHtml = await call({
			url: `${CD_RESERVATION_URL}cesta/${guid}`,
			method: 'GET', headers: {}, body: null,
		})
		requestToken = tokenFromHtml(journeyHtml)
		const journey = assignedModel<CdJourneyModel>(journeyHtml, /mainForm\s*=\s*new\s+AddServices\.AddServicesForm/)
		const reservation = exactReservation(journey, request)
		if (!reservation) return { kind: 'unavailable' }

		const computed = await call({
			url: `${CD_RESERVATION_URL}ServiceReservationComputePrice/`,
			method: 'POST',
			headers: {
				Accept: 'application/json, text/javascript, */*; q=0.01',
				'Content-Type': 'application/json; charset=UTF-8',
				'X-Requested-With': 'XMLHttpRequest',
				'X-RequestToken-CD': requestToken,
			},
			body: JSON.stringify({
				guid,
				packages: false,
				reservation,
				bike: { id: 0, bikeServiceID: 0, bikeReservationID: 0 },
			}),
		})
		let result: { hasError?: boolean, reservation?: { price?: number, error?: string | null } }
		try {
			result = JSON.parse(computed) as typeof result
		} catch {
			throw new Error('\u010cD-Preisantwort ist ung\u00fcltig')
		}
		const cents = result.reservation?.price
		if (result.hasError === true || result.reservation?.error ||
			typeof cents !== 'number' || !Number.isFinite(cents) || cents <= 0) {
			return { kind: 'unavailable' }
		}
		const priceCzk = cents / 100
		const booking = await resolveExactBooking({ request, expectedPriceCzk: priceCzk })
		const state = booking && parseAutomatedSellerCheckoutLink(booking.url)
		if (!booking || booking.precision !== 'fare' || booking.automation !== 'same-origin-webview' ||
			!state || state.providerId !== CD_RESERVATION_CHECKOUT_ID || !state.handoffToken ||
			state.originId !== request.train.fromExtId || state.destinationId !== request.train.toExtId ||
			state.isoDay !== request.train.departure.slice(0, 10) || state.travelClass !== 'second' ||
			state.fareId !== 'seat-reservation' || state.legs.length !== 1 ||
			state.legs[0]?.departure !== sellerExplicitInstant(request.train.departure) ||
			state.legs[0]?.arrival !== sellerExplicitInstant(request.train.arrival) ||
			state.legs[0]?.trainNumber !== request.train.number) return { kind: 'unavailable' }
		return {
			kind: 'available',
			price: { amount: priceCzk, currency: 'CZK' },
			booking,
		}
	}

	const serializedQuote = (request: ReservationRequest): Promise<ReservationProviderQuote> => {
		const result = transactionTail.then(async () => {
			try {
				return await quoteTransaction(request)
			} catch (error) {
				requestToken = null
				throw error
			}
		})
		transactionTail = result.then(() => undefined, () => undefined)
		return result
	}

	return {
		id: 'cd',
		name: '\u010cD',
		experimental: true,
		supports: request => !request.firstClass && request.seats === 1 &&
			request.train.category !== null && CD_CATEGORIES.has(request.train.category) &&
			germanStation(request.train.fromExtId) && germanStation(request.train.toExtId),
		quote: serializedQuote,
	}
}
