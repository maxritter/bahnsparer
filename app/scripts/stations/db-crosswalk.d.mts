/** A DB station search answer. */
export type DbCandidate = { extId: string, name: string, lat: number, lon: number }

/** A provider's own station. */
export type ProviderStation = {
	code: string
	name: string
	lat: number
	lon: number
	countryCode?: string
	extra?: Record<string, unknown>
}

export type StationMatch =
	| { status: 'matched', extId: string, dbNames: string[], evidence: 'exact-name' | 'same-place' }
	| { status: 'no-candidate' | 'no-match' | 'ambiguous', candidates: string[] }

export type CrosswalkRow = {
	extId: string
	dbNames: string[]
	code: string
	name: string
	lat: number
	lon: number
	countryCode?: string
	evidence: 'exact-name' | 'same-place'
	[extra: string]: unknown
}

export type CrosswalkDrop = {
	code: string
	name: string
	status: 'no-candidate' | 'no-match' | 'ambiguous' | 'duplicate-db-station'
	candidates: string[]
}

export declare const comparableName: (value: string) => string
export declare const distinctiveTokens: (name: string) => string[]
export declare const distanceKm: (
	left: { lat: number, lon: number },
	right: { lat: number, lon: number },
) => number
export declare const matchProviderStation: (
	station: ProviderStation,
	candidates: DbCandidate[],
) => StationMatch
export declare const buildCrosswalk: (
	stations: ProviderStation[],
	options: {
		locations: (query: string) => Promise<DbCandidate[]>
		concurrency?: number
		onProgress?: (progress: { station: ProviderStation, match: StationMatch }) => void
	},
) => Promise<{ rows: CrosswalkRow[], dropped: CrosswalkDrop[] }>
