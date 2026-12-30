// GENERATED from https://booking.europeansleeper.eu/ on 2026-12-30.
// DB extIds were matched against int.bahn.de station results by exact UIC identity.

import type { SellerStationIdentity } from './seller-match.js'
import type { EuropeanSleeperStationRecord } from './seller-european-sleeper.js'
import type { Station } from './types.js'

interface EuropeanSleeperNetworkStation extends EuropeanSleeperStationRecord {
	providerId: string
	extId: string
	dbNames: readonly string[]
	countryCode: string
}

interface EuropeanSleeperRouteStop {
	providerId: string
	fromDay?: string
}

interface EuropeanSleeperNetworkRoute {
	id: string
	fromDay: string
	untilDay: string | null
	stops: readonly EuropeanSleeperRouteStop[]
}

export interface ResolvedEuropeanSleeperOperatorStation extends EuropeanSleeperStationRecord {
	providerId: string
	identity: SellerStationIdentity
}

const STATIONS: readonly EuropeanSleeperNetworkStation[] = [
	{ providerId: '8800104', searchId: '8800104', actualIds: ['8800104'], extId: '8800004',
		name: 'Bruxelles Midi', dbNames: ['Bruxelles Midi', 'Brussels Midi', 'Br\u00fcssel Midi'], countryCode: 'BE' },
	{ providerId: '8800210', searchId: '8800210', actualIds: ['8800210'], extId: '8800007',
		name: 'Antwerpen Centraal', dbNames: ['Antwerpen Centraal'], countryCode: 'BE' },
	{ providerId: '8800410', searchId: '8800410', actualIds: ['8800410'], extId: '8800012',
		name: 'Li\u00e8ge-Guillemins', dbNames: ['Li\u00e8ge-Guillemins'], countryCode: 'BE' },
	{ providerId: '8800440', searchId: '8800440', actualIds: ['8800440'], extId: '8800016',
		name: 'Verviers', dbNames: ['Verviers Central', 'Verviers-Central', 'Verviers'], countryCode: 'BE' },
	{ providerId: '8800810', searchId: '8800810', actualIds: ['8800810'], extId: '8800025',
		name: 'Mons', dbNames: ['Mons'], countryCode: 'BE' },
	{ providerId: '8700015', searchId: '8700015', actualIds: ['8700015'], extId: '8700014',
		name: 'Paris Nord', dbNames: ['Paris Nord'], countryCode: 'FR' },
	{ providerId: '8700433', searchId: '8700433', actualIds: ['8700433'], extId: '8700176',
		name: 'St-Quentin', dbNames: ['St-Quentin(Aisne)', 'St-Quentin', 'Saint-Quentin'], countryCode: 'FR' },
	{ providerId: '8700021', searchId: '8700021', actualIds: ['8700021'], extId: '8700017',
		name: 'Aulnoye Aymeries', dbNames: ['Aulnoye Aymeries', 'Aulnoye-Aymeries'], countryCode: 'FR' },
	{ providerId: '8400526', searchId: '8400526', actualIds: ['8400526'], extId: '8400526',
		name: 'Roosendaal', dbNames: ['Roosendaal'], countryCode: 'NL' },
	{ providerId: '8400131', searchId: '8400131', actualIds: ['8400131'], extId: '8400131',
		name: 'Breda', dbNames: ['Breda'], countryCode: 'NL' },
	{ providerId: '8400530', searchId: '8400530', actualIds: ['8400530'], extId: '8400530',
		name: 'Rotterdam Centraal', dbNames: ['Rotterdam Centraal'], countryCode: 'NL' },
	{ providerId: '8400280', searchId: '8400280', actualIds: ['8400280'], extId: '8400280',
		name: 'Den Haag HS', dbNames: ['Den Haag HS'], countryCode: 'NL' },
	{ providerId: '8400058', searchId: '8400058', actualIds: ['8400058'], extId: '8400058',
		name: 'Amsterdam Centraal', dbNames: ['Amsterdam Centraal'], countryCode: 'NL' },
	{ providerId: '8400055', searchId: '8400055', actualIds: ['8400055'], extId: '8400055',
		name: 'Amersfoort Centraal', dbNames: ['Amersfoort Centraal'], countryCode: 'NL' },
	{ providerId: '8400173', searchId: '8400173', actualIds: ['8400173'], extId: '8400173',
		name: 'Deventer', dbNames: ['Deventer'], countryCode: 'NL' },
	{ providerId: '8400206', searchId: '8400206', actualIds: ['8400206'], extId: '8400206',
		name: 'Eindhoven Centraal', dbNames: ['Eindhoven Centraal'], countryCode: 'NL' },
	{ providerId: '8020401', searchId: '8020401', actualIds: ['8020401'], extId: '8000147',
		name: 'Hamburg-Harburg', dbNames: ['Hamburg-Harburg', 'Hamburg Harburg'], countryCode: 'DE' },
	{ providerId: '8010110', searchId: '8010110', actualIds: ['8010110'], extId: '8010255',
		name: 'Berlin Ostbahnhof', dbNames: ['Berlin Ostbahnhof'], countryCode: 'DE' },
	{ providerId: '8010100', searchId: '8010100', actualIds: ['8010100'], extId: '8011160',
		name: 'Berlin Hbf', dbNames: ['Berlin Hbf'], countryCode: 'DE' },
	{ providerId: '8052101', searchId: '8052101', actualIds: ['8052101'], extId: '8000001',
		name: 'Aachen Hbf', dbNames: ['Aachen Hbf'], countryCode: 'DE' },
	{ providerId: '8050500', searchId: '8050500', actualIds: ['8050500'], extId: '8000207',
		name: 'K\u00f6ln Hbf', dbNames: ['K\u00f6ln Hbf'], countryCode: 'DE' },
	{ providerId: '8001305', searchId: '8001305', actualIds: ['8001305'], extId: '8010085',
		name: 'Dresden Hbf', dbNames: ['Dresden Hbf'], countryCode: 'DE' },
	{ providerId: '8001311', searchId: '8001311', actualIds: ['8001311'], extId: '8010022',
		name: 'Bad Schandau', dbNames: ['Bad Schandau'], countryCode: 'DE' },
	{ providerId: '8500375', searchId: '8500375', actualIds: ['8500375'], extId: '8502113',
		name: 'Aarau', dbNames: ['Aarau'], countryCode: 'CH' },
	{ providerId: '8500689', searchId: '8500689', actualIds: ['8500689'], extId: '8505119',
		name: 'G\u00f6schenen', dbNames: ['G\u00f6schenen'], countryCode: 'CH' },
	{ providerId: '8500004', searchId: '8500004', actualIds: ['8500004'], extId: '8505004',
		name: 'Arth-Goldau', dbNames: ['Arth-Goldau'], countryCode: 'CH' },
	{ providerId: '8500521', searchId: '8500521', actualIds: ['8500521'], extId: '8505213',
		name: 'Bellinzona', dbNames: ['Bellinzona'], countryCode: 'CH' },
	{ providerId: '8500011', searchId: '8500011', actualIds: ['8500011'], extId: '8505300',
		name: 'Lugano', dbNames: ['Lugano'], countryCode: 'CH' },
	{ providerId: '8500360', searchId: '8500360', actualIds: ['8500360'], extId: '8505307',
		name: 'Chiasso', dbNames: ['Chiasso'], countryCode: 'CH' },
	{ providerId: '5455659', searchId: '5455659', actualIds: ['5455659'], extId: '5400003',
		name: 'Decin hl.n.', dbNames: ['Decin hl.n.', 'D\u011b\u010d\u00edn hl.n.'], countryCode: 'CZ' },
	{ providerId: '5453179', searchId: '5453179', actualIds: ['5453179'], extId: '5400019',
		name: 'Usti nad Labem hl.n.', dbNames: ['Usti nad Labem hl.n.', '\u00dast\u00ed nad Labem hl.n.'], countryCode: 'CZ' },
	{ providerId: '5457076', searchId: '5457076', actualIds: ['5457076'], extId: '5400014',
		name: 'Praha hl.n.', dbNames: ['Praha hl.n.'], countryCode: 'CZ' },
	{ providerId: '8300133', searchId: '8300133', actualIds: ['8300133'], extId: '8300056',
		name: 'Como S. Giovanni', dbNames: ['Como S. Giovanni', 'Como San Giovanni'], countryCode: 'IT' },
	{ providerId: '8300112', searchId: '8300112', actualIds: ['8300112'], extId: '8300047',
		name: 'Milano Porta Garibaldi', dbNames: ['Milano Porta Garibaldi'], countryCode: 'IT' },
]

