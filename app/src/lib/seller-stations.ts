import type { CdSellerRouteResolver, CdSellerStation } from './seller-cd-types.js'
import type { SellerStationAliases } from './seller-request.js'
import type { SellerStationIdentity } from './seller-match.js'
import { resolveMavOperatorStation } from './operator-mav-stations.js'
import type { OebbStationRecord } from './seller-oebb.js'
import type { SncfStationRecord } from './seller-sncf.js'
import type { PkpStationRecord } from './seller-pkp.js'
import type { SbbStationRecord } from './seller-sbb.js'
import type { TrenitaliaStationRecord } from './seller-trenitalia.js'
import type { EuropeanSleeperStationRecord } from './seller-european-sleeper.js'
import type { SnalltagetStationRecord } from './seller-snalltaget.js'
import { CD_CZECH_STATION_NAMES } from './operator-cd-stations.generated.js'
import {
	resolveEuropeanSleeperOperatorStation, resolveEuropeanSleeperOperatorRequestStation,
} from './operator-european-sleeper-stations.js'
import {
	resolveSnalltagetOperatorStation, resolveSnalltagetOperatorRequestStation,
} from './operator-snalltaget-stations.js'

interface StationEvidence {
	extId: string
	names: readonly string[]
	aliases: readonly string[]
}

const STATIONS: readonly StationEvidence[] = [
	{ extId: '8011160', names: ['Berlin Hbf'], aliases: [
		'cd:8098160', 'european-sleeper:8010100', 'snalltaget:800010100',
	] },
	{ extId: '8098160', names: ['Berlin Hbf', 'Berlin Hbf (tief)'], aliases: ['cd:8098160'] },
	{ extId: '5400014', names: ['Praha hl.n.'], aliases: ['cd:5457076'] },
	{ extId: '8000261', names: ['M\u00fcnchen Hbf', 'Muenchen Hbf'], aliases: [
		'trenitalia:800020347', 'oebb:8000261',
	] },
	{ extId: '8098262', names: ['M\u00fcnchen Hbf Gl.5-10'], aliases: [
		'trenitalia:800020347', 'oebb:8000261',
	] },
	{ extId: '8103000', names: ['Wien Hbf'], aliases: ['oebb:1190100'] },
	{ extId: '8100002', names: ['Salzburg Hbf'], aliases: ['oebb:8100002'] },
	{ extId: '5500003', names: ['Budapest-Keleti', 'Budapest Keleti'], aliases: [] },
	{ extId: '8011102', names: ['Berlin Gesundbrunnen'], aliases: [
		'pkp:8011102', 'european-sleeper:8010102',
	] },
	{ extId: '5100065', names: ['Warszawa Centralna'], aliases: ['pkp:5100065'] },
	{ extId: '5100081', names: ['Poznan Glowny', 'Pozna\u0144 G\u0142\u00f3wny'], aliases: ['pkp:5100081'] },
	{ extId: '8000105', names: ['Frankfurt(Main)Hbf', 'Frankfurt (Main) Hbf'], aliases: [
		'sbb:8011068', 'trenitalia:800011068', 'sncf:RESARAIL_STA_8011068',
	] },
	{ extId: '8503000', names: ['Z\u00fcrich HB', 'Zuerich HB', 'Zuerich Hb'], aliases: [
		'sbb:8503000', 'trenitalia:850003000',
	] },
	{ extId: '8500010', names: ['Basel SBB'], aliases: ['sbb:8500010'] },
	{ extId: '8000191', names: ['Karlsruhe Hbf'], aliases: ['sbb:8014228', 'sncf:RESARAIL_STA_8014229'] },
	{ extId: '8700011', names: ['Paris Est', 'Paris Gare de l\'Est'], aliases: [
		'sncf:RESARAIL_STA_8711300',
	] },
	{ extId: '8302430', names: ['Verona Porta Nuova'], aliases: ['trenitalia:830002430'] },
	{ extId: '8300120', names: ['Verona Porta Nuova'], aliases: ['trenitalia:830002430'] },
	{ extId: '8300046', names: ['Milano Centrale'], aliases: ['sbb:8301700', 'trenitalia:830001700'] },
	{ extId: '8300053', names: ['Milano Centrale'], aliases: ['sbb:8301700', 'trenitalia:830001700'] },
	{ extId: '8800104', names: ['Bruxelles Midi', 'Brussels Midi'], aliases: [
		'european-sleeper:8800104',
	] },
	{ extId: '8800004', names: ['Bruxelles Midi', 'Brussels Midi'], aliases: [
		'european-sleeper:8800104',
	] },
	{ extId: '740000001', names: ['Stockholm Central'], aliases: ['snalltaget:740000001'] },
	{ extId: '7400002', names: ['Stockholm Central'], aliases: ['snalltaget:740000001'] },
]

