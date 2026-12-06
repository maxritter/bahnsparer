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

/** Keeps the connections not seen on an earlier page and records them as seen. */
const unseenConnections = (connections: Connection[], seen: Set<string>): Connection[] =>
	connections.filter(connection => {
		const key = identity(connection)
		if (seen.has(key)) {
			return false
		}
		seen.add(key)
		return true
	})

/** True when DB offers a later page that still lies on the requested day. */
const continuesOnDay = (answer: JourneyPage, fresh: Connection[], day: string): answer is JourneyPage & { later: string } => {
	// DB stamps departures in Berlin time, so the date prefix is the day.
	const lastDay = answer.connections.at(-1)?.departure.slice(0, 10)
	return Boolean(answer.later) && fresh.length > 0 && lastDay === day
}

/** A later page, or null when it failed: a later page that fails keeps the departures already listed. */
const fetchLaterPage = async (
	fetchPage: (later: string) => Promise<JourneyPage>,
	later: string,
): Promise<JourneyPage | null> => {
	try {
		return await fetchPage(later)
	} catch {
		return null
	}
}

/**
 * Reads the first page and, when asked, the later ones. Both DB hosts page the
 * same way and only name the reference differently, so the loop lives here
 * once and each host supplies how to fetch one page.
 */
export const followLaterPages = async (
	isoDateTime: string,
	fetchPage: (later: string | null) => Promise<JourneyPage>,
	{ laterPages = 0, onPage, schedule, active = () => true }: LaterPages = {},
): Promise<Connection[]> => {
	const day = isoDateTime.slice(0, 10)
	const found: Connection[] = []
	const seen = new Set<string>()
	const fetchLater = (reference: string): Promise<JourneyPage> =>
		schedule ? schedule(() => fetchPage(reference)) : fetchPage(reference)
	let answer: JourneyPage | null = await fetchPage(null)
	let page = 0
	while (answer) {
		// Consecutive pages overlap by a row or two.
		const fresh = unseenConnections(answer.connections, seen)
		found.push(...fresh)
		if (fresh.length > 0 && laterPages > 0) {
			onPage?.([...found])
		}
		if (page >= laterPages || !continuesOnDay(answer, fresh, day) || !active()) {
			break
		}
		answer = await fetchLaterPage(fetchLater, answer.later)
		page++
	}
	return found
}