// First day of the December 2026 timetable change.
const TIMETABLE_2027_START = '2026-12-13'

const ROUTES: readonly EuropeanSleeperNetworkRoute[] = [
	{
		id: '77ab1c5a-ea0b-4634-7cdd-08db0daabe3f', fromDay: '0001-01-01', untilDay: null,
		stops: [
			{ providerId: '8800104' }, { providerId: '8800210' }, { providerId: '8400526' },
			{ providerId: '8400530' }, { providerId: '8400280' }, { providerId: '8400058' },
			{ providerId: '8400055' }, { providerId: '8400173' }, { providerId: '8010100' },
			{ providerId: '8010110' }, { providerId: '8001305' }, { providerId: '8001311' },
			{ providerId: '5455659' }, { providerId: '5453179' }, { providerId: '5457076' },
		],
	},
	{
		id: 'c4c37ac1-a9dc-4ffa-a9ec-1acd0a8c9c16', fromDay: '2026-09-09', untilDay: null,
		stops: [
			{ providerId: '8800104' }, { providerId: '8800440' },
			{ providerId: '8800210', fromDay: TIMETABLE_2027_START },
			{ providerId: '8400131', fromDay: TIMETABLE_2027_START },
			{ providerId: '8400206', fromDay: TIMETABLE_2027_START },
			{ providerId: '8052101' }, { providerId: '8050500' }, { providerId: '8500375' },
			{ providerId: '8500004' }, { providerId: '8500689' }, { providerId: '8500521' },
			{ providerId: '8500011' }, { providerId: '8500360' }, { providerId: '8300133' },
			{ providerId: '8300112' },
		],
	},
	{
		id: 'c181e609-05b7-456a-bab6-4203dc2c3402', fromDay: '2026-03-26', untilDay: null,
		stops: [
			{ providerId: '8700015' },
			{ providerId: '8700433', fromDay: TIMETABLE_2027_START },
			{ providerId: '8700021' }, { providerId: '8800810' },
			{ providerId: '8800104' }, { providerId: '8800410' }, { providerId: '8020401' },
			{ providerId: '8010110' }, { providerId: '8010100' },
		],
	},
]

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

