import { describe, expect, it } from 'vitest'
import { parseGeoQuery } from '../../src/lib/geo-query.js'

describe('parseGeoQuery', () => {
	it('reads a bare lat,lon pair that carries decimals', () => {
		expect(parseGeoQuery('53.43, 14.53')).toEqual({ lat: 53.43, lon: 14.53, label: 'dieser Koordinate' })
		expect(parseGeoQuery('52.5251 13.3694')).toMatchObject({ lat: 52.5251, lon: 13.3694 })
	})

	it('does not misread a platform pair, integers, or a name as a coordinate', () => {
		expect(parseGeoQuery('8 12')).toBeNull()
		expect(parseGeoQuery('53, 14')).toBeNull()
		expect(parseGeoQuery('Berlin Hbf')).toBeNull()
		expect(parseGeoQuery('')).toBeNull()
	})

	it('rejects the null island', () => {
		expect(parseGeoQuery('0.0, 0.0')).toBeNull()
		expect(parseGeoQuery('geo:0,0')).toBeNull()
	})

	it('reads a geo: URI, with a q= override winning over a 0,0 placeholder', () => {
		expect(parseGeoQuery('geo:52.52,13.37')).toMatchObject({ lat: 52.52, lon: 13.37 })
		expect(parseGeoQuery('geo:0,0?q=52.52,13.37(Berlin)')).toMatchObject({ lat: 52.52, lon: 13.37, label: 'Berlin' })
	})

	it('reads Google Maps @-centre, q= param, and the precise !3d!4d place', () => {
		expect(parseGeoQuery('https://www.google.com/maps/@52.5,13.4,15z')).toMatchObject({ lat: 52.5, lon: 13.4 })
		expect(parseGeoQuery('https://maps.google.com/?q=48.137,11.575')).toMatchObject({ lat: 48.137, lon: 11.575 })
		expect(parseGeoQuery('https://www.google.com/maps/place/Berlin+Hbf/@52.525,13.369,17z/data=!3d52.5251!4d13.3694'))
			.toMatchObject({ lat: 52.5251, lon: 13.3694, label: 'Berlin Hbf' })
	})

	it('reads an OpenStreetMap marker or map fragment', () => {
		expect(parseGeoQuery('https://www.openstreetmap.org/?mlat=52.52&mlon=13.37#map=15/52.52/13.37'))
			.toMatchObject({ lat: 52.52, lon: 13.37 })
		expect(parseGeoQuery('https://www.openstreetmap.org/#map=12/48.1372/11.5755'))
			.toMatchObject({ lat: 48.1372, lon: 11.5755 })
	})

	it('reads an Organic Maps / ll= link, incl. ccp= and a %2C separator', () => {
		expect(parseGeoQuery('https://omaps.app/route?ll=52.5,13.4&x=1')).toMatchObject({ lat: 52.5, lon: 13.4 })
		expect(parseGeoQuery('https://magicearth.com/?ccp=48.14%2C11.58')).toMatchObject({ lat: 48.14, lon: 11.58 })
		// A longitude starting with 2 stays whole: the separator is ',' or '%2C', not a set of characters.
		expect(parseGeoQuery('https://omaps.app/route?ll=48.1,22.5')).toMatchObject({ lat: 48.1, lon: 22.5 })
		expect(parseGeoQuery('https://magicearth.com/?ccp=48.1%2C22.5')).toMatchObject({ lat: 48.1, lon: 22.5 })
	})

	it('does not read an ll=/ccp= pair from a non-map URL', () => {
		expect(parseGeoQuery('https://example.com/x?ll=52.5,13.4')).toBeNull()
	})

	it('rejects a German date+time written with dots', () => {
		expect(parseGeoQuery('12.08 14.30')).toBeNull()
		expect(parseGeoQuery('01.01 00.00')).toBeNull()
		// but a real German coordinate (latitude well above 31) is still read
		expect(parseGeoQuery('52.52 13.37')).toMatchObject({ lat: 52.52, lon: 13.37 })
	})
})
