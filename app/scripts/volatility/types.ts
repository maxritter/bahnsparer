// Shared types for the price-volatility experiment. Kept in one file so the
// collector, the dashboard and the analysis can never drift on what a sample is.

/** A departure bucket as tagesbestpreis returns it, after decoding. */
export interface Bucket {
	/** ISO timestamp the bucket starts at; the hour is what a window matches on. */
	ab: string | null
	/** Cheapest fare in the bucket, or null when DB sold nothing. */
	p: number | null
	/** DB is only selling part of the route - never counted as this route's price. */
	teil: boolean
	/** Shortest journey time among the bucket's connections, in seconds. */
	dur: number | null
	/** Fewest changes among the bucket's connections. */
	ch: number | null
}

/** Decoded response. `buckets` is null when the body was not JSON at all. */
export interface Decoded {
	min: number | null
	buckets: Bucket[] | null
}

/** One stored series derived from a profile's single response. */
export interface SeriesSpec {
	key: string
	/** Name of a window in `windows`; `all` considers every bucket. */
	window: string
	label: string
}

/** One API request per journey per cycle, plus what is stored from it. */
export interface ProfileSpec {
	key: string
	products: string[]
	/** 0 forces direct itineraries; null leaves changes unconstrained. */
	maxTransfers: number | null
	series: SeriesSpec[]
}

export interface CorridorSpec {
	from: string
	to: string
	/** Approximate direct journey time, for grouping in the analysis only. */
	hours: number
}

export interface HorizonSpec {
	days: number
	/** Sample this horizon on every Nth cycle; 1 means every cycle. */
	everyNCycles: number
}

/** The validated experiment definition, as loaded from scenarios.json. */
export interface Scenarios {
	intervalMinutes: number
	horizons: HorizonSpec[]
	corridors: CorridorSpec[]
	windows: Record<string, string[] | null>
	profiles: ProfileSpec[]
}

/** One journey to price: a corridor on one absolute travel date. */
export interface Journey {
	from: string
	to: string
	/** ISO travel date. */
	day: string
	/** The horizon in days this date was derived from. */
	horizon: number
}

/** A row as stored in, and read back from, the samples table. */
export interface Sample {
	ts: string
	tsEpoch: number
	origin: string
	dest: string
	travelDay: string
	filter: string
	minPrice: number | null
	ok: boolean
	error: string | null
	buckets: Bucket[] | null
	horizon: number | null
	daysUntil: number | null
	durSeconds: number | null
	changes: number | null
}
