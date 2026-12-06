import type { FareOptions } from './types.js'

export const requestedBahnCardLabel = (options: FareOptions, firstClass: boolean): string => {
	const labels = options.travellers.flatMap(traveller => {
		const card = traveller.bahncard
		if (!card || (firstClass && card.endsWith('_2'))) {
			return []
		}
		return [`BahnCard${card.startsWith('BCB') ? ' Business' : ''} ${card.includes('25') ? '25' : '50'}`]
	})
	const unique = [...new Set(labels)]
	return unique.length === 1 ? unique[0] : 'BahnCard'
}
