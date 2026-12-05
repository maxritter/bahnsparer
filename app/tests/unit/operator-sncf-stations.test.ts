import { describe, expect, it } from 'vitest'
import {
	resolveSncfOperatorRequestStation, resolveSncfOperatorReturnedStation,
	sncfOperatorRouteServed,
} from '../../src/lib/operator-sncf-stations.js'

const identity = (extId: string, name: string) => ({
	identifiers: [`eva:${extId}`, `db:${extId}`],
	displayName: name,
})

describe('SNCF Connect independent journey stations', () => {
	it.each([
		['8000105', 'Frankfurt(Main)Hbf', 'RESARAIL_STA_8011068', 'Frankfurt Am Main Hbf'],
		['8000191', 'Karlsruhe Hbf', 'RESARAIL_STA_8014229', 'Karlsruhe Hbf'],
		['8000096', 'Stuttgart Hbf', 'RESARAIL_STA_8029034', 'Stuttgart Hbf'],
		['8000244', 'Mannheim Hbf', 'RESARAIL_STA_8014008', 'Mannheim Hbf'],
		['8000323', 'Saarbr\u00fccken Hbf', 'RESARAIL_STA_8025391', 'Saarbrucken Hbf'],
		['8000261', 'M\u00fcnchen Hbf', 'RESARAIL_STA_8020347', 'Munchen Hbf'],
		['8700011', 'Paris Est', 'RESARAIL_STA_8711300', 'Paris Est'],
	])('resolves exact DB station %s to the live Connect identity', (
		extId, name, id, resultLabel,
	) => {
		expect(resolveSncfOperatorRequestStation(identity(extId, name))).toMatchObject({
			id, resultLabel,
		})
		expect(resolveSncfOperatorReturnedStation(resultLabel)).toMatchObject({
			identifiers: expect.arrayContaining([`eva:${extId}`, `sncf:${id}`]),
		})
	})

	it('rejects name mismatches and non-station labels', () => {
		expect(resolveSncfOperatorRequestStation(identity('8000261', 'M\u00fcnchen Ost'))).toBeNull()
		expect(resolveSncfOperatorReturnedStation('Paris')).toBeNull()
	})

	it('enables only live-proven direct Paris corridors', () => {
		const paris = resolveSncfOperatorRequestStation(identity('8700011', 'Paris Est'))!
		const frankfurt = resolveSncfOperatorRequestStation(identity('8000105', 'Frankfurt(Main)Hbf'))!
		const stuttgart = resolveSncfOperatorRequestStation(identity('8000096', 'Stuttgart Hbf'))!
		const munich = resolveSncfOperatorRequestStation(identity('8000261', 'M\u00fcnchen Hbf'))!
		const mannheim = resolveSncfOperatorRequestStation(identity('8000244', 'Mannheim Hbf'))!

		expect(sncfOperatorRouteServed(frankfurt, paris)).toBe(true)
		expect(sncfOperatorRouteServed(paris, stuttgart)).toBe(true)
		expect(sncfOperatorRouteServed(munich, paris)).toBe(true)
		expect(sncfOperatorRouteServed(paris, mannheim)).toBe(true)
		expect(sncfOperatorRouteServed(frankfurt, stuttgart)).toBe(false)
		expect(sncfOperatorRouteServed(munich, mannheim)).toBe(false)
	})
})
