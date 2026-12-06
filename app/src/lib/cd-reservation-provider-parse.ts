import type { ReservationRequest } from './reservation-providers.js'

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

export const germanStation = (extId: string | null): boolean => extId !== null && /^80\d{5}$/.test(extId)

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

const withCountry = (name: string): string => /;\s*Germany$/i.test(name) ? name : `${name}; Germany`

const trainLabelMatches = (label: unknown, request: ReservationRequest): boolean => {
	if (typeof label !== 'string' || !request.train.category || !request.train.number) {
		return false
	}
	const normalized = label.trim().replaceAll(/\s+/g, ' ').toLowerCase()
	const category = request.train.category.toLowerCase()
	const aliases = category === 'rj' ? ['rj', 'railjet'] : [category]
	return aliases.some(alias => normalized === `${alias} ${request.train.number}`.toLowerCase())
}

export const searchBody = (request: ReservationRequest): string => {
	const departure = localParts(request.train.departure)
	if (!departure) {
		throw new Error('Ung\u00fcltige Abfahrtszeit f\u00fcr \u010cD')
	}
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

const soleTrain = (connection: CdConnection): CdTrain | null => {
	const trains = connection.trains ?? []
	return trains.length === 1 && trains[0] ? trains[0] : null
}

const sameTrain = (train: CdTrain, request: ReservationRequest): boolean => {
	const number = request.train.number
	return number !== null && train.trainNum === number && trainLabelMatches(train.trainTypeAndNum, request)
}

const sameStations = (train: CdTrain, request: ReservationRequest): boolean =>
	String(train.fromSR70) === request.train.fromExtId && String(train.toSr70) === request.train.toExtId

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
