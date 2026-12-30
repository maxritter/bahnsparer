import type { ReservationRequest } from './reservation-providers.js'
import { stationByExtId } from './seller-stations-evidence.js'

// Request bodies and exact-match rules for the read-only CD reservation quote
// flow. Every matcher is fail-closed: anything but one exact match is no match.

const FOREIGN_STATION_LIST_ID = 100003

export interface CdTrain {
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

export interface CdConnection {
	handle?: number
	id?: number
	trains?: CdTrain[]
}

export interface CdConnectionModel {
	pageType?: number
	list?: CdConnection[]
}

export interface CdJourneyModel {
	onlyReservation?: boolean
	isBuyOnlyReservation?: boolean
	serviceReservation?: { trainsThere?: Array<Record<string, unknown>> }
}

/**
 * Live-verified Czech stations for CD standalone seat reservations.
 * CD returns its internal Czech SR70 numbers rather than DB's 5400xxx ids,
 * so only explicitly measured Czech stations are accepted (fail-closed).
 */
const VERIFIED_CZECH_STATIONS: Readonly<Record<string, { sr70: string, cdName: string }>> = {
	'5400014': { sr70: '5457076', cdName: 'Praha hl.n.' },
	'5400003': { sr70: '5455659', cdName: 'D\u011b\u010d\u00edn hl.n.' },
	'5400019': { sr70: '5453179', cdName: '\u00dast\u00ed n.L.hl.n.' },
	'5400001': { sr70: '5433295', cdName: 'Brno hl.n.' },
}

/** Live-verified Austrian station name normalizations where DB and CD naming differ. */
const AUSTRIAN_CD_NAMES: Readonly<Record<string, string>> = {
	'8100013': 'Linz Hbf',
	'8100008': 'St. P\u00f6lten Hbf',
}

export const germanStation = (extId: string | null): boolean => extId !== null && /^80\d{5}$/.test(extId)
export const austrianStation = (extId: string | null): boolean => extId !== null && /^81\d{5}$/.test(extId)
export const verifiedCzechStation = (extId: string | null): boolean =>
	extId !== null && Object.hasOwn(VERIFIED_CZECH_STATIONS, extId)

export const supportedCdStation = (extId: string | null): boolean =>
	germanStation(extId) || austrianStation(extId) || verifiedCzechStation(extId)

/**
 * Supported station pairs for CD standalone seat reservations:
 * DE<->DE, DE<->AT, DE<->verified CZ, and AT<->verified CZ.
 */
export const supportedCdStationPair = (fromExtId: string | null, toExtId: string | null): boolean => {
	if (!fromExtId || !toExtId || fromExtId === toExtId) {
		return false
	}
	if (!supportedCdStation(fromExtId) || !supportedCdStation(toExtId)) {
		return false
	}
	return germanStation(fromExtId) || germanStation(toExtId) ||
		verifiedCzechStation(fromExtId) || verifiedCzechStation(toExtId)
}

export interface CdStationSpec {
	/** Name sent in the CD e-shop search payload. */
	searchName: string
	/** Station name expected on the CD confirmation page. */
	readyName: string
	/** Acceptable numeric SR70 station codes returned by CD for this DB extId. */
	sr70Ids: string[]
}

const withCountry = (name: string, country: 'Germany' | 'Austria'): string => {
	const suffix = `; ${country}`
	return name.toLowerCase().endsWith(suffix.toLowerCase()) ? name : `${name}${suffix}`
}

/** Resolve one supported DB station into its exact CD search name and SR70 ids. */
export const cdStationSpec = (extId: string | null, name: string): CdStationSpec | null => {
	if (!extId || !name.trim()) {
		return null
	}
	if (germanStation(extId)) {
		const evidence = stationByExtId(extId)
		const cdAlias = evidence?.aliases.find(alias => alias.startsWith('cd:'))?.slice(3)
		const sr70Ids = cdAlias && cdAlias !== extId ? [extId, cdAlias] : [extId]
		return { searchName: withCountry(name, 'Germany'), readyName: name, sr70Ids }
	}
	if (austrianStation(extId)) {
		const cdName = AUSTRIAN_CD_NAMES[extId] ?? name
		return { searchName: withCountry(cdName, 'Austria'), readyName: cdName, sr70Ids: [extId] }
	}
	const czech = VERIFIED_CZECH_STATIONS[extId]
	if (czech) {
		return { searchName: czech.cdName, readyName: czech.cdName, sr70Ids: [czech.sr70] }
	}
	return null
}

export interface LocalParts {
	date: string
	time: string
}

export const localParts = (iso: string): LocalParts | null => {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso)
	if (!match) {
		return null
	}
	return {
		date: `${Number(match[3])}.${Number(match[2])}.${match[1]}`,
		time: `${match[4]}:${match[5]}`,
	}
}

