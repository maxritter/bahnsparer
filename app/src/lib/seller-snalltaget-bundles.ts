import type { SellerTravelClass } from './seller-quotes.js'
import {
	MAX_TOTAL_SEK, booleanValue, finiteNumber, isSingleton, objectValue, stringValue,
	type JsonObject,
} from './seller-snalltaget-values.js'

const MAX_BUNDLE_ID_LENGTH = 4000
const PRICE_TOLERANCE_SEK = 0.01

export type ProductFamilyId = 'SPSF' | 'SPFF' | 'FCSCSF' | 'FCSCFF'

export interface ParsedBundle {
	bundleId: string
	productFamilyId: ProductFamilyId
	flexibility: 'rebookable' | 'refundable'
	totalSek: number
}

interface FamilySpec {
	travelClass: 'FIRST' | 'SECOND'
	familyName: string
	flexibility: ParsedBundle['flexibility']
	flexLevel: string
	comfortZoneCode: string
	productCode: string | null
	description: RegExp
}

const FAMILY_SPECS: Readonly<Record<ProductFamilyId, FamilySpec>> = {
	SPSF: {
		travelClass: 'SECOND',
		familyName: 'Seat',
		flexibility: 'rebookable',
		flexLevel: 'SEMI_FLEXIBLE',
		comfortZoneCode: 'REBOOK',
		productCode: 'SP_REBOOK',
		description: /rebookable.*24 hours before departure/i,
	},
	SPFF: {
		travelClass: 'SECOND',
		familyName: 'Seat',
		flexibility: 'refundable',
		flexLevel: 'FULL_FLEXIBLE',
		comfortZoneCode: 'REFUND',
		productCode: 'SP_REFUND',
		description: /refundable.*before departure time/i,
	},
	FCSCSF: {
		travelClass: 'FIRST',
		familyName: 'First Class Seat in Compartment',
		flexibility: 'rebookable',
		flexLevel: 'SEMI_FLEXIBLE',
		comfortZoneCode: 'REBOOK',
		productCode: null,
		description: /rebookable/i,
	},
	FCSCFF: {
		travelClass: 'FIRST',
		familyName: 'First Class Seat in Compartment',
		flexibility: 'refundable',
		flexLevel: 'FULL_FLEXIBLE',
		comfortZoneCode: 'REFUND',
		productCode: null,
		description: /refundable/i,
	},
}

const CLASS_FAMILIES: Readonly<Record<SellerTravelClass, readonly ProductFamilyId[]>> = {
	second: ['SPSF', 'SPFF'],
	first: ['FCSCSF', 'FCSCFF'],
}

const familyForClass = (value: string | null, travelClass: SellerTravelClass): ProductFamilyId | null => {
	const allowed = CLASS_FAMILIES[travelClass]
	return value !== null && (allowed as readonly string[]).includes(value) ? value as ProductFamilyId : null
}

const itemPricesFamily = (item: JsonObject, productFamilyId: ProductFamilyId, totalSek: number): boolean =>
	booleanValue(item.required) === true && stringValue(item.productFamilyId) === productFamilyId &&
	finiteNumber(item.price) === totalSek

const itemCoversOnlyLeg = (item: JsonObject, legId: string): boolean =>
	isSingleton(item.legIds) && item.legIds[0] === legId

const itemMatchesPassengerFares = (
	item: JsonObject,
	passengerCount: number,
	totalSek: number,
): boolean => {
	if (!Array.isArray(item.passengerFares) || item.passengerFares.length !== passengerCount) {
		return false
	}
	const seen = new Set<string>()
	let sum = 0
	for (const entry of item.passengerFares) {
		const fare = objectValue(entry)
		const passengerId = fare && stringValue(fare.passengerId)
		const price = fare ? finiteNumber(fare.price) : null
		if (!passengerId || price === null || price <= 0 || seen.has(passengerId)) {
			return false
		}
		seen.add(passengerId)
		sum += price
	}
	for (let i = 1; i <= passengerCount; i += 1) {
		if (!seen.has(`passenger_${i}`)) {
			return false
		}
	}
	return Math.abs(sum - totalSek) <= PRICE_TOLERANCE_SEK
}

const itemMatchesFamilyTerms = (item: JsonObject, spec: FamilySpec): boolean => {
	const code = stringValue(item.productCode)
	const productMatches = spec.productCode === null ? code !== null : code === spec.productCode
	return stringValue(item.comfortZoneCode) === spec.comfortZoneCode &&
		productMatches &&
		spec.description.test(stringValue(item.description) ?? '')
}

