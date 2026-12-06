import {
	PASSENGER_ID, isSingleton, objectValue, stringValue, type JsonObject,
} from './seller-snalltaget-values.js'

const arrayValue = (value: unknown): unknown[] | null => Array.isArray(value) ? value : null

export interface OfferSections {
	productFamilies: unknown[]
	comfortZones: unknown[]
	travels: unknown[]
	passengers: unknown[]
}

export const offerSections = (data: unknown): OfferSections | null => {
	const root = objectValue(data)
	const offer = root && objectValue(root.offer)
	if (!offer) {
		return null
	}
	const productFamilies = arrayValue(offer.productFamilies)
	const comfortZones = arrayValue(offer.comfortZones)
	const travels = arrayValue(offer.travels)
	const passengers = arrayValue(offer.passengers)
	if (!productFamilies || !comfortZones || !travels || !passengers) {
		return null
	}
	return { productFamilies, comfortZones, travels, passengers }
}

const isAdultPassenger = (passenger: JsonObject): boolean =>
	stringValue(passenger.id) === PASSENGER_ID && stringValue(passenger.type) === 'AD'

const hasNoTravelDocuments = (passenger: JsonObject): boolean =>
	Array.isArray(passenger.travelDocuments) && passenger.travelDocuments.length === 0

export const singleAdultPassenger = (passengers: unknown[]): boolean => {
	const passenger = isSingleton(passengers) ? objectValue(passengers[0]) : null
	return passenger !== null && isAdultPassenger(passenger) && hasNoTravelDocuments(passenger)
}

export const productFamilyMap = (values: unknown[]): Map<string, JsonObject> | null => {
	const families = new Map<string, JsonObject>()
	for (const value of values) {
		const family = objectValue(value)
		const id = family && stringValue(family.id)
		if (!family || !id || families.has(id)) {
			return null
		}
		families.set(id, family)
	}
	return families
}

export const hasBothComfortZones = (comfortZones: unknown[]): boolean => {
	const codes = new Set(comfortZones.map(value => stringValue(objectValue(value)?.code)))
	return codes.has('REBOOK') && codes.has('REFUND')
}

/** Every route of every travel, or null when any travel is malformed. */
export const travelRoutes = (travels: unknown[]): unknown[] | null => {
	const routes: unknown[] = []
	for (const value of travels) {
		const travel = objectValue(value)
		if (!travel || !Array.isArray(travel.routes)) {
			return null
		}
		routes.push(...travel.routes)
	}
	return routes
}