const normalized = (value: string): string => value
	.toLowerCase()
	.replace(/\u00e4/g, 'ae')
	.replace(/\u00f6/g, 'oe')
	.replace(/\u00fc/g, 'ue')
	.replace(/\u00df/g, 'ss')
	.normalize('NFKD')
	.replace(/[\u0300-\u036f]/g, '')
	.replace(/[^a-z0-9]+/g, ' ')
	.trim()

const evidenceFor = (extId: string, name: string): StationEvidence | null => {
	const found = STATIONS.find(station => station.extId === extId)
	if (!found) return null
	const actual = normalized(name)
	return found.names.some(candidate => normalized(candidate) === actual) ? found : null
}

/** Measured cross-system station ids only; unmeasured names receive no alias. */
export const measuredSellerStationAliases: SellerStationAliases = (extId, name) => {
	const station = { id: extId, extId, name }
	const sleeper = resolveEuropeanSleeperOperatorStation(station)
	const snalltaget = resolveSnalltagetOperatorStation(station)
	return [...new Set([
		...evidenceFor(extId, name)?.aliases ?? [],
		...sleeper ? [`european-sleeper:${sleeper.providerId}`] : [],
		...snalltaget ? [`snalltaget:${snalltaget.providerId}`] : [],
	])]
}

const aliasId = (station: SellerStationIdentity, provider: string): string | null => {
	const prefix = `${provider}:`
	return station.identifiers.find(identifier => identifier.startsWith(prefix))?.slice(prefix.length) ?? null
}

const reverseIdentity = (provider: string, id: string): SellerStationIdentity | null => {
	const alias = `${provider}:${id}`
	const station = STATIONS.find(candidate => candidate.aliases.includes(alias))
	return station ? {
		identifiers: [`eva:${station.extId}`, `db:${station.extId}`, ...station.aliases],
		displayName: station.names[0],
	} : null
}

export const resolveSbbRequestStation = (station: SellerStationIdentity): SbbStationRecord | null => {
	const id = aliasId(station, 'sbb')
	return id ? { id, name: station.displayName ?? id } : null
}

export const resolveSbbReturnedStation = (id: string, name: string): SellerStationIdentity | null => {
	const found = reverseIdentity('sbb', id)
	return found && found.displayName && normalized(found.displayName) === normalized(name) ? found : null
}

export const resolvePkpRequestStation = (station: SellerStationIdentity): PkpStationRecord | null => {
	const id = aliasId(station, 'pkp')
	if (!id || !/^\d+$/.test(id)) return null
	return { uicCode: Number(id), name: station.displayName ?? id }
}

/** MAV's station is DB's own international code, checked against MAV's network. */
export const resolveMavRequestStation = resolveMavOperatorStation

