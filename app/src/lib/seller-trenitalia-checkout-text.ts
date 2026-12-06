// Text and identity primitives shared by the Trenitalia checkout proof checks.

import { TRENITALIA_SELLER_ID } from './seller-trenitalia-values.js'

const PROVIDER_STATION_ID = /^\d{9,12}$/
export const providerId = (identifiers: readonly string[]): string | null => {
	const prefix = `${TRENITALIA_SELLER_ID}:`
	const found = identifiers.find(identifier => identifier.startsWith(prefix))?.slice(prefix.length).trim()
	return found && PROVIDER_STATION_ID.test(found) ? found : null
}

export const boundedText = (value: string, maximum = 180): string | null => {
	const trimmed = value.trim()
	return trimmed && trimmed.length <= maximum ? trimmed : null
}

export const normalizedTrain = (value: string): string => value.toLowerCase().replaceAll(/[^a-z0-9]/g, '')

const normalizedStation = (value: string): string => value.toLowerCase()
	.replaceAll('\u00e4', 'ae').replaceAll('\u00f6', 'oe').replaceAll('\u00fc', 'ue').replaceAll('\u00df', 'ss')
	.normalize('NFKD').replaceAll(/[\u0300-\u036f]/g, '').replaceAll(/[^a-z0-9]/g, '')

export const sameStation = (left: string, right: string): boolean => normalizedStation(left) === normalizedStation(right)

export const sameInstant = (left: string, right: string): boolean =>
	left.slice(0, 19) === right.slice(0, 19) && Date.parse(left) === Date.parse(right)
