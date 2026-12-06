import type { OperatorBlocker } from './operators.js'
import type { FareOptions, Leg } from './types.js'

const supportedAdultAge = (age: number | undefined): boolean =>
	age === undefined || (Number.isInteger(age) && age >= 30 && age <= 59)

const oneSupportedAdult = (options: FareOptions): boolean => {
	if (options.travellers.length !== 1) {
		return false
	}
	const traveller = options.travellers[0]
	return traveller?.type === 'ERWACHSENER' && supportedAdultAge(traveller.age) &&
		traveller.bahncard === null && traveller.deutschlandTicket !== true
}

export const sncfBlocker = (options: FareOptions): OperatorBlocker | null =>
	oneSupportedAdult(options) && !options.bikeCarriage ? null : 'party'

export const isSncfOperatedLeg = (leg: Leg): boolean => {
	const category = leg.category?.trim().toLowerCase() ?? ''
	if (category === 'ice' || category === 'rhi') {
		return false
	}
	const isSncfTrain = category.includes('tgv') || category.includes('ouigo')
	const operator = leg.operator?.trim().toLowerCase() ?? ''
	return isSncfTrain && (operator.includes('sncf') || operator.includes('ouigo'))
}
