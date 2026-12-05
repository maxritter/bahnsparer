import { describe, expect, it } from 'vitest'
import { ageLabel, monthLabel, stationTypeLabel, travellerName } from '../../src/lib/labels.js'

const DAY = 86_400_000
const NOW = Date.parse('2026-08-06T12:00:00Z')

describe('how old a stored fare is', () => {
	it('names today and yesterday rather than counting to one', () => {
		expect(ageLabel(NOW, NOW)).toBe('heute')
		expect(ageLabel(NOW - 3 * 3600_000, NOW)).toBe('heute')
		expect(ageLabel(NOW - DAY, NOW)).toBe('gestern')
	})

	it('counts days up to a week, then weeks', () => {
		expect(ageLabel(NOW - 3 * DAY, NOW)).toBe('vor 3 Tagen')
		expect(ageLabel(NOW - 6 * DAY, NOW)).toBe('vor 6 Tagen')
		expect(ageLabel(NOW - 7 * DAY, NOW)).toBe('vor 1 Woche')
		expect(ageLabel(NOW - 21 * DAY, NOW)).toBe('vor 3 Wochen')
	})

	it('does not read a clock skew as the future', () => {
		// A stored timestamp can sit slightly ahead of `now` after a device clock
		// change, and "vor -1 Tagen" is the kind of thing users screenshot.
		expect(ageLabel(NOW + 60_000, NOW)).toBe('heute')
	})
})

describe('naming the month a statistic covers', () => {
	it('turns a bare YYYY-MM into words', () => {
		expect(monthLabel('2026-01')).toBe('Jan 2026')
		expect(monthLabel('2026-12')).toBe('Dez 2026')
	})

	it('hands back anything it cannot read, rather than "undefined 2026"', () => {
		expect(monthLabel('2026-13')).toBe('2026-13')
		expect(monthLabel('kaputt')).toBe('kaputt')
	})
})

describe('a station type from the products DB lists for it', () => {
	it('names long-distance, regional and the mixed Fern- und S-Bahn case', () => {
		expect(stationTypeLabel(['ICE', 'EC_IC', 'REGIONAL', 'BUS'])).toBe('Fernverkehr')
		expect(stationTypeLabel(['ICE', 'SBAHN', 'REGIONAL'])).toBe('Fern- und S-Bahn')
		expect(stationTypeLabel(['REGIONAL', 'BUS'])).toBe('Regionalverkehr')
		expect(stationTypeLabel(['SBAHN', 'BUS'])).toBe('S-Bahn')
		expect(stationTypeLabel(['BUS'])).toBe('Bus')
	})

	it('says nothing when DB provided nothing', () => {
		expect(stationTypeLabel(undefined)).toBeNull()
		expect(stationTypeLabel([])).toBeNull()
		expect(stationTypeLabel(['SOMETHING_NEW'])).toBeNull()
	})
})

describe('one traveller named on their own row', () => {
	it('uses the singular product word, not the age band', () => {
		expect(travellerName('ERWACHSENER')).toBe('Erwachsener')
		expect(travellerName('KIND')).toBe('Kind')
		expect(travellerName('HUND')).toBe('Hund')
	})
})