const stationByProviderId = (providerId: string): EuropeanSleeperNetworkStation | null =>
	STATIONS.find(station => station.providerId === providerId) ?? null

const validIsoDay = (value: string): boolean => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		return false
	}
	const parsed = Date.parse(`${value}T00:00:00Z`)
	return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

const exactStation = (station: Station): EuropeanSleeperNetworkStation | null => {
	const extId = stableExtId(station)
	const normalizedName = normalized(station.name)
	return STATIONS.find(candidate => candidate.extId === extId &&
		candidate.dbNames.some(name => normalized(name) === normalizedName)) ?? null
}

const routeContains = (
	route: EuropeanSleeperNetworkRoute,
	fromId: string,
	toId: string,
	isoDay: string | null,
): boolean => {
	if (isoDay && (route.fromDay > isoDay || route.untilDay !== null && route.untilDay < isoDay)) {
		return false
	}
	const available = route.stops.filter(stop => !isoDay || !stop.fromDay || stop.fromDay <= isoDay)
	return available.some(stop => stop.providerId === fromId) &&
		available.some(stop => stop.providerId === toId)
}

const germanyRelevant = (fromId: string, toId: string): boolean =>
	stationByProviderId(fromId)?.countryCode === 'DE' || stationByProviderId(toId)?.countryCode === 'DE'

/** Resolve a DB station only when both its stable id and measured name identify one exact stop. */
export const resolveEuropeanSleeperOperatorStation = (
	station: Station,
): ResolvedEuropeanSleeperOperatorStation | null => {
	const found = exactStation(station)
	if (!found) {
		return null
	}
	return {
		providerId: found.providerId,
		searchId: found.searchId,
		actualIds: [...found.actualIds],
		name: found.name,
		identity: {
			identifiers: [`eva:${found.extId}`, `db:${found.extId}`, `european-sleeper:${found.providerId}`],
			displayName: station.name,
		},
	}
}

/** Resolve an identity produced by this operator asset for the quote adapter. */
export const resolveEuropeanSleeperOperatorRequestStation = (
	identity: SellerStationIdentity,
): EuropeanSleeperStationRecord | null => {
	const prefix = 'european-sleeper:'
	const ids = identity.identifiers
		.filter(identifier => identifier.startsWith(prefix))
		.map(identifier => identifier.slice(prefix.length))
	if (ids.length !== 1) {
		return null
	}
	const found = stationByProviderId(ids[0] ?? '')
	return found ? { searchId: found.searchId, actualIds: [...found.actualIds], name: found.name } : null
}

/** Whether the official generated network contains a Germany-relevant pair on any current route. */
export const europeanSleeperPotentialPair = (fromId: string, toId: string): boolean =>
	fromId !== toId && germanyRelevant(fromId, toId) &&
	ROUTES.some(route => routeContains(route, fromId, toId, null))

/** Whether a Germany-relevant pair appears on an official route active on this exact day. */
export const europeanSleeperPairRunsOn = (
	fromId: string,
	toId: string,
	isoDay: string,
): boolean => validIsoDay(isoDay) && fromId !== toId &&
	germanyRelevant(fromId, toId) && ROUTES.some(route => routeContains(route, fromId, toId, isoDay))
