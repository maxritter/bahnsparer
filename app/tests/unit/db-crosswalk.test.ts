import { describe, expect, it } from 'vitest'
import {
	buildCrosswalk, distinctiveTokens, matchProviderStation, type DbCandidate,
} from '../../scripts/stations/db-crosswalk.mjs'

const db = (extId: string, name: string, lat: number, lon: number): DbCandidate =>
	({ extId, name, lat, lon })

describe('the distinctive part of a station name', () => {
	it.each([
		['Praha hl.n.', ['praha']],
		['Warszawa Centralna', ['warszawa']],
		['Warszawa Wschodnia', ['warszawa', 'wschodnia']],
		['Malm\u00f6 C', ['malmoe']],
		['Budapest-Keleti', ['budapest', 'keleti']],
	])('reduces %s to what actually names the station', (name, expected) => {
		expect(distinctiveTokens(name)).toEqual(expected)
	})
})

describe('matching one provider station to one DB station', () => {
	const praha = { code: '5457076', name: 'Praha hl.n.', lat: 50.083057, lon: 14.436038 }

	it('takes the candidate whose name is the same name', () => {
		expect(matchProviderStation(praha, [
			db('5400206', 'Praha Masarykovo n.', 50.08777, 14.434195),
			db('5400014', 'Praha hl.n.', 50.083057, 14.436038),
		])).toMatchObject({ status: 'matched', extId: '5400014', evidence: 'exact-name' })
	})

	it('accepts one nearby station the provider spells differently', () => {
		expect(matchProviderStation(
			{ code: '740000003', name: 'Malm\u00f6 C', lat: 55.60927, lon: 13.00088 },
			[db('7400004', 'Malm\u00f6 Central', 55.60927, 13.00088)],
		)).toMatchObject({ status: 'matched', extId: '7400004', evidence: 'same-place' })
	})

	it('refuses a different station in the same city', () => {
		expect(matchProviderStation(praha, [
			db('5400206', 'Praha Masarykovo n.', 50.08777, 14.434195),
		]).status).toBe('no-match')
	})

	it('never weighs a same-named station in another town', () => {
		expect(matchProviderStation(
			{ code: 'X', name: 'Neustadt', lat: 49.35, lon: 8.14 },
			[db('8000284', 'Neustadt', 53.36, 11.57)],
		).status).toBe('no-candidate')
	})

	it('refuses two candidates it cannot tell apart', () => {
		expect(matchProviderStation(praha, [
			db('5400014', 'Praha hl.n.', 50.083057, 14.436038),
			db('5499014', 'Praha hl.n.', 50.083157, 14.436138),
		]).status).toBe('ambiguous')
	})

	it('reports a station DB does not know at all', () => {
		expect(matchProviderStation(praha, []).status).toBe('no-candidate')
	})
})

describe('building a crosswalk from a provider station list', () => {
	it('keeps every identified station and records every dropped one', async () => {
		const locations = async (query: string) => query.includes('Praha') || query === '5400014'
			? [db('5400014', 'Praha hl.n.', 50.083057, 14.436038)]
			: []
		const { rows, dropped } = await buildCrosswalk([
			{ code: '5457076', name: 'Praha hl.n.', lat: 50.083057, lon: 14.436038, countryCode: 'CZ' },
			{ code: '9999999', name: 'Nirgendwo', lat: 0, lon: 0, countryCode: 'CZ' },
		], { locations })

		expect(rows).toEqual([{
			extId: '5400014',
			dbNames: ['Praha hl.n.'],
			code: '5457076',
			name: 'Praha hl.n.',
			lat: 50.083057,
			lon: 14.436038,
			countryCode: 'CZ',
			evidence: 'exact-name',
		}])
		expect(dropped).toEqual([
			{ code: '9999999', name: 'Nirgendwo', status: 'no-candidate', candidates: [] },
		])
	})

	it('never maps two provider stations onto one DB station', async () => {
		const locations = async () => [db('5400014', 'Praha hl.n.', 50.083057, 14.436038)]
		const { rows, dropped } = await buildCrosswalk([
			{ code: 'a', name: 'Praha hl.n.', lat: 50.083057, lon: 14.436038, countryCode: 'CZ' },
			{ code: 'b', name: 'Praha hl.n.', lat: 50.083057, lon: 14.436038, countryCode: 'CZ' },
		], { locations })

		expect(rows).toHaveLength(1)
		expect(dropped).toEqual([
			{ code: 'b', name: 'Praha hl.n.', status: 'duplicate-db-station', candidates: ['5400014'] },
		])
	})
})
