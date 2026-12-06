import type { Station } from './types.js'

export interface ProviderStation {
	id: string
	name: string
	lat: number
	lon: number
	symbol?: string
}

/**
 * One spelling per town, whichever language named it.
 *
 * DB suggests "Praha hl.n." for a traveller who types the Czech name and
 * "Prag Hbf" for one who types the German one - the same station either way -
 * while a provider list ships one of the two. Measured 2026-09-02: Leo Express
 * lost the whole Frankfurt -> Prague corridor for the Czech spelling, because
 * the name veto below saw no shared token. Only exonyms a shipped list uses.
 */
const EXONYMS: Readonly<Record<string, string>> = {
	praha: 'prag',
	krakow: 'krakau',
}

const tokens = (value: string): string[] => value
	.toLowerCase()
	.replaceAll('\u00e4', 'ae')
	.replaceAll('\u00f6', 'oe')
	.replaceAll('\u00fc', 'ue')
	.replaceAll('\u00df', 'ss')
	.normalize('NFKD')
	.replaceAll(/[\u0300-\u036f]/g, '')
	.split(/[^a-z0-9]+/)
	.filter(token => token.length > 2 && !['hbf', 'bahnhof', 'main'].includes(token))
	.map(token => EXONYMS[token] ?? token)

const distanceKm = (left: Station, right: ProviderStation): number => {
	if (left.lat === undefined || left.lon === undefined) {
		return Number.POSITIVE_INFINITY
	}
	const radians = Math.PI / 180
	const lat1 = left.lat * radians
	const lat2 = right.lat * radians
	const dLat = (right.lat - left.lat) * radians
	const dLon = (right.lon - left.lon) * radians
	const a = Math.sin(dLat / 2) ** 2 +
		Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
	return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

/** Resolve a DB station against a small shipped provider network. */
export const resolveProviderStation = (
	station: Station,
	stations: readonly ProviderStation[],
	maxDistanceKm = 8,
): ProviderStation | null => {
	const wanted = tokens(station.name)
	let best: ProviderStation | null = null
	let bestDistance = Number.POSITIVE_INFINITY
	for (const candidate of stations) {
		const distance = distanceKm(station, candidate)
		if (distance > maxDistanceKm || distance >= bestDistance) {
			continue
		}
		const names = tokens(candidate.name)
		if (wanted.length > 0 && names.length > 0 && !wanted.some(token => names.includes(token))) {
			continue
		}
		best = candidate
		bestDistance = distance
	}
	return best
}
