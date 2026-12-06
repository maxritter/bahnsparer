import {
	MAX_TOTAL_SEK, PASSENGER_ID, booleanValue, finiteNumber, isSingleton, objectValue, stringValue,
	type JsonObject,
} from './seller-snalltaget-values.js'

const MAX_BUNDLE_ID_LENGTH = 4000
const PRICE_TOLERANCE_SEK = 0.01

export type ProductFamilyId = 'SPSF' | 'SPFF'

export interface ParsedBundle {
	bundleId: string
	productFamilyId: ProductFamilyId
	flexibility: 'rebookable' | 'refundable'
	totalSek: number
}

interface FamilySpec {
	flexibility: ParsedBundle['flexibility']
	flexLevel: string
	comfortZoneCode: string
	productCode: string
	description: RegExp
}

const FAMILY_SPECS: Readonly<Record<ProductFamilyId, FamilySpec>> = {
	SPSF: {
		flexibility: 'rebookable',
		flexLevel: 'SEMI_FLEXIBLE',
		comfortZoneCode: 'REBOOK',
		productCode: 'SP_REBOOK',
		description: /rebookable.*24 hours before departure/i,
	},
	SPFF: {
		flexibility: 'refundable',
		flexLevel: 'FULL_FLEXIBLE',
		comfortZoneCode: 'REFUND',
		productCode: 'SP_REFUND',
		description: /refundable.*before departure time/i,
	},
}

const isProductFamilyId = (value: string | null): value is ProductFamilyId =>
	value === 'SPSF' || value === 'SPFF'

const itemPricesFamily = (item: JsonObject, productFamilyId: ProductFamilyId, totalSek: number): boolean =>
	booleanValue(item.required) === true && stringValue(item.productFamilyId) === productFamilyId &&
	finiteNumber(item.price) === totalSek

const itemCoversOnlyLeg = (item: JsonObject, legId: string): boolean =>
	isSingleton(item.legIds) && item.legIds[0] === legId

const itemHasOnePassengerFare = (item: JsonObject, totalSek: number): boolean => {
	if (!isSingleton(item.passengerFares)) {
		return false
	}
	const fare = objectValue(item.passengerFares[0])
	return fare !== null && stringValue(fare.passengerId) === PASSENGER_ID && finiteNumber(fare.price) === totalSek
}

const itemMatchesFamilyTerms = (item: JsonObject, spec: FamilySpec): boolean =>
	stringValue(item.comfortZoneCode) === spec.comfortZoneCode &&
	stringValue(item.productCode) === spec.productCode &&
	spec.description.test(stringValue(item.description) ?? '')

const exactRequiredItem = (
	value: unknown,
	legId: string,
	productFamilyId: ProductFamilyId,
	totalSek: number,
): boolean => {
	const item = objectValue(value)
	if (!item || !itemPricesFamily(item, productFamilyId, totalSek)) {
		return false
	}
	return itemCoversOnlyLeg(item, legId) && itemHasOnePassengerFare(item, totalSek) &&
		itemMatchesFamilyTerms(item, FAMILY_SPECS[productFamilyId])
}

const familyIsSecondClassSeat = (family: JsonObject, familyId: ProductFamilyId): boolean =>
	stringValue(family.id) === familyId && stringValue(family.code) === familyId &&
	stringValue(family.name) === 'Seat' && stringValue(family.travelClass) === 'SECOND'

const familyMatches = (family: JsonObject | undefined, familyId: ProductFamilyId): boolean =>
	family !== undefined && familyIsSecondClassSeat(family, familyId) &&
	stringValue(family.comfortClass) === 'STANDARD' &&
	stringValue(family.flexLevel) === FAMILY_SPECS[familyId].flexLevel

const bundleTotal = (bundle: JsonObject): number | null => {
	const totalSek = finiteNumber(bundle.price)
	const originalPrice = finiteNumber(bundle.originalPrice)
	if (totalSek === null || originalPrice === null || totalSek <= 0 || totalSek > MAX_TOTAL_SEK) {
		return null
	}
	return Math.abs(originalPrice - totalSek) > PRICE_TOLERANCE_SEK ? null : totalSek
}

const bundleItemsMatch = (
	bundle: JsonObject,
	legId: string,
	familyId: ProductFamilyId,
	totalSek: number,
): boolean =>
	isSingleton(bundle.requiredItems) &&
	exactRequiredItem(bundle.requiredItems[0], legId, familyId, totalSek) &&
	Array.isArray(bundle.options)

const parsedBundle = (
	value: unknown,
	legId: string,
	productFamilies: Map<string, JsonObject>,
): ParsedBundle | null => {
	const bundle = objectValue(value)
	const familyId = bundle && stringValue(bundle.productFamilyId)
	if (!bundle || !isProductFamilyId(familyId)) {
		return null
	}
	const spec = FAMILY_SPECS[familyId]
	const totalSek = bundleTotal(bundle)
	const valid = familyMatches(productFamilies.get(familyId), familyId) && totalSek !== null &&
		stringValue(bundle.flexibility) === spec.flexibility && bundleItemsMatch(bundle, legId, familyId, totalSek)
	const bundleId = stringValue(bundle.id)
	if (!valid || !bundleId || bundleId.length > MAX_BUNDLE_ID_LENGTH) {
		return null
	}
	return {
		bundleId,
		productFamilyId: familyId,
		flexibility: spec.flexibility,
		totalSek: Number(totalSek.toFixed(2)),
	}
}

/** Both seat bundles of a route, or null when it does not offer exactly one of each. */
export const desiredBundles = (
	values: unknown[],
	legId: string,
	productFamilies: Map<string, JsonObject>,
): ParsedBundle[] | null => {
	const desired = values
		.map(value => parsedBundle(value, legId, productFamilies))
		.filter((value): value is ParsedBundle => value !== null)
	const families = new Set(desired.map(bundle => bundle.productFamilyId))
	return desired.length === 2 && families.size === 2 ? desired : null
}
