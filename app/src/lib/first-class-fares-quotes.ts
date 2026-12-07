import type { DbApi } from './db-api.js'
import type { RawJourney } from './db-api-raw.js'
import type { FareOffer, FareOptions, Transport } from './types.js'

const QUOTE_TTL_MS = 5 * 60_000
const MAX_QUOTES = 128

type CachedQuote<T> = { at: number, value: Promise<T> }
type QuoteCache<T> = Map<string, CachedQuote<T>>

const quotes = new WeakMap<DbApi, QuoteCache<FareOffer[]>>()
const transportQuotes = new WeakMap<Transport, QuoteCache<FareOffer[]>>()
const webRecon = new WeakMap<Transport, QuoteCache<RawJourney[]>>()
const apiTransport = new WeakMap<DbApi, Transport>()

/** Foreground clients using the same transport share already checked tariffs. */
export const shareFareLadderCache = (api: DbApi, transport: Transport): void => {
	const cache = transportQuotes.get(transport) ?? new Map()
	transportQuotes.set(transport, cache)
	quotes.set(api, cache)
	apiTransport.set(api, transport)
}

const quoteKey = (token: string, at: string, options: FareOptions): string =>
	JSON.stringify([token, at, options])

const isFresh = <T>(quote: CachedQuote<T> | undefined): quote is CachedQuote<T> => {
	if (!quote) {
		return false
	}
	const age = Date.now() - quote.at
	return age >= 0 && age < QUOTE_TTL_MS
}

/** True when a cached quote can answer without a provider request. */
export const hasFreshFareLadder = (api: DbApi, token: string, at: string, options: FareOptions): boolean =>
	isFresh(quotes.get(api)?.get(quoteKey(token, at, options)))

/** An explicit retry must reach the provider even after an empty cached quote. */
export const invalidateFareLadder = (api: DbApi, token: string, at: string, options: FareOptions): void => {
	const key = quoteKey(token, at, options)
	quotes.get(api)?.delete(key)
	const transport = apiTransport.get(api)
	if (transport) {
		webRecon.get(transport)?.delete(key)
	}
}

/** Reuse existing proof without spending a request-pool token on a cache hit. */
export const peekFareLadder = (api: DbApi, token: string, at: string, options: FareOptions): Promise<FareOffer[]> | null => {
	const quote = quotes.get(api)?.get(quoteKey(token, at, options))
	return isFresh(quote) ? quote.value : null
}

const trimQuoteCache = <T>(cache: QuoteCache<T>): void => {
	for (const key of cache.keys()) {
		if (cache.size <= MAX_QUOTES) {
			return
		}
		cache.delete(key)
	}
}

const cached = <T>(cache: QuoteCache<T>, key: string, request: () => Promise<T>): Promise<T> => {
	const previous = cache.get(key)
	if (isFresh(previous)) {
		return previous.value
	}
	const value = request().catch(error => {
		if (cache.get(key)?.value === value) {
			cache.delete(key)
		}
		throw error
	})
	cache.delete(key)
	cache.set(key, { at: Date.now(), value })
	trimQuoteCache(cache)
	return value
}

/** Per client, party, class and exact journey; failed quotes can be retried. */
export const cachedFareLadder = (
	api: DbApi, token: string, at: string, options: FareOptions,
	request: DbApi['fareLadder'] = api.fareLadder,
): Promise<FareOffer[]> => {
	const cache = quotes.get(api) ?? new Map()
	quotes.set(api, cache)
	return cached(cache, quoteKey(token, at, options), () => request(token, at, options))
}

/** One web reconstruction supplies both the ladder and the ticket breakdown. */
export const cachedWebRecon = (
	transport: Transport, token: string, at: string, options: FareOptions, request: () => Promise<RawJourney[]>,
): Promise<RawJourney[]> => {
	const cache = webRecon.get(transport) ?? new Map()
	webRecon.set(transport, cache)
	return cached(cache, quoteKey(token, at, options), request)
}