export const cdCategoryAliases = (category: string): string[] => {
	const lower = category.toLowerCase()
	if (lower === 'rj') {
		return ['rj', 'railjet']
	}
	if (lower === 'rjx') {
		return ['rjx', 'railjet xpress', 'railjetxpress']
	}
	return [lower]
}

const trainLabelMatches = (label: unknown, request: ReservationRequest): boolean => {
	if (typeof label !== 'string' || !request.train.category || !request.train.number) {
		return false
	}
	const normalized = label.trim().replaceAll(/\s+/g, ' ').toLowerCase()
	const aliases = cdCategoryAliases(request.train.category)
	return aliases.some(alias => {
		const prefix = `${alias} ${request.train.number}`.toLowerCase()
		// Allow optional trailing train name suffixes (e.g. "rj 173 Berliner (Ex5)")
		// while still rejecting a longer train number like "rj 1730".
		return normalized === prefix || normalized.startsWith(`${prefix} `)
	})
}

export const searchBody = (request: ReservationRequest): string => {
	const departure = localParts(request.train.departure)
	if (!departure) {
		throw new Error('Ung\u00fcltige Abfahrtszeit f\u00fcr \u010cD')
	}
	const from = cdStationSpec(request.train.fromExtId, request.train.from)
	const to = cdStationSpec(request.train.toExtId, request.train.to)
	if (!from || !to) {
		throw new Error('Nicht unterst\u00fctzte Station f\u00fcr \u010cD')
	}
	return JSON.stringify({
		ttCombination: 25,
		formType: 1,
		isReturnOnly: false,
		isLoggedUser: false,
		stations: {
			from: { listID: FOREIGN_STATION_LIST_ID, name: from.searchName, errorName: 'From' },
			to: { listID: FOREIGN_STATION_LIST_ID, name: to.searchName, errorName: 'To' },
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

const soleTrain = (connection: CdConnection): CdTrain | null => {
	const trains = connection.trains ?? []
	return trains.length === 1 && trains[0] ? trains[0] : null
}

const sameTrain = (train: CdTrain, request: ReservationRequest): boolean => {
	const number = request.train.number
	return number !== null && train.trainNum === number && trainLabelMatches(train.trainTypeAndNum, request)
}

const sameStations = (train: CdTrain, request: ReservationRequest): boolean => {
	const from = cdStationSpec(request.train.fromExtId, request.train.from)
	const to = cdStationSpec(request.train.toExtId, request.train.to)
	if (!from || !to) {
		return false
	}
	return from.sr70Ids.includes(String(train.fromSR70)) && to.sr70Ids.includes(String(train.toSr70))
}

const sameLocalTime = (date: string | undefined, time: string | undefined, expected: LocalParts): boolean =>
	date === expected.date && time === expected.time

const sameSchedule = (train: CdTrain, departure: LocalParts, arrival: LocalParts): boolean =>
	sameLocalTime(train.depDate, train.depTime, departure) && sameLocalTime(train.arrDate, train.arrTime, arrival)

export const exactConnection = (model: CdConnectionModel, request: ReservationRequest): CdConnection | null => {
	const departure = localParts(request.train.departure)
	const arrival = localParts(request.train.arrival)
	if (!departure || !arrival) {
		return null
	}
	const matches = (model.list ?? []).filter(connection => {
		const train = soleTrain(connection)
		return train !== null && sameTrain(train, request) && sameStations(train, request) &&
			sameSchedule(train, departure, arrival)
	})
	return matches.length === 1 ? matches[0] : null
}

const offersSeatReservation = (item: Record<string, unknown>): boolean =>
	Array.isArray(item.reservationTypeIDs) && item.reservationTypeIDs.includes(2)

const sameReservationTimes = (item: Record<string, unknown>, departure: LocalParts, arrival: LocalParts): boolean =>
	item.departure === departure.time && item.arrival === arrival.time

export const exactReservation = (
	model: CdJourneyModel,
	request: ReservationRequest,
): Record<string, unknown> | null => {
	if (model.onlyReservation !== true || model.isBuyOnlyReservation !== true) {
		return null
	}
	const departure = localParts(request.train.departure)
	const arrival = localParts(request.train.arrival)
	if (!departure || !arrival) {
		return null
	}
	const candidates = (model.serviceReservation?.trainsThere ?? []).filter(item =>
		trainLabelMatches(item.train, request) && sameReservationTimes(item, departure, arrival) &&
		offersSeatReservation(item))
	return candidates.length === 1 ? { ...candidates[0], reservationTypeID: 2 } : null
}

export const formBody = (values: Array<[string, string | number | boolean | undefined]>): string => values
	.filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined)
	.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
	.join('&')
