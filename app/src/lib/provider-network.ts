// One shape for every generated provider station network, and the rules that
// read it.
//
// Each provider ships its own public station list. A generator matches every
// entry against DB's own station search by geography AND name, and writes the
// pairs it could identify twice over into a `*-stations.generated.ts` asset.
// Everything below reads those assets; nothing here makes a request.
//
// The station id is the identity, the display name is not. Measured 2026-09-02
// on int.bahn.de: extId 5400014 comes back as "Praha hl.n." for a Czech query
// and as "Prag Hbf" for a German one, and extId 5100081 as "Poznan Glowny" or
// "Posen Hbf" - one station, one id, whatever spelling the traveller typed.
// Resolvers therefore key on the id and keep `dbNames` as generation evidence
// the asset tests assert, never as a veto that would drop a correct station for
// being named in the wrong language.

import type { SellerStationIdentity } from './seller-match.js'
import type { Station } from './types.js'

/** One provider station matched to exactly one DB station by the generator. */
export interface ProviderStationAsset {
	/** DB station id, verified by geography and name when the asset was written. */
	extId: string
	/** Names DB itself returned for that id, kept as evidence. */
	dbNames: readonly string[]
	/** The provider's own station code. */
	code: string
	/** The provider's own name for the station. */
	name: string
	lat: number
	lon: number
	/** ISO 3166-1 alpha-2 country of the station. */
	countryCode: string
}

/** One comparable form for a station name, whichever language named it. */
export const normalizedStationName = (value: string): string => value
	.toLowerCase()
	.replaceAll('\u00e4', 'ae')
	.replaceAll('\u00f6', 'oe')
	.replaceAll('\u00fc', 'ue')
	.replaceAll('\u00df', 'ss')
	.replaceAll('\u0142', 'l')
	.replaceAll('\u0111', 'd')
	.normalize('NFKD')
	.replaceAll(/[\u0300-\u036f]/g, '')
	.replaceAll(/[^a-z0-9]+/g, ' ')
	.trim()

/** The DB station id without the request-scoped suffix a location handle carries. */
export const stableExtId = (station: Station): string =>
	(station.extId || station.id).replace(/@p=.*$/, '').trim()

/** The value behind one `prefix:` identifier, or null when the identity has none. */
export const identifierValue = (
	station: SellerStationIdentity,
	prefix: string,
): string | null => {
	const marker = `${prefix}:`
	const found = station.identifiers.filter(identifier => identifier.startsWith(marker))
	return found.length === 1 ? found[0].slice(marker.length) : null
}

/** The asset row for a DB station, or null when the provider network has none. */
export const resolveAssetForStation = <T extends ProviderStationAsset>(
	station: Station,
	assets: readonly T[],
): T | null => {
	const extId = stableExtId(station)
	return extId ? assets.find(asset => asset.extId === extId) ?? null : null
}

/**
 * The asset row for a seller identity.
 *
 * A leg that already passed through this provider carries its `prefix:` alias;
 * one that came straight from DB carries only station ids.
 */
export const resolveAssetForIdentity = <T extends ProviderStationAsset>(
	identity: SellerStationIdentity,
	assets: readonly T[],
	prefix: string,
): T | null => {
	const code = identifierValue(identity, prefix)
	if (code !== null) {
		return assets.find(asset => asset.code === code) ?? null
	}
	const extId = identifierValue(identity, 'eva') ?? identifierValue(identity, 'db')
	return extId ? assets.find(asset => asset.extId === extId) ?? null : null
}

/**
 * Whether a shop that sells from one country is asked about this pair.
 *
 * PKP Intercity, MAV and CD sell journeys that touch their own country. A pair
 * that never enters it is not their product, so it costs no request. What the
 * provider actually has on the day stays the response's answer.
 */
export const providerCountryRelevant = (
	from: ProviderStationAsset,
	to: ProviderStationAsset,
	homeCountry: string,
): boolean => from.code !== to.code &&
	(from.countryCode === homeCountry || to.countryCode === homeCountry)

/** The identity a resolved asset row hands to a seller adapter. */
export const assetIdentity = (
	asset: ProviderStationAsset,
	prefix: string,
	displayName?: string,
): SellerStationIdentity => ({
	identifiers: [`eva:${asset.extId}`, `db:${asset.extId}`, `${prefix}:${asset.code}`],
	displayName: displayName ?? asset.name,
})

