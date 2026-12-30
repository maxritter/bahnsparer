import { BAHNCARD_LABELS } from './labels.js'
import type { BahnCard, FareOptions } from './types.js'

/** True only for German BahnCard / BahnCard Business products (not AT/CH/NL partner cards). */
export const isGermanBahnCard = (card: BahnCard | null | undefined): boolean =>
	typeof card === 'string' && card.startsWith('BC')

const isSecondClassOnlyCard = (card: BahnCard): boolean =>
	card.endsWith('_2') || card === 'KTO_AT'

const cardRequirementLabel = (card: BahnCard): string => {
	if (card.startsWith('BC')) {
		return `BahnCard${card.startsWith('BCB') ? ' Business' : ''} ${card.includes('25') ? '25' : '50'}`
	}
	return BAHNCARD_LABELS[card].replace(', 2. Kl.', '').replace(', 1. Kl.', '')
}

export const requestedBahnCardLabel = (options: FareOptions, firstClass: boolean): string => {
	const labels = options.travellers.flatMap(traveller => {
		const card = traveller.bahncard
		if (!card || (firstClass && isSecondClassOnlyCard(card))) {
			return []
		}
		return [cardRequirementLabel(card)]
	})
	const unique = [...new Set(labels)]
	return unique.length === 1 ? unique[0] : 'BahnCard'
}
