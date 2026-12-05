import type { Connection } from './types.js'

/** One `fahrplan` answer and DB's reference to the page after it. */
export interface JourneyPage {
	connections: Connection[]
	later: string | null
}

export interface LaterPages {
	/**
	 * Follow DB's "later" reference this many times, staying on the requested
	 * day. One page holds about an hour of departures (measured 2026-09-29,
	 * Frankfurt(Main)Hbf -> Koeln Hbf: 6 rows, 12:07-12:43, on both int.bahn.de
	 * and the Vendo host), so today's list stopped after the first hour (user
	 * report, Win11). Opt-in, because every page is one more request.
	 */
	laterPages?: number
	/**
	 * Called with everything found so far after each page, so the list can show
	 * the first hour at once (about 1.3 s per page, measured 2026-09-29).
	 */
	onPage?: (connections: Connection[]) => void
	/**
	 * Runs each later page. The calendar sends them through the session's
	 * request pool, because they keep loading after its own task has answered.
	 */
	schedule?: <T>(request: () => Promise<T>) => Promise<T>
	/** False once a newer search replaced this one; no further page is asked for. */
	active?: () => boolean
}

const identity = (connection: Connection): string => [connection.departure, connection.arrival,
	...connection.legs.map(leg => `${leg.from}@${leg.departure}`)].join('|')

/**
 * Reads the first page and, when asked, the later ones. Both DB hosts page the
 * same way and only name the reference differently, so the loop lives here
 * once and each host supplies how to fetch one page.
 */
export const followLaterPages = async (
	isoDateTime: string,
	fetchPage: (later: string | null) => Promise<JourneyPage>,
	{ laterPages = 0, onPage, schedule, active }: LaterPages = {},
): Promise<Connection[]> => {
	const day = isoDateTime.slice(0, 10)
	const found: Connection[] = []
	const seen = new Set<string>()
	let later: string | null = null
	for (let page = 0; page <= laterPages; page++) {
		if (page > 0 && active && !active()) break
		let answer: JourneyPage
		try {
			const reference = later
			answer = page > 0 && schedule
				? await schedule(() => fetchPage(reference))
				: await fetchPage(reference)
		} catch (error) {
			// A later page that fails keeps the departures already listed.
			if (page === 0) throw error
			break
		}
		// Consecutive pages overlap by a row or two.
		const fresh = answer.connections.filter(connection => {
			const key = identity(connection)
			if (seen.has(key)) return false
			seen.add(key)
			return true
		})
		found.push(...fresh)
		if (fresh.length > 0 && laterPages > 0) onPage?.([...found])
		const last = answer.connections[answer.connections.length - 1]
		// DB stamps departures in Berlin time, so the date prefix is the day.
		if (!answer.later || fresh.length === 0 || !last || last.departure.slice(0, 10) !== day) break
		later = answer.later
	}
	return found
}
