// The measured cross-system station table shared by the seller station resolvers.
// Only measured stations are listed; an unmeasured name receives no alias.

import type { SellerStationIdentity } from './seller-match.js'

export interface StationEvidence {
	extId: string
	names: readonly string[]
	aliases: readonly string[]
}

export const BERLIN_HBF = 'Berlin Hbf'
export const KARLSRUHE_HBF = 'Karlsruhe Hbf'
export const BRUXELLES_MIDI = 'Bruxelles Midi'
export const STOCKHOLM_CENTRAL = 'Stockholm Central'
const VERONA_PORTA_NUOVA = 'Verona Porta Nuova'
const MILANO_CENTRALE = 'Milano Centrale'
const MUENCHEN_HBF_ALIASES = ['trenitalia:800020347', 'oebb:8000261']
const VERONA_ALIASES = ['trenitalia:830002430']
const MILANO_ALIASES = ['sbb:8301700', 'trenitalia:830001700']
const BRUXELLES_NAMES = [BRUXELLES_MIDI, 'Brussels Midi']
const BRUXELLES_ALIASES = ['european-sleeper:8800104']
const STOCKHOLM_ALIASES = ['snalltaget:740000001']

export const STATIONS: readonly StationEvidence[] = [
	{ extId: '8011160', names: [BERLIN_HBF], aliases: [
		'cd:8098160', 'pkp:8011160', 'european-sleeper:8010100', 'snalltaget:800010100',
	] },
	{ extId: '8098160', names: [BERLIN_HBF, 'Berlin Hbf (tief)'], aliases: ['cd:8098160'] },
	{ extId: '5400014', names: ['Praha hl.n.'], aliases: ['cd:5457076'] },
	{ extId: '8000261', names: ['M\u00fcnchen Hbf', 'Muenchen Hbf'], aliases: MUENCHEN_HBF_ALIASES },
	{ extId: '8098262', names: ['M\u00fcnchen Hbf Gl.5-10'], aliases: MUENCHEN_HBF_ALIASES },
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
	{ extId: '8500010', names: ['Basel SBB'], aliases: ['sbb:8500010', 'trenitalia:850000010'] },
	{ extId: '8000191', names: [KARLSRUHE_HBF], aliases: ['sbb:8014228', 'sncf:RESARAIL_STA_8014229'] },
	{ extId: '8700011', names: ['Paris Est', 'Paris Gare de l\'Est'], aliases: [
		'sncf:RESARAIL_STA_8711300',
	] },
	{ extId: '8302430', names: [VERONA_PORTA_NUOVA], aliases: VERONA_ALIASES },
	{ extId: '8300120', names: [VERONA_PORTA_NUOVA], aliases: VERONA_ALIASES },
	{ extId: '8300046', names: [MILANO_CENTRALE], aliases: MILANO_ALIASES },
	{ extId: '8300053', names: [MILANO_CENTRALE], aliases: MILANO_ALIASES },
	{ extId: '8800104', names: BRUXELLES_NAMES, aliases: BRUXELLES_ALIASES },
	{ extId: '8800004', names: BRUXELLES_NAMES, aliases: BRUXELLES_ALIASES },
	{ extId: '740000001', names: [STOCKHOLM_CENTRAL], aliases: STOCKHOLM_ALIASES },
	{ extId: '7400002', names: [STOCKHOLM_CENTRAL], aliases: STOCKHOLM_ALIASES },
	{ extId: '8000320', names: ['Rosenheim'], aliases: ['trenitalia:800020174'] },
	{ extId: '8100001', names: ['Kufstein'], aliases: ['trenitalia:810002184'] },
	{ extId: '8100108', names: ['Innsbruck Hbf'], aliases: ['trenitalia:810001187'] },
	{ extId: '8300092', names: ['Brennero/Brenner', 'Brennero Brenner'], aliases: ['trenitalia:830002001'] },
	{ extId: '8300084', names: ['Bolzano/Bozen', 'Bolzano Bozen'], aliases: ['trenitalia:830002026'] },
	{ extId: '8300101', names: ['Trento'], aliases: ['trenitalia:830002038'] },
	{ extId: '8300098', names: ['Padova'], aliases: ['trenitalia:830002581'] },
	{ extId: '8300094', names: ['Venezia Santa Lucia', 'Venezia S. Lucia'], aliases: ['trenitalia:830002593'] },
	{ extId: '8300217', names: ['Bologna Centrale'], aliases: ['trenitalia:830005043'] },
	{ extId: '8300151', names: ['Firenze S.M.N.', 'Firenze S. M. Novella', 'Firenze Santa Maria Novella'], aliases: ['trenitalia:830006421'] },
	{ extId: '8300263', names: ['Roma Termini'], aliases: ['trenitalia:830008409'] },
]

/** The cross-system identity of a measured station, under the given display name. */
export const stationIdentity = (station: StationEvidence, displayName = station.names[0]): SellerStationIdentity => ({
	identifiers: [`eva:${station.extId}`, `db:${station.extId}`, ...station.aliases],
	displayName,
})

export const stationByExtId = (extId: string): StationEvidence | undefined =>
	STATIONS.find(station => station.extId === extId)

export const identifierValue = (station: SellerStationIdentity, prefix: string): string | undefined =>
	station.identifiers.find(identifier => identifier.startsWith(prefix))?.slice(prefix.length)

export const isDigits = (value: string | null): value is string => value !== null && /^\d+$/.test(value)

export const normalized = (value: string): string => value
	.toLowerCase()
	.replaceAll('\u00e4', 'ae')
	.replaceAll('\u00f6', 'oe')
	.replaceAll('\u00fc', 'ue')
	.replaceAll('\u00df', 'ss')
	.normalize('NFKD')
	.replaceAll(/[\u0300-\u036f]/g, '')
	.replaceAll(/[^a-z0-9]+/g, ' ')
	.trim()

export const evidenceFor = (extId: string, name: string): StationEvidence | null => {
	const found = STATIONS.find(station => station.extId === extId)
	if (!found) {
		return null
	}
	const actual = normalized(name)
	return found.names.some(candidate => normalized(candidate) === actual) ? found : null
}

export const aliasId = (station: SellerStationIdentity, provider: string): string | null =>
	identifierValue(station, `${provider}:`) ?? null

export const reverseIdentity = (provider: string, id: string): SellerStationIdentity | null => {
	const alias = `${provider}:${id}`
	const station = STATIONS.find(candidate => candidate.aliases.includes(alias))
	return station ? stationIdentity(station) : null
}
