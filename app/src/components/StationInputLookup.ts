import type { RefObject } from 'react'
import { toShortLid, type DbApi } from '../lib/db-api.js'
import type { VendoApi, VendoStation } from '../lib/db-vendo.js'
import { parseGeoQuery } from '../lib/geo-query.js'
import type { Station } from '../lib/types.js'
import type { StationInputHandle } from './StationInput.js'

// The Vendo location id carries the same volatile "@p=<ts>@i=<id>@" suffix
// int.bahn.de's does; a fare request wants it stripped, as bahn.de does. The
// strip is `toShortLid`, shared with db-api.ts so the two cannot drift.
const stationFromVendo = (near: VendoStation): Station => ({
	id: toShortLid(near.locationId),
	extId: near.evaNr ?? '',
	name: near.name,
	...(near.lat === null ? {} : { lat: near.lat }),
	...(near.lon === null ? {} : { lon: near.lon }),
})

export const DEBOUNCE_MS = 250
export const MIN_QUERY = 2
/** One more try after a failed lookup; a flaky network usually answers the second time. */
const RETRY_MS = 1200
const SUGGESTION_LIMIT = 6

export type StationSources = { api: DbApi, vendoApi?: VendoApi }
export type LookupOptions = { retry?: boolean }
export type FindStations = (text: string, stillWanted?: () => boolean, options?: LookupOptions) => Promise<Station[]>

/**
 * A pasted coordinate or map link searches nearest-stops-to-that-point
 * instead of by name - but only when a Vendo client is present to answer it.
 */
export const geoQueryFor = (text: string, vendoApi: VendoApi | undefined) => (vendoApi ? parseGeoQuery(text) : null)

export const longEnough = (text: string): boolean => text.trim().length >= MIN_QUERY

/** Typed text a lookup could match: long enough, or a pasted point. */
export const canLookUp = (text: string, vendoApi: VendoApi | undefined): boolean =>
	longEnough(text) || geoQueryFor(text, vendoApi) !== null

const lookupOnce = async ({ api, vendoApi }: StationSources, text: string): Promise<Station[]> => {
	const geo = geoQueryFor(text, vendoApi)
	if (geo && vendoApi) {
		return (await vendoApi.nearbyStations(geo.lat, geo.lon, { limit: SUGGESTION_LIMIT })).map(stationFromVendo)
	}
	return api.locations(text, { limit: SUGGESTION_LIMIT })
}

/**
 * Stations for `text`, with one paced retry: a lookup that fails leaves the
 * field without a list, and the form then asks for a pick from a list the
 * traveller never saw (report, 2026-09-21).
 */
export const findStations = async (
	sources: StationSources,
	text: string,
	stillWanted: () => boolean = () => true,
	{ retry = true }: LookupOptions = {},
): Promise<Station[]> => {
	try {
		return await lookupOnce(sources, text)
	} catch (error) {
		if (!retry) {
			throw error
		}
		await new Promise(resolve => setTimeout(resolve, RETRY_MS))
		if (!stillWanted()) {
			throw error
		}
		return await lookupOnce(sources, text)
	}
}

/** Index `index` wrapped into a list of `count` rows, at both ends. */
export const wrapIndex = (index: number, count: number): number => ((index % count) + count) % count

const findOnce = async (find: FindStations, text: string): Promise<Station[]> => {
	// One attempt: the traveller is waiting on the button, and the
	// lookup itself already tried both DB backends.
	try {
		return await find(text, () => true, { retry: false })
	} catch {
		return []
	}
}

/** The imperative handle a form uses to resolve typed text on submit. */
export const stationInputHandle = ({ query, lookup, vendoApi, valueRef, find, pick }: {
	query: string
	lookup: { results: Station[], resultsFor: string }
	vendoApi: VendoApi | undefined
	valueRef: RefObject<Station | null>
	find: FindStations
	pick: (station: Station) => void
}): StationInputHandle => ({
	canResolve: () => valueRef.current !== null || canLookUp(query, vendoApi),
	resolve: async () => {
		if (valueRef.current) {
			return valueRef.current
		}
		if (!canLookUp(query, vendoApi)) {
			return null
		}
		const known = lookup.resultsFor === query ? lookup.results : []
		const found = known.length > 0 ? known : await findOnce(find, query)
		const top = found[0]
		if (!top) {
			return null
		}
		pick(top)
		return top
	},
})
