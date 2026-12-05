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

const validDay = (value: string): boolean => {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
	if (!match) return false
	const year = Number(match[1])
	const month = Number(match[2])
	const day = Number(match[3])
	const date = new Date(Date.UTC(year, month - 1, day))
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/** Reads only Bahnsparer search links; arbitrary web links never become app state. */
export const sharedSearchFromUrl = (raw: string): SharedSearch | null => {
	if (raw.length > 4096) return null
	let url: URL
	try {
		url = new URL(raw)
	} catch {
		return null
	}
	if (url.protocol !== 'bahnsparer:' || url.host !== 'search') return null

	const from = textParam(url.searchParams, 'from', 120)
	const fromId = textParam(url.searchParams, 'fromId', 512)
	const fromExtId = textParam(url.searchParams, 'fromExtId', 80)
	const to = textParam(url.searchParams, 'to', 120)
	const toId = textParam(url.searchParams, 'toId', 512)
	const toExtId = textParam(url.searchParams, 'toExtId', 80)
	const isoDay = textParam(url.searchParams, 'day', 10)
	if (!from || !fromId || !fromExtId || !to || !toId || !toExtId || !isoDay || !validDay(isoDay)) {
		return null
	}

	return {
		origin: { id: fromId, extId: fromExtId, name: from },
		destination: { id: toId, extId: toExtId, name: to },
		isoDay,
	}
}
