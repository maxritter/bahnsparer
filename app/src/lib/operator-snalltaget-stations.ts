// GENERATED from https://apiv2.snalltaget.se/navigation/stops on 2026-12-30.
// Route order and 2026 start date come from https://www.snalltaget.se/en/berlin.

import type { SellerStationIdentity } from './seller-match.js'
import type { SnalltagetStationRecord } from './seller-snalltaget.js'
import type { Station } from './types.js'

interface SnalltagetNetworkStation extends SnalltagetStationRecord {
	providerId: string
	extId: string
	dbNames: readonly string[]
	countryCode: string
}

export interface ResolvedSnalltagetOperatorStation extends SnalltagetStationRecord {
	providerId: string
	identity: SellerStationIdentity
}

const STATIONS: readonly SnalltagetNetworkStation[] = [
	{ providerId: '800001305', searchValue: 'Dresden', uicCode: '800001305', extId: '8010085',
		name: 'Dresden Hbf', dbNames: ['Dresden Hbf'], countryCode: 'DE' },
	{ providerId: '800010100', searchValue: 'Berlin', uicCode: '800010100', extId: '8011160',
		name: 'Berlin Hbf', dbNames: ['Berlin Hbf'], countryCode: 'DE' },
	{ providerId: '800020400', searchValue: 'Hamburg', uicCode: '800020400', extId: '8002549',
		name: 'Hamburg Hbf', dbNames: ['Hamburg Hbf'], countryCode: 'DE' },
	{ providerId: '800024643', searchValue: '800024643', uicCode: '800024643', extId: '8000271',
		name: 'Neum\u00fcnster', dbNames: ['Neum\u00fcnster', 'Neumuenster'], countryCode: 'DE' },
	{ providerId: '860000783', searchValue: 'K\u00f6penhamn', uicCode: '860000783', extId: '8613687',
		name: 'K\u00f8benhavn Syd', dbNames: ['Koebenhavn Syd', 'K\u00f8benhavn Syd'], countryCode: 'DK' },
	{ providerId: '740000003', searchValue: 'Malm\u00f6 C', uicCode: '740000003', extId: '7400004',
		name: 'Malm\u00f6 C', dbNames: ['Malm\u00f6 Central', 'Malm\u00f6 C'], countryCode: 'SE' },
	{ providerId: '740000120', searchValue: '740000120', uicCode: '740000120', extId: '7400115',
		name: 'Lund C', dbNames: ['Lund Central', 'Lund C'], countryCode: 'SE' },
	{ providerId: '740000260', searchValue: '740000260', uicCode: '740000260', extId: '7400053',
		name: 'Esl\u00f6v', dbNames: ['Esl\u00f6v station', 'Esl\u00f6v'], countryCode: 'SE' },
	{ providerId: '740000006', searchValue: '740000006', uicCode: '740000006', extId: '7400006',
		name: 'H\u00e4ssleholm C', dbNames: ['H\u00e4ssleholm Central', 'H\u00e4ssleholm C'], countryCode: 'SE' },
	{ providerId: '740000004', searchValue: '740000004', uicCode: '740000004', extId: '7400005',
		name: 'Alvesta', dbNames: ['Alvesta station', 'Alvesta'], countryCode: 'SE' },
	{ providerId: '740000140', searchValue: '740000140', uicCode: '740000140', extId: '7400017',
		name: 'N\u00e4ssj\u00f6 C', dbNames: ['N\u00e4ssj\u00f6 Central', 'N\u00e4ssj\u00f6 C'], countryCode: 'SE' },
	{ providerId: '740000009', searchValue: '740000009', uicCode: '740000009', extId: '7400008',
		name: 'Link\u00f6ping C', dbNames: ['Link\u00f6ping Central', 'Link\u00f6ping C'], countryCode: 'SE' },
	{ providerId: '740000007', searchValue: '740000007', uicCode: '740000007', extId: '7400007',
		name: 'Norrk\u00f6ping C', dbNames: ['Norrk\u00f6ping Central', 'Norrk\u00f6ping C'], countryCode: 'SE' },
	{ providerId: '740000055', searchValue: '740000055', uicCode: '740000055', extId: '7496001',
		name: 'S\u00f6dert\u00e4lje Syd', dbNames: ['S\u00f6dert\u00e4lje Syd', 'Soedertaelje Syd'], countryCode: 'SE' },
	{ providerId: '740000001', searchValue: '740000001', uicCode: '740000001', extId: '7400002',
		name: 'Stockholm C', dbNames: ['Stockholm Central', 'Stockholm C'], countryCode: 'SE' },
]

