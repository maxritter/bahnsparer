import { describe, expect, it } from 'vitest'
import {
	NIGHTJET_EN_NUMBERS, resolveNightjetRoute, resolveNightjetStation,
} from '../../src/lib/operator-nightjet-stations.js'
import type { Station } from '../../src/lib/types.js'

const station = (extId: string, name: string, lat?: number, lon?: number): Station => ({
	id: extId,
	extId,
	name,
	...(lat !== undefined && lon !== undefined ? { lat, lon } : {}),
})

const HAMBURG = station('8002549', 'Hamburg Hbf', 53.5527, 10.0069)
const BERLIN = station('8011160', 'Berlin Hbf', 52.5256, 13.3695)
const MUENCHEN_HBF = station('8000261', 'M\u00fcnchen Hbf', 48.1402, 11.5583)
const MUENCHEN_OST = station('8000262', 'M\u00fcnchen Ost', 48.1274, 11.6045)
const KOELN = station('8000207', 'K\u00f6ln Hbf', 50.9431, 6.9587)
const STUTTGART = station('8000096', 'Stuttgart Hbf', 48.7841, 9.1816)
const WIEN = station('8103000', 'Wien Hbf', 48.1850, 16.3780)
const INNSBRUCK = station('8100108', 'Innsbruck Hbf', 47.2630, 11.4010)
const ZUERICH = station('8503000', 'Z\u00fcrich HB', 47.3782, 8.5402)
const ROM_TIBURTINA = station('8300262', 'Roma Tiburtina', 41.9108, 12.5309)
const ROM_TERMINI = station('8300263', 'Roma Termini', 41.9009, 12.5020)
const VENEDIG = station('8300094', 'Venezia Santa Lucia', 45.4414, 12.3205)
const AMSTERDAM = station('8400058', 'Amsterdam Centraal', 52.3792, 4.8994)
const BRUESSEL = station('8800004', 'Bruxelles Midi', 50.8354, 4.3357)

describe('Nightjet station and route resolution', () => {
	it('resolves core European night-train corridors directly by EVA id', () => {
		const hamWien = resolveNightjetRoute(HAMBURG, WIEN)
		expect(hamWien?.trains.map(train => train.trainNumber)).toContain('NJ 491')

		const berWien = resolveNightjetRoute(BERLIN, WIEN)
		expect(berWien?.from.id).toBe('8098160')
		expect(berWien?.trains.map(train => train.trainNumber)).toContain('NJ 457')

		const berZuerich = resolveNightjetRoute(BERLIN, ZUERICH)
		expect(berZuerich?.trains.map(train => train.trainNumber)).toContain('NJ 408')

		const hamZuerich = resolveNightjetRoute(HAMBURG, ZUERICH)
		expect(hamZuerich?.trains.map(train => train.trainNumber)).toContain('NJ 471')

		const mucRom = resolveNightjetRoute(MUENCHEN_HBF, ROM_TIBURTINA)
		expect(mucRom?.trains.map(train => train.trainNumber)).toContain('NJ 295')

		const mucOstVen = resolveNightjetRoute(MUENCHEN_OST, VENEDIG)
		expect(mucOstVen?.trains.map(train => train.trainNumber)).toContain('NJ 237')

		const stuVen = resolveNightjetRoute(STUTTGART, VENEDIG)
		expect(stuVen?.trains.map(train => train.trainNumber)).toContain('NJ 237')

		const koeWien = resolveNightjetRoute(KOELN, WIEN)
		expect(koeWien?.trains.map(train => train.trainNumber)).toContain('NJ 40421')

		const amsInnsbruck = resolveNightjetRoute(AMSTERDAM, INNSBRUCK)
		expect(amsInnsbruck?.trains.map(train => train.trainNumber)).toContain('NJ 421')

		const bruWien = resolveNightjetRoute(BRUESSEL, WIEN)
		expect(bruWien?.trains.map(train => train.trainNumber)).toContain('NJ 469')
	})

	it('resolves stations by coordinates and exonyms when no numeric EVA id is present', () => {
		const synthBerlin = station('berlin', 'Berlin Hbf', 52.5256, 13.3695)
		const synthVenice = station('venice', 'Venezia Santa Lucia', 45.4414, 12.3205)
		const synthBrussels = station('brussels', 'Bruxelles Midi', 50.8354, 4.3357)
		expect(resolveNightjetStation(synthBerlin)?.id).toBe('8098160')
		expect(resolveNightjetStation(synthVenice)?.id).toBe('8300094')
		expect(resolveNightjetStation(synthBrussels)?.id).toBe('8800004')
	})

	it('never cross-matches distinct stations in the same city or car-loading terminals', () => {
		// NJ 237 stops at Muenchen Ost, not Muenchen Hbf.
		expect(resolveNightjetRoute(MUENCHEN_HBF, VENEDIG)).toBeNull()
		// Roma Termini is 2.6 km from Roma Tiburtina and has a conflicting qualifier.
		expect(resolveNightjetStation(ROM_TERMINI)).toBeNull()
		// Hamburg Dammtor must not match Hamburg Hbf when coordinates are close.
		expect(resolveNightjetStation(station('h-dammtor', 'Hamburg Dammtor', 53.553, 10.006))?.id)
			.toBe('8002548')
		// Car-loading Autoreisezuganlage terminal is excluded from passenger stops.
		expect(resolveNightjetStation(station('8100004', 'Wien Hbf (Autoreisezuganlage)', 48.1779, 16.3910)))
			.toBeNull()
		// Unserved pairs return null network-free.
		expect(resolveNightjetRoute(BERLIN, MUENCHEN_HBF)).toBeNull()
		expect(resolveNightjetRoute(WIEN, WIEN)).toBeNull()
	})

	it('exports Nightjet-sold EuroNight numbers without claiming unrelated EN trains', () => {
		expect(NIGHTJET_EN_NUMBERS.has('40237')).toBe(true)
		expect(NIGHTJET_EN_NUMBERS.has('50237')).toBe(true)
		expect(NIGHTJET_EN_NUMBERS.has('345')).toBe(false)
	})
})
