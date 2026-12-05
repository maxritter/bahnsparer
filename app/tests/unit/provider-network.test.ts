import { describe, expect, it } from 'vitest'
import {
	identifierValue, normalizedStationName, providerCountryRelevant,
	decodeStationCodes, mavStationCode, resolveAssetForIdentity, resolveAssetForStation, sbbStationId,
	sncfStationId, trenitaliaStationId, uicCountry, uicFromLid,
	type ProviderStationAsset,
} from '../../src/lib/provider-network.js'

const asset = (
	extId: string,
	code: string,
	name: string,
	countryCode: string,
): ProviderStationAsset => ({
	extId, code, name, countryCode, dbNames: [name], lat: 0, lon: 0,
})

const PRAHA = asset('5400014', '5457076', 'Praha hl.n.', 'CZ')
const BERLIN = asset('8011160', '8098160', 'Berlin Hbf', 'DE')
const BRNO = asset('5401001', '5401001', 'Brno hl.n.', 'CZ')
const ASSETS = [PRAHA, BERLIN, BRNO]

describe('the shared provider station name form', () => {
	it.each([
		['M\u00fcnchen Hbf', 'muenchen hbf'],
		['Pozna\u0144 G\u0142\u00f3wny', 'poznan glowny'],
		['D\u011b\u010d\u00edn hl.n.', 'decin hl n'],
		['Ba\u00dfstadt', 'bassstadt'],
	])('folds %s to one comparable form', (value, expected) => {
		expect(normalizedStationName(value)).toBe(expected)
	})
})

describe('resolving a DB station against a generated provider asset', () => {
	it('accepts the same station under every spelling DB returns for it', () => {
		// Measured 2026-09-02: int.bahn.de answers extId 5400014 with "Praha hl.n."
		// for a Czech query and "Prag Hbf" for a German one. The station id is the
		// identity; the display name is whatever the traveller happened to type.
		for (const name of ['Praha hl.n.', 'Prag Hbf', 'Praha hlavni nadrazi']) {
			expect(resolveAssetForStation({ id: 'A=1@O=x@', extId: '5400014', name }, ASSETS)).toBe(PRAHA)
		}
	})

	it('reads the stable id from a location handle when extId is missing', () => {
		expect(resolveAssetForStation(
			{ id: '5400014@p=1727', extId: '', name: 'Prag Hbf' }, ASSETS,
		)).toBe(PRAHA)
	})

	it('returns null for a station the provider network does not contain', () => {
		expect(resolveAssetForStation(
			{ id: 'A=1@O=x@', extId: '8000105', name: 'Frankfurt(Main)Hbf' }, ASSETS,
		)).toBeNull()
	})
})

describe('resolving a seller identity against a generated provider asset', () => {
	it('prefers the provider alias the identity already carries', () => {
		expect(resolveAssetForIdentity(
			{ identifiers: ['eva:8011160', 'cd:5457076'], displayName: 'Berlin Hbf' }, ASSETS, 'cd',
		)).toBe(PRAHA)
	})

	it('falls back to the DB station id when no provider alias is present', () => {
		expect(resolveAssetForIdentity(
			{ identifiers: ['eva:8011160', 'db:8011160'], displayName: 'Berlin Hbf' }, ASSETS, 'cd',
		)).toBe(BERLIN)
	})

	it('returns null when neither identifier names a station in the network', () => {
		expect(resolveAssetForIdentity(
			{ identifiers: ['eva:8000105'], displayName: 'Frankfurt(Main)Hbf' }, ASSETS, 'cd',
		)).toBeNull()
	})

	it('reads one prefixed identifier and ignores the others', () => {
		const identity = { identifiers: ['eva:8011160', 'cd:5457076'], displayName: 'Berlin Hbf' }
		expect(identifierValue(identity, 'cd')).toBe('5457076')
		expect(identifierValue(identity, 'pkp')).toBeNull()
	})
})