/**
 * The international station code, read out of a DB station handle.
 *
 * Measured 2026-09-02 on int.bahn.de: every station handle carries it as
 * `@i=U\u00d7NNNNNNNNN`, in the location search and inside a journey's stop
 * list alike, and it is exactly the code the international shops key on - MAV
 * answers Wien Hbf with 008101003 and Salzburg Hbf with 008101114, DB writes
 * the same two codes. 18 of 18 sampled stations across DE, AT, CZ, SK, HR, SI,
 * RO and CH agreed, which is why these shops need no shipped station table.
 *
 * `toShortLid` removes the marker, so this reads the handle DB sent.
 */
export const uicFromLid = (id: string): string | null =>
	/@i=U\u00d7(\d{9})/.exec(id)?.[1] ?? null

const UIC_COUNTRIES: Readonly<Record<string, string>> = {
	'51': 'PL', '52': 'BG', '53': 'RO', '54': 'CZ', '55': 'HU', '56': 'SK',
	'70': 'GB', '71': 'ES', '72': 'RS', '73': 'GR', '74': 'SE', '75': 'TR',
	'76': 'NO', '78': 'HR', '79': 'SI', '80': 'DE', '81': 'AT', '82': 'LU',
	'83': 'IT', '84': 'NL', '85': 'CH', '86': 'DK', '87': 'FR', '88': 'BE',
	'94': 'PT',
}

/** The country a station code belongs to, or null when it names none. */
export const uicCountry = (uic: string): string | null =>
	/^\d{9}$/.test(uic) ? UIC_COUNTRIES[uic.slice(2, 4)] ?? null : null

const validUic = (uic: string): boolean => /^\d{9}$/.test(uic) && uicCountry(uic) !== null

/** MAV writes the code as DB does, zero padding included. */
export const mavStationCode = (uic: string): string | null => validUic(uic) ? uic : null

/** M\u00c1V's code from an explicit provider alias or DB's shared UIC identity. */
export const mavCodeFromIdentifiers = (identifiers: readonly string[]): string | null => {
	const values = (prefix: string): string[] => identifiers
		.filter(identifier => identifier.startsWith(`${prefix}:`))
		.map(identifier => identifier.slice(prefix.length + 1).trim())
	const mav = values('mav')
	if (mav.length === 1) {
		return mavStationCode(mav[0] ?? '')
	}
	if (mav.length > 0) {
		return null
	}
	const uic = values('uic')
	return uic.length === 1 ? mavStationCode(uic[0] ?? '') : null
}

/** SBB drops the padding. */
export const sbbStationId = (uic: string): string | null =>
	validUic(uic) ? String(Number(uic)) : null

/** SNCF Connect prefixes the same number. */
export const sncfStationId = (uic: string): string | null => {
	const id = sbbStationId(uic)
	return id ? `RESARAIL_STA_${id}` : null
}

/** Trenitalia writes country and local number as two fixed-width halves. */
export const trenitaliaStationId = (uic: string): string | null =>
	validUic(uic) ? `${uic.slice(2, 4)}${uic.slice(4).padStart(7, '0')}` : null

/**
 * A provider's whole network, unpacked from the one line the generator writes.
 *
 * Station codes are dense, so the asset ships base36 gaps between neighbours -
 * 7 KB for MAV's 3210 stations. Decoded once, at module load.
 */
export const decodeStationCodes = (encoded: string): ReadonlySet<string> => {
	const codes = new Set<string>()
	if (encoded.length === 0) {
		return codes
	}
	let value = 0
	for (const part of encoded.split(',')) {
		if (!/^[0-9a-z]+$/.test(part)) {
			return new Set()
		}
		const gap = Number.parseInt(part, 36)
		if (!Number.isSafeInteger(gap) || gap <= 0) {
			return new Set()
		}
		value += gap
		if (!Number.isSafeInteger(value) || value > 999_999_999) {
			return new Set()
		}
		codes.add(String(value).padStart(9, '0'))
	}
	return codes
}

/**
 * The identity of one DB station, as every provider adapter reads it.
 *
 * `uic:` is what the international shops key on; `eva:`/`db:` stay for the
 * providers that use DB's own numbering. A station DB gave no international
 * code for simply carries no `uic:`, and those shops then do not serve it.
 */
export const dbStationIdentity = (station: Station): SellerStationIdentity => {
	const extId = stableExtId(station)
	const uic = station.uic ?? uicFromLid(station.id)
	return {
		identifiers: [
			...(extId ? [`eva:${extId}`, `db:${extId}`] : []),
			...(uic ? [`uic:${uic}`] : []),
		],
		displayName: station.name,
	}
}