export const resolveEuropeanSleeperRequestStation = (
	station: SellerStationIdentity,
): EuropeanSleeperStationRecord | null => {
	const id = aliasId(station, 'european-sleeper')
	if (id === '8010102') return {
		searchId: '8010100', actualIds: ['8010102'], name: 'Berlin Gesundbrunnen',
	}
	if (id === '8010100') return {
		searchId: '8010100', actualIds: ['8010100'], name: 'Berlin Hbf',
	}
	if (id === '8800104') return {
		searchId: '8800104', actualIds: ['8800104'], name: 'Bruxelles Midi',
	}
	return resolveEuropeanSleeperOperatorRequestStation(station)
}

export const resolveSnalltagetRequestStation = (
	station: SellerStationIdentity,
): SnalltagetStationRecord | null => {
	const uicCode = aliasId(station, 'snalltaget')
	if (uicCode === '800010100') return { searchValue: 'Berlin', uicCode, name: 'Berlin Hbf' }
	if (uicCode === '740000001') return { searchValue: uicCode, uicCode, name: 'Stockholm Central' }
	return resolveSnalltagetOperatorRequestStation(station)
}

const OEBB_STATIONS: Readonly<Record<string, OebbStationRecord>> = {
	'8000261': {
		searchNumber: 8000261, eva: 8000261, name: 'M\u00fcnchen Hbf', meta: '',
		latitude: 48140232, longitude: 11558335,
	},
	'8098262': {
		searchNumber: 8000261, eva: 8098262, name: 'M\u00fcnchen Hbf Gl.5-10', meta: '',
		latitude: 48140232, longitude: 11558335,
	},
	'8103000': {
		searchNumber: 1190100, eva: 8103000, name: '', meta: 'Wien',
		latitude: 48208548, longitude: 16372132,
	},
	'8100002': {
		searchNumber: 8100002, eva: 8100002, name: 'Salzburg Hbf', meta: '',
		latitude: 47812933, longitude: 13045694,
	},
}

export const resolveOebbRequestStation = (station: SellerStationIdentity): OebbStationRecord | null => {
	const searchNumber = aliasId(station, 'oebb')
	if (!searchNumber || !/^\d+$/.test(searchNumber)) return null
	const extId = station.identifiers.find(identifier => identifier.startsWith('eva:'))?.slice(4)
	const record = extId ? OEBB_STATIONS[extId] : null
	return record && record.searchNumber === Number(searchNumber) ? { ...record } : null
}

export const resolveOebbReservationStation = (
	extId: string,
	name: string,
): OebbStationRecord | null => {
	const evidence = evidenceFor(extId, name)
	const record = evidence && OEBB_STATIONS[extId]
	return record && evidence.aliases.includes(`oebb:${record.searchNumber}`) ? { ...record } : null
}

const SNCF_STATIONS: Readonly<Record<string, SncfStationRecord>> = {
	'8000105': {
		id: 'RESARAIL_STA_8011068',
		searchLabel: 'Frankfurt (Main) Hbf',
		resultLabel: 'Frankfurt Am Main Hbf',
	},
	'8000191': {
		id: 'RESARAIL_STA_8014229',
		searchLabel: 'Karlsruhe Hbf',
		resultLabel: 'Karlsruhe Hbf',
	},
	'8700011': {
		id: 'RESARAIL_STA_8711300',
		searchLabel: 'Paris Gare de l\'Est',
		resultLabel: 'Paris Est',
	},
}

export const resolveSncfRequestStation = (station: SellerStationIdentity): SncfStationRecord | null => {
	const id = aliasId(station, 'sncf')
	const extId = station.identifiers.find(identifier => identifier.startsWith('eva:'))?.slice(4) ??
		station.identifiers.find(identifier => identifier.startsWith('db:'))?.slice(3)
	const record = extId ? SNCF_STATIONS[extId] : null
	return record && id === record.id ? { ...record } : null
}