describe('the provider home country gate', () => {
	it('serves a pair that touches the country the shop sells from', () => {
		expect(providerCountryRelevant(BERLIN, PRAHA, 'CZ')).toBe(true)
		expect(providerCountryRelevant(PRAHA, BERLIN, 'CZ')).toBe(true)
		expect(providerCountryRelevant(PRAHA, BRNO, 'CZ')).toBe(true)
	})

	it('refuses a pair that never enters the provider country', () => {
		const frankfurt = asset('8000105', '8011068', 'Frankfurt(Main)Hbf', 'DE')
		expect(providerCountryRelevant(BERLIN, frankfurt, 'CZ')).toBe(false)
	})

	it('refuses a journey that starts and ends at the same station', () => {
		expect(providerCountryRelevant(PRAHA, PRAHA, 'CZ')).toBe(false)
	})
})

describe('the international station code DB carries in its own handles', () => {
	it('reads the code out of a location handle', () => {
		expect(uicFromLid('A=1@O=Wien Hbf@X=16377114@Y=48185103@U=80@L=8103000@p=178@i=U\u00d7008101003@'))
			.toBe('008101003')
	})

	it('reads the code out of a stop handle inside a journey', () => {
		expect(uicFromLid('A=1@O=Berlin Hbf@X=13369549@Y=52525589@U=80@L=8098160@i=U\u00d7008031922@'))
			.toBe('008031922')
	})

	it('returns null for a handle that carries no code', () => {
		expect(uicFromLid('A=1@O=Berlin Hbf@X=13369549@Y=52525589@U=80@L=8011160@')).toBeNull()
		expect(uicFromLid('')).toBeNull()
	})

	it('names the country the code belongs to', () => {
		expect(uicCountry('008101003')).toBe('AT')
		expect(uicCountry('005457076')).toBe('CZ')
		expect(uicCountry('008065969')).toBe('DE')
		expect(uicCountry('005103360')).toBe('PL')
		expect(uicCountry('005510017')).toBe('HU')
		expect(uicCountry('007403751')).toBe('SE')
		expect(uicCountry('009999999')).toBeNull()
		expect(uicCountry('12345')).toBeNull()
	})

	it.each([
		// Measured 2026-09-02: each of these is the code the shop itself uses.
		['008101003', 'Wien Hbf'],
		['005510017', 'Budapest-Keleti'],
		['008020347', 'M\u00fcnchen Hbf'],
		['008101114', 'Salzburg Hbf'],
	])('hands %s to MAV exactly as its own station list writes it', code => {
		expect(mavStationCode(code)).toBe(code)
	})

	it('writes the same code the way every other shop writes it', () => {
		expect(sbbStationId('008011068')).toBe('8011068')
		expect(sncfStationId('008011068')).toBe('RESARAIL_STA_8011068')
		expect(trenitaliaStationId('008301700')).toBe('830001700')
		expect(trenitaliaStationId('008020347')).toBe('800020347')
	})

	it('refuses a code that is not one station identity', () => {
		expect(mavStationCode('80203')).toBeNull()
		expect(sbbStationId('')).toBeNull()
		expect(sncfStationId('abc')).toBeNull()
		expect(trenitaliaStationId('0080203470')).toBeNull()
	})
})

describe('a provider network shipped as one encoded line', () => {
	it('reads back exactly the codes the generator wrote', () => {
		// The generator writes base36 gaps; a station is either in the network or
		// it is not, and a decoding slip would silently shrink it.
		expect([...decodeStationCodes('3a3k1,1hsze,1q8g')])
			.toEqual(['005510017', '008020347', '008101003'])
	})

	it('reads an empty network as no stations at all', () => {
		expect(decodeStationCodes('').size).toBe(0)
	})

	it.each(['!', '0', '3a3k1,0', 'zzzzzzzzzz'])('fails a corrupt network closed: %s', encoded => {
		expect(decodeStationCodes(encoded).size).toBe(0)
	})
})