const exactRequiredItem = (
	value: unknown,
	legId: string,
	productFamilyId: ProductFamilyId,
	passengerCount: number,
	totalSek: number,
): boolean => {
	const item = objectValue(value)
	if (!item || !itemPricesFamily(item, productFamilyId, totalSek)) {
		return false
	}
	return itemCoversOnlyLeg(item, legId) &&
		itemMatchesPassengerFares(item, passengerCount, totalSek) &&
		itemMatchesFamilyTerms(item, FAMILY_SPECS[productFamilyId])
}

const familyMatches = (family: JsonObject | undefined, familyId: ProductFamilyId): boolean => {
	const spec = FAMILY_SPECS[familyId]
	return family !== undefined &&
		stringValue(family.id) === familyId &&
		stringValue(family.code) === familyId &&
		stringValue(family.name) === spec.familyName &&
		stringValue(family.travelClass) === spec.travelClass &&
		stringValue(family.comfortClass) === 'STANDARD' &&
		stringValue(family.flexLevel) === spec.flexLevel
}

const bundleTotal = (bundle: JsonObject, passengerCount: number): number | null => {
	const totalSek = finiteNumber(bundle.price)
	const originalPrice = finiteNumber(bundle.originalPrice)
	if (totalSek === null || originalPrice === null || totalSek <= 0 || totalSek > MAX_TOTAL_SEK) {
		return null
	}
	if (passengerCount === 1) {
		return Math.abs(originalPrice - totalSek) > PRICE_TOLERANCE_SEK ? null : totalSek
	}
	// Multi-adult bookings receive Snalltaget's DUO discount where price <= originalPrice.
	return totalSek > originalPrice + PRICE_TOLERANCE_SEK ? null : totalSek
}

const bundleItemsMatch = (
	bundle: JsonObject,
	legId: string,
	familyId: ProductFamilyId,
	passengerCount: number,
	totalSek: number,
): boolean =>
	isSingleton(bundle.requiredItems) &&
	exactRequiredItem(bundle.requiredItems[0], legId, familyId, passengerCount, totalSek) &&
	Array.isArray(bundle.options)

type BundleEvaluation =
	| { kind: 'ignore' }
	| { kind: 'invalid' }
	| { kind: 'match', bundle: ParsedBundle }

const evaluateBundle = (
	value: unknown,
	legId: string,
	productFamilies: Map<string, JsonObject>,
	travelClass: SellerTravelClass,
	passengerCount: number,
): BundleEvaluation => {
	const bundle = objectValue(value)
	const familyId = bundle && familyForClass(stringValue(bundle.productFamilyId), travelClass)
	if (!bundle || !familyId) {
		return { kind: 'ignore' }
	}
	const spec = FAMILY_SPECS[familyId]
	const totalSek = bundleTotal(bundle, passengerCount)
	const valid = familyMatches(productFamilies.get(familyId), familyId) && totalSek !== null &&
		stringValue(bundle.flexibility) === spec.flexibility &&
		bundleItemsMatch(bundle, legId, familyId, passengerCount, totalSek)
	const bundleId = stringValue(bundle.id)
	if (!valid || !bundleId || bundleId.length > MAX_BUNDLE_ID_LENGTH) {
		return { kind: 'invalid' }
	}
	return {
		kind: 'match',
		bundle: {
			bundleId,
			productFamilyId: familyId,
			flexibility: spec.flexibility,
			totalSek: Number(totalSek.toFixed(2)),
		},
	}
}

/**
 * Desired seat bundles of a route for the requested class and party size.
 * For 2nd class, requires both SPSF and SPFF; for 1st class, requires 1-2 valid
 * FCSCFF/FCSCSF bundles without malformed or duplicate entries.
 */
export const desiredBundles = (
	values: unknown[],
	legId: string,
	productFamilies: Map<string, JsonObject>,
	travelClass: SellerTravelClass = 'second',
	passengerCount = 1,
): ParsedBundle[] | null => {
	const desired: ParsedBundle[] = []
	for (const value of values) {
		const outcome = evaluateBundle(value, legId, productFamilies, travelClass, passengerCount)
		if (outcome.kind === 'invalid') {
			return null
		}
		if (outcome.kind === 'match') {
			desired.push(outcome.bundle)
		}
	}
	const families = new Set(desired.map(bundle => bundle.productFamilyId))
	if (families.size !== desired.length) {
		return null
	}
	if (travelClass === 'second') {
		return desired.length === 2 ? desired : null
	}
	return desired.length >= 1 && desired.length <= 2 ? desired : null
}
