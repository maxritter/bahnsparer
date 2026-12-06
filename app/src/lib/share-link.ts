import type { Station } from './types.js'

export interface SharedSearch {
	origin: Station
	destination: Station
	isoDay: string
}

const textParam = (params: URLSearchParams, name: string, max: number): string | null => {
	const value = params.get(name)?.trim() ?? ''
	return value.length > 0 && value.length <= max ? value : null
}

/** One station from its `<prefix>`, `<prefix>Id` and `<prefix>ExtId` parameters. */
const stationParam = (params: URLSearchParams, prefix: 'from' | 'to'): Station | null => {
	const name = textParam(params, prefix, 120)
	const id = textParam(params, `${prefix}Id`, 512)
	const extId = textParam(params, `${prefix}ExtId`, 80)
	return name && id && extId ? { id, extId, name } : null
}

const validDay = (value: string): boolean => {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
	if (!match) {
		return false
	}
	const year = Number(match[1])
	const month = Number(match[2])
	const day = Number(match[3])
	const date = new Date(Date.UTC(year, month - 1, day))
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/** Reads only Bahnsparer search links; arbitrary web links never become app state. */
export const sharedSearchFromUrl = (raw: string): SharedSearch | null => {
	if (raw.length > 4096) {
		return null
	}
	let url: URL
	try {
		url = new URL(raw)
	} catch {
		return null
	}
	if (url.protocol !== 'bahnsparer:' || url.host !== 'search') {
		return null
	}

	const origin = stationParam(url.searchParams, 'from')
	const destination = stationParam(url.searchParams, 'to')
	const isoDay = textParam(url.searchParams, 'day', 10)
	if (!origin || !destination || !isoDay || !validDay(isoDay)) {
		return null
	}

	return { origin, destination, isoDay }
}