export const resolveSncfReturnedStation = (label: string): SellerStationIdentity | null => {
	const entry = Object.entries(SNCF_STATIONS).find(([, record]) => record.resultLabel === label)
	if (!entry) return null
	const [extId, record] = entry
	const station = STATIONS.find(candidate => candidate.extId === extId)
	return station ? {
		identifiers: [`eva:${extId}`, `db:${extId}`, ...station.aliases],
		displayName: record.resultLabel,
	} : null
}

const PKP_RETURNED: Readonly<Record<number, string>> = {
	242: '5100065',
	81: '5100081',
	8011102: '8011102',
}

export const resolvePkpReturnedStation = (id: number): SellerStationIdentity | null => {
	const extId = PKP_RETURNED[id]
	const station = extId && STATIONS.find(candidate => candidate.extId === extId)
	return station ? {
		identifiers: [`eva:${station.extId}`, `db:${station.extId}`, ...station.aliases],
		displayName: station.names[0],
	} : null
}

export const resolveTrenitaliaRequestStation = (
	station: SellerStationIdentity,
): TrenitaliaStationRecord | null => {
	const id = aliasId(station, 'trenitalia')
	if (!id || !/^\d+$/.test(id)) return null
	return { id: Number(id), name: station.displayName ?? id, identity: station }
}

export const resolveTrenitaliaReturnedStation = (name: string): SellerStationIdentity | null => {
	const station = STATIONS.find(candidate => candidate.names.some(one => normalized(one) === normalized(name)))
	return station?.aliases.some(alias => alias.startsWith('trenitalia:'))
		? {
			identifiers: [`eva:${station.extId}`, `db:${station.extId}`, ...station.aliases],
			displayName: station.names[0],
		} : null
}

const cdStation = (extId: string): CdSellerStation | null => {
	const station = STATIONS.find(candidate => candidate.extId === extId)
	const id = station?.aliases.find(alias => alias.startsWith('cd:'))?.slice(3)
	if (!station || !id || !/^\d+$/.test(id)) return null
	return {
		searchListId: 100003,
		searchName: station.names[0],
		stationKeys: [Number(id)],
		stationNames: station.names,
		identity: {
			identifiers: [`eva:${station.extId}`, `db:${station.extId}`, ...station.aliases],
			displayName: station.names[0],
		},
	}
}

const cdRequestStation = (identity: SellerStationIdentity): CdSellerStation | null => {
	const measuredId = aliasId(identity, 'cd')
	const measured = measuredId && (STATIONS.find(station => station.extId === measuredId && station.aliases.includes(`cd:${measuredId}`)) ??
		STATIONS.find(station => station.aliases.includes(`cd:${measuredId}`)))
	if (measured) return cdStation(measured.extId)
	const extId = identity.identifiers.find(id => /^(eva|db):\d{7}$/.test(id))?.split(':')[1]
	const name = identity.displayName?.trim()
	if (!extId || !name) return null
	const searchName = CD_CZECH_STATION_NAMES[extId] ?? name
	return {
		searchListId: 100003,
		searchName,
		stationKeys: [],
		stationNames: [...new Set([searchName, name])],
		// This is a provider-local checkout token, not a claimed numeric CD key.
		identity: { ...identity, identifiers: [...identity.identifiers, `cd:${extId}`] },
	}
}

/** CD confirms named Czech-endpoint stations before quoting the exact train. */
export const resolveMeasuredCdRoute: CdSellerRouteResolver = request => {
	const from = cdRequestStation(request.origin)
	const to = cdRequestStation(request.destination)
	if (!from || !to) return null
	if (aliasId(from.identity, 'cd') === aliasId(to.identity, 'cd')) return null
	const czech = (station: CdSellerStation) => station.identity.identifiers.some(id => /^(eva|db):54\d{5}$/.test(id))
	if (!czech(from) && !czech(to)) return null
	// The web checkout contract currently represents one train, not an entire
	// transfer itinerary. Split comparisons call this separately for each part.
	if (request.itinerary && request.itinerary.legs.length !== 1) return null
	return { origin: from, destination: to, stations: [] }
}
