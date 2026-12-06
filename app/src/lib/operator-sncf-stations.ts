import type { SellerStationIdentity } from './seller-match.js'
import type { SncfStationRecord } from './seller-sncf.js'
import {
	SNCF_OPERATOR_ROUTES, SNCF_OPERATOR_STATIONS, type SncfOperatorStationAsset,
} from './operator-sncf-stations.generated.js'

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

const identifier = (station: SellerStationIdentity, prefix: string): string | null =>
	station.identifiers.find(value => value.startsWith(prefix))?.slice(prefix.length) ?? null

const matchingName = (asset: SncfOperatorStationAsset, name: string | undefined): boolean => {
	if (!name) {
		return false
	}
	const actual = normalized(name)
	return asset.names.some(candidate => normalized(candidate) === actual) ||
		normalized(asset.resultLabel) === actual
}

/** The asset named by the SNCF id, else by the DB station number. */
const stationAsset = (station: SellerStationIdentity): SncfOperatorStationAsset | undefined => {
	const sncfId = identifier(station, 'sncf:')
	if (sncfId) {
		return SNCF_OPERATOR_STATIONS.find(candidate => candidate.id === sncfId)
	}
	const extId = identifier(station, 'eva:') ?? identifier(station, 'db:')
	return extId ? SNCF_OPERATOR_STATIONS.find(candidate => candidate.extId === extId) : undefined
}

/** Resolve one exact DB or SNCF station identity from the shipped Connect asset. */
export const resolveSncfOperatorRequestStation = (
	station: SellerStationIdentity,
): SncfStationRecord | null => {
	const asset = stationAsset(station)
	return asset && matchingName(asset, station.displayName) ? {
		id: asset.id,
		searchLabel: asset.searchLabel,
		resultLabel: asset.resultLabel,
	} : null
}

/** Map a returned Connect label back only when it identifies one unique station. */
export const resolveSncfOperatorReturnedStation = (
	label: string,
): SellerStationIdentity | null => {
	const matches = SNCF_OPERATOR_STATIONS.filter(candidate =>
		normalized(candidate.resultLabel) === normalized(label))
	if (matches.length !== 1) {
		return null
	}
	const asset = matches[0]
	return {
		identifiers: [`eva:${asset.extId}`, `db:${asset.extId}`, `sncf:${asset.id}`],
		displayName: asset.resultLabel,
	}
}

const routeKey = (from: string, to: string): string => [from, to].sort((a, b) => a.localeCompare(b)).join('|')
const ROUTES = new Set(SNCF_OPERATOR_ROUTES.map(([from, to]) => routeKey(from, to)))

/** Network-free route gate for the direct Germany-Paris corridors proven by Connect. */
export const sncfOperatorRouteServed = (
	from: SncfStationRecord,
	to: SncfStationRecord,
): boolean => from.id !== to.id && ROUTES.has(routeKey(from.id, to.id))
