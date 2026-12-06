import type { SellerStationAliases } from './seller-request.js'
import type { SellerStationIdentity } from './seller-match.js'
import type { OebbStationRecord } from './seller-oebb.js'
import type { SncfStationRecord } from './seller-sncf.js'
import type { PkpStationRecord } from './seller-pkp.js'
import type { SbbStationRecord } from './seller-sbb.js'
import type { TrenitaliaStationRecord } from './seller-trenitalia.js'
import type { EuropeanSleeperStationRecord } from './seller-european-sleeper.js'
import type { SnalltagetStationRecord } from './seller-snalltaget.js'
import {
	aliasId, BERLIN_HBF, BRUXELLES_MIDI, evidenceFor, identifierValue, isDigits, KARLSRUHE_HBF, normalized,
	reverseIdentity, stationByExtId, stationIdentity, STATIONS, STOCKHOLM_CENTRAL,
} from './seller-stations-evidence.js'
import {
	resolveEuropeanSleeperOperatorStation, resolveEuropeanSleeperOperatorRequestStation,
} from './operator-european-sleeper-stations.js'
import {
	resolveSnalltagetOperatorStation, resolveSnalltagetOperatorRequestStation,
} from './operator-snalltaget-stations.js'

export { resolveMeasuredCdRoute } from './seller-stations-cd.js'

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

export const resolveSbbRequestStation = (station: SellerStationIdentity): SbbStationRecord | null => {
	const id = aliasId(station, 'sbb')
	return id ? { id, name: station.displayName ?? id } : null
}

export const resolveSbbReturnedStation = (id: string, name: string): SellerStationIdentity | null => {
	const found = reverseIdentity('sbb', id)
	return found?.displayName && normalized(found.displayName) === normalized(name) ? found : null
}

export const resolvePkpRequestStation = (station: SellerStationIdentity): PkpStationRecord | null => {
	const id = aliasId(station, 'pkp')
	if (!isDigits(id)) {
		return null
	}
	return { uicCode: Number(id), name: station.displayName ?? id }
}

/** MAV's station is DB's own international code, checked against MAV's network. */
export { resolveMavOperatorStation as resolveMavRequestStation } from './operator-mav-stations.js'

/** Measured European Sleeper search stations, keyed by their alias id. */
const EUROPEAN_SLEEPER_STATIONS: ReadonlyMap<string, () => EuropeanSleeperStationRecord> = new Map([
	['8010102', () => ({ searchId: '8010100', actualIds: ['8010102'], name: 'Berlin Gesundbrunnen' })],
	['8010100', () => ({ searchId: '8010100', actualIds: ['8010100'], name: BERLIN_HBF })],
	['8800104', () => ({ searchId: '8800104', actualIds: ['8800104'], name: BRUXELLES_MIDI })],
])

export const resolveEuropeanSleeperRequestStation = (
	station: SellerStationIdentity,
): EuropeanSleeperStationRecord | null => {
	const measured = EUROPEAN_SLEEPER_STATIONS.get(aliasId(station, 'european-sleeper') ?? '')
	return measured ? measured() : resolveEuropeanSleeperOperatorRequestStation(station)
}

export const resolveSnalltagetRequestStation = (
	station: SellerStationIdentity,
): SnalltagetStationRecord | null => {
	const uicCode = aliasId(station, 'snalltaget')
	if (uicCode === '800010100') {
		return { searchValue: 'Berlin', uicCode, name: BERLIN_HBF }
	}
	if (uicCode === '740000001') {
		return { searchValue: uicCode, uicCode, name: STOCKHOLM_CENTRAL }
	}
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
	if (!isDigits(searchNumber)) {
		return null
	}
	const extId = identifierValue(station, 'eva:')
	const record = extId ? OEBB_STATIONS[extId] : null
	return record?.searchNumber === Number(searchNumber) ? { ...record } : null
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
		searchLabel: KARLSRUHE_HBF,
		resultLabel: KARLSRUHE_HBF,
	},
	'8700011': {
		id: 'RESARAIL_STA_8711300',
		searchLabel: 'Paris Gare de l\'Est',
		resultLabel: 'Paris Est',
	},
}

export const resolveSncfRequestStation = (station: SellerStationIdentity): SncfStationRecord | null => {
	const id = aliasId(station, 'sncf')
	const extId = identifierValue(station, 'eva:') ?? identifierValue(station, 'db:')
	const record = extId ? SNCF_STATIONS[extId] : null
	if (id === null || record?.id !== id) {
		return null
	}
	return { ...record }
}

export const resolveSncfReturnedStation = (label: string): SellerStationIdentity | null => {
	const entry = Object.entries(SNCF_STATIONS).find(([, record]) => record.resultLabel === label)
	if (!entry) {
		return null
	}
	const [extId, record] = entry
	const station = stationByExtId(extId)
	return station ? stationIdentity(station, record.resultLabel) : null
}

const PKP_RETURNED: Readonly<Record<number, string>> = {
	242: '5100065',
	81: '5100081',
	8011102: '8011102',
}

export const resolvePkpReturnedStation = (id: number): SellerStationIdentity | null => {
	const extId = PKP_RETURNED[id]
	const station = extId && stationByExtId(extId)
	return station ? stationIdentity(station) : null
}

export const resolveTrenitaliaRequestStation = (
	station: SellerStationIdentity,
): TrenitaliaStationRecord | null => {
	const id = aliasId(station, 'trenitalia')
	if (!isDigits(id)) {
		return null
	}
	return { id: Number(id), name: station.displayName ?? id, identity: station }
}

export const resolveTrenitaliaReturnedStation = (name: string): SellerStationIdentity | null => {
	const station = STATIONS.find(candidate => candidate.names.some(one => normalized(one) === normalized(name)))
	return station?.aliases.some(alias => alias.startsWith('trenitalia:'))
		? stationIdentity(station)
		: null
}
