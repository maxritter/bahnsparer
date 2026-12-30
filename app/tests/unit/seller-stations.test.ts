import { describe, expect, it } from 'vitest'
import {
	measuredSellerStationAliases, resolveMavRequestStation, resolveMeasuredCdRoute, resolvePkpRequestStation,
	resolvePkpReturnedStation, resolveSbbRequestStation, resolveSbbReturnedStation,
	resolveEuropeanSleeperRequestStation, resolveSnalltagetRequestStation,
	resolveOebbRequestStation,
	resolveTrenitaliaRequestStation, resolveTrenitaliaReturnedStation,
} from '../../src/lib/seller-stations.js'
import { makeSellerQuoteRequest } from '../support/factories.js'

describe('measured seller station aliases', () => {
	it('adds only name-confirmed provider ids', () => {
		expect(measuredSellerStationAliases('8000261', 'M\u00fcnchen Hbf')).toEqual([
			'trenitalia:800020347', 'oebb:8000261',
		])
		expect(measuredSellerStationAliases('8000261', 'M\u00fcnchen Ost')).toEqual([])
		expect(measuredSellerStationAliases('8098160', 'Berlin Hbf')).toContain('cd:8098160')
		expect(resolveOebbRequestStation({
			identifiers: ['eva:8098262', 'oebb:8000261'], displayName: 'M\u00fcnchen Hbf Gl.5-10',
		})).toMatchObject({ searchNumber: 8000261, eva: 8098262 })
		expect(measuredSellerStationAliases('unknown', 'M\u00fcnchen Hbf')).toEqual([])
	})

	it('resolves the measured night-train booking identities', () => {
		const gesundbrunnen = {
			identifiers: ['european-sleeper:8010102'], displayName: 'Berlin Gesundbrunnen',
		}
		expect(resolveEuropeanSleeperRequestStation(gesundbrunnen)).toEqual({
			searchId: '8010100', actualIds: ['8010102'], name: 'Berlin Gesundbrunnen',
		})
		expect(resolveSnalltagetRequestStation({
			identifiers: ['snalltaget:800010100'], displayName: 'Berlin Hbf',
		})).toEqual({ searchValue: 'Berlin', uicCode: '800010100', name: 'Berlin Hbf' })
		expect(measuredSellerStationAliases('8800104', 'Bruxelles Midi'))
			.toContain('european-sleeper:8800104')
		expect(measuredSellerStationAliases('8800004', 'Bruxelles Midi'))
			.toContain('european-sleeper:8800104')
		expect(measuredSellerStationAliases('740000001', 'Stockholm Central'))
			.toContain('snalltaget:740000001')
		expect(measuredSellerStationAliases('7400002', 'Stockholm Central'))
			.toContain('snalltaget:740000001')
	})

	it('reuses the measured full night-train networks beyond the original showcase stations', () => {
		const amsterdam = {
			identifiers: ['eva:8400058', ...measuredSellerStationAliases('8400058', 'Amsterdam Centraal')],
			displayName: 'Amsterdam Centraal',
		}
		expect(resolveEuropeanSleeperRequestStation(amsterdam)).toEqual({
			searchId: '8400058', actualIds: ['8400058'], name: 'Amsterdam Centraal',
		})
		const hamburg = {
			identifiers: ['eva:8002549', ...measuredSellerStationAliases('8002549', 'Hamburg Hbf')],
			displayName: 'Hamburg Hbf',
		}
		expect(resolveSnalltagetRequestStation(hamburg)).toEqual({
			searchValue: 'Hamburg', uicCode: '800020400', name: 'Hamburg Hbf',
		})
		expect(measuredSellerStationAliases('8400058', 'Amsterdam Sloterdijk')).toEqual([])
		expect(measuredSellerStationAliases('8002549', 'Hamburg-Altona')).toEqual([])
	})

	it('resolves SBB, PKP and Trenitalia request and response identities', () => {
		const frankfurt = {
			identifiers: ['eva:8000105', 'sbb:8011068', 'trenitalia:800011068'],
			displayName: 'Frankfurt (Main) Hbf',
		}
		expect(resolveSbbRequestStation(frankfurt)).toEqual({ id: '8011068', name: 'Frankfurt (Main) Hbf' })
		expect(resolveSbbReturnedStation('8011068', 'Frankfurt (Main) Hbf')?.identifiers)
			.toContain('eva:8000105')
		expect(resolveTrenitaliaRequestStation(frankfurt)?.id).toBe(800011068)
		expect(resolveTrenitaliaReturnedStation('Frankfurt(Main)Hbf')?.identifiers)
			.toContain('trenitalia:800011068')
		expect(measuredSellerStationAliases('8300120', 'Verona Porta Nuova'))
			.toContain('trenitalia:830002430')
		expect(measuredSellerStationAliases('8000320', 'Rosenheim'))
			.toContain('trenitalia:800020174')
		expect(measuredSellerStationAliases('8100108', 'Innsbruck Hbf'))
			.toContain('trenitalia:810001187')
		expect(measuredSellerStationAliases('8300084', 'Bolzano/Bozen'))
			.toContain('trenitalia:830002026')
		expect(measuredSellerStationAliases('8300217', 'Bologna Centrale'))
			.toContain('trenitalia:830005043')
		expect(measuredSellerStationAliases('8300094', 'Venezia Santa Lucia'))
			.toContain('trenitalia:830002593')
		expect(measuredSellerStationAliases('8300151', 'Firenze S.M.N.'))
			.toContain('trenitalia:830006421')
		expect(measuredSellerStationAliases('8300263', 'Roma Termini'))
			.toContain('trenitalia:830008409')
		expect(measuredSellerStationAliases('8500010', 'Basel SBB'))
			.toContain('trenitalia:850000010')
		expect(resolveTrenitaliaReturnedStation('Venezia S. Lucia')?.identifiers)
			.toContain('trenitalia:830002593')
		expect(resolveTrenitaliaReturnedStation('Firenze S. M. Novella')?.identifiers)
			.toContain('trenitalia:830006421')
		expect(resolveTrenitaliaReturnedStation('Bolzano Bozen')?.identifiers)
			.toContain('trenitalia:830002026')
		expect(resolveTrenitaliaReturnedStation('Brennero Brenner')?.identifiers)
			.toContain('trenitalia:830002001')

		const warsaw = { identifiers: ['pkp:5100065'], displayName: 'Warszawa Centralna' }
		expect(resolvePkpRequestStation(warsaw)?.uicCode).toBe(5100065)
		expect(measuredSellerStationAliases('8011160', 'Berlin Hbf')).toContain('pkp:8011160')
		expect(resolvePkpRequestStation({
			identifiers: ['pkp:8011160'], displayName: 'Berlin Hbf',
		})?.uicCode).toBe(8011160)
		expect(resolvePkpReturnedStation(242)?.identifiers).toContain('eva:5100065')
		expect(resolveMavRequestStation({
			identifiers: ['mav:008020347'], displayName: 'Muenchen Hbf',
		})).toEqual({ code: '008020347', name: 'Muenchen Hbf' })
		// Salzburg came out of the hand-typed table as 008100002. MAV's own
		// station list calls it 008101114, and so does DB - the code is now read
		// from the station instead of being retyped.
		expect(resolveMavRequestStation({
			identifiers: ['eva:8100002', 'uic:008101114'], displayName: 'Salzburg Hbf',
		})).toEqual({ code: '008101114', name: 'Salzburg Hbf' })
		expect(measuredSellerStationAliases('8100002', 'Salzburg Hbf'))
			.not.toContain('mav:008100002')
	})

	it('retains measured CD endpoints and rejects an unidentified station', () => {
		const request = makeSellerQuoteRequest({
			origin: { identifiers: ['cd:8098160'] },
			destination: { identifiers: ['cd:5457076'] },
		})
		const route = resolveMeasuredCdRoute(request)
		expect(route?.origin.searchName).toBe('Berlin Hbf')
		expect(route?.origin.stationNames).toContain('Berlin Hbf (tief)')
		expect(route?.origin.identity.identifiers).toContain('eva:8098160')
		expect(resolveMeasuredCdRoute({
			...request, destination: { identifiers: ['cd:other'] },
		})).toBeNull()
	})

	it('resolves both Czech-endpoint split segments without claiming global CD aliases', () => {
		const berlin = { identifiers: ['eva:8011160', 'db:8011160', 'cd:8098160'], displayName: 'Berlin Hbf' }
		const breclav = { identifiers: ['eva:5400202', 'db:5400202'], displayName: 'Breclav' }
		const vienna = { identifiers: ['eva:8103000', 'db:8103000'], displayName: 'Wien Hbf' }
		for (const [origin, destination] of [[berlin, breclav], [breclav, vienna], [vienna, breclav]]) {
			const route = resolveMeasuredCdRoute(makeSellerQuoteRequest({ origin, destination }))
			expect(route).not.toBeNull()
			expect(route?.trustReturnedStations).not.toBe(true)
		}
		expect(measuredSellerStationAliases('5400202', 'Breclav')).toEqual([])
		expect(resolveMeasuredCdRoute(makeSellerQuoteRequest({ origin: berlin, destination: vienna }))).toBeNull()
	})
})