const NIGHT_ROUTE_FROM_DAY = '2026-03-27'
const NIGHT_ROUTE: ReadonlySet<string> = new Set([
	'800001305', '800010100', '800020400', '800024643', '860000783', '740000003', '740000120',
	'740000260', '740000006', '740000004', '740000140', '740000009', '740000007',
	'740000055', '740000001',
])

const normalized = (value: string): string => value
	.toLowerCase()
	.replaceAll('\u00e4', 'ae')
	.replaceAll('\u00f6', 'oe')
	.replaceAll('\u00fc', 'ue')
	.replaceAll('\u00df', 'ss')
	.normalize('NFKD')
	.replaceAll(/[\u0300-\u036f]/g, '')
	.replaceAll(/[^a-z0-9]+/g, ' ')
	.trim()

const stableExtId = (station: Station): string =>
	(station.extId || station.id).replace(/@p=.*$/, '').trim()

const stationByProviderId = (providerId: string): SnalltagetNetworkStation | null =>
	STATIONS.find(station => station.providerId === providerId) ?? null

/** Exact search values from the measured network, also used by the checkout URL boundary. */
export const snalltagetSearchValueKnown = (value: string | null): boolean =>
	value !== null && STATIONS.some(station => station.searchValue === value)

const validIsoDay = (value: string): boolean => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		return false
	}
	const parsed = Date.parse(`${value}T00:00:00Z`)
	return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

const germanyRelevant = (fromId: string, toId: string): boolean =>
	stationByProviderId(fromId)?.countryCode === 'DE' || stationByProviderId(toId)?.countryCode === 'DE'

/** Resolve a DB station only when both its stable id and measured name identify one exact stop. */
export const resolveSnalltagetOperatorStation = (
	station: Station,
): ResolvedSnalltagetOperatorStation | null => {
	const extId = stableExtId(station)
	const normalizedName = normalized(station.name)
	const found = STATIONS.find(candidate => candidate.extId === extId &&
		candidate.dbNames.some(name => normalized(name) === normalizedName))
	if (!found) {
		return null
	}
	return {
		providerId: found.providerId,
		searchValue: found.searchValue,
		uicCode: found.uicCode,
		name: found.name,
		identity: {
			identifiers: [`eva:${found.extId}`, `db:${found.extId}`, `snalltaget:${found.providerId}`],
			displayName: station.name,
		},
	}
}

/** Resolve an identity produced by this operator asset for the quote adapter. */
export const resolveSnalltagetOperatorRequestStation = (
	identity: SellerStationIdentity,
): SnalltagetStationRecord | null => {
	const prefix = 'snalltaget:'
	const ids = identity.identifiers
		.filter(identifier => identifier.startsWith(prefix))
		.map(identifier => identifier.slice(prefix.length))
	if (ids.length !== 1) {
		return null
	}
	const found = stationByProviderId(ids[0] ?? '')
	return found ? { searchValue: found.searchValue, uicCode: found.uicCode, name: found.name } : null
}

const nightRouteStop = (providerId: string): boolean =>
	stationByProviderId(providerId) !== null &&
	NIGHT_ROUTE.has(providerId)

/** Whether the generated night-train order contains a Germany-relevant exact station pair. */
export const snalltagetPotentialPair = (fromId: string, toId: string): boolean =>
	fromId !== toId && nightRouteStop(fromId) && nightRouteStop(toId) &&
	germanyRelevant(fromId, toId)

/** Whether the official 2026 night route can contain this exact pair on the selected day. */
export const snalltagetPairRunsOn = (fromId: string, toId: string, isoDay: string): boolean =>
	validIsoDay(isoDay) && isoDay >= NIGHT_ROUTE_FROM_DAY &&
	snalltagetPotentialPair(fromId, toId)
