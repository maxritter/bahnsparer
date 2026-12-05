import { describe, expect, it } from 'vitest'
import {
	assertOperatorDiscoveryArtifact,
	aggregateOperatorDiscovery,
	summarizeOperatorDiscovery,
	type OperatorDiscoveryArtifact,
	type OperatorDiscoveryObservation,
} from '../../scripts/operator-discovery-benchmark-lib.js'

const observations: OperatorDiscoveryObservation[] = [{
	id: 'snalltaget:Berlin Hbf-Stockholm Central:2026-09-18',
	providerId: 'snalltaget',
	corridor: 'Berlin Hbf - Stockholm Central',
	isoDay: '2026-09-18',
	result: 'discovered',
	transportRequestCount: 3,
	browserSessionCount: 0,
	handoffPreparationCount: 1,
	error: null,
	trips: [{
		id: 'snalltaget-offer-1',
		operator: 'Sn\u00e4llt\u00e5get',
		departure: '2026-09-18T21:11:00+02:00',
		arrival: '2026-09-19T13:17:00+02:00',
		durationMs: 57_960_000,
		changes: 0,
		fareName: 'Sitzplatz - umbuchbar',
		price: {
			eur: 43.25,
			kind: 'ecb-approximation',
			original: { amount: 499, currency: 'SEK' },
			ecb: {
				source: 'ECB', observedOn: '2026-08-24', unitsPerEuro: 11.5376,
				cardOrIssuerFxFeesExcluded: true,
			},
		},
		exactFareHandoff: true,
	}],
}, {
	id: 'snalltaget:Berlin Hbf-Stockholm Central:2026-09-20',
	providerId: 'snalltaget',
	corridor: 'Berlin Hbf - Stockholm Central',
	isoDay: '2026-09-20',
	result: 'unavailable',
	transportRequestCount: 2,
	browserSessionCount: 0,
	handoffPreparationCount: 0,
	error: null,
	trips: [],
}]

const artifact = (): OperatorDiscoveryArtifact => ({
	schemaVersion: 1,
	benchmark: 'independent-provider-discovery',
	collectedAt: '2026-08-25T12:00:00.000Z',
	completed: true,
	providerId: 'snalltaget',
	providerName: 'Sn\u00e4llt\u00e5get',
	providerRole: 'operator',
	target: 2,
	configPath: 'benchmarks/provider-discovery/config.json',
	configSha256: 'a'.repeat(64),
	coverageLimitation: 'One measured corridor; dates vary.',
	safety: {
		readOnly: true,
		cartOrderPaymentCalls: 0,
		bookingPagesOpened: 0,
	},
	requestCounts: {
		totalTransport: 5,
		browserSessions: 0,
		handoffPreparations: 1,
		byHostAndMethod: { 'POST boka.snalltaget.se': 2, 'GET boka.snalltaget.se': 2, 'GET ecb.europa.eu': 1 },
	},
	summary: summarizeOperatorDiscovery(observations),
	observations,
})

describe('operator discovery benchmark artifact', () => {
	it('summarizes independently discovered, completely priced and exact-handoff trips', () => {
		expect(summarizeOperatorDiscovery(observations)).toEqual({
			attempts: 2,
			observationsWithTrips: 1,
			unavailable: 1,
			failures: 0,
			independentlyDiscoveredTrips: 1,
			completePricedTrips: 1,
			exactFareHandoffTrips: 1,
			currencies: { SEK: 1 },
		})
	})

	it('accepts a complete read-only artifact without exposing checkout tokens', () => {
		expect(() => assertOperatorDiscoveryArtifact(artifact())).not.toThrow()
		expect(JSON.stringify(artifact())).not.toContain('bahnsparer://')
	})

	it('aggregates provider results without hiding unavailable or failed checks', () => {
		expect(aggregateOperatorDiscovery([artifact(), artifact()])).toEqual({
			providers: 2,
			providersWithTrips: 2,
			attempts: 4,
			observationsWithTrips: 2,
			unavailable: 2,
			failures: 0,
			independentlyDiscoveredTrips: 2,
			completePricedTrips: 2,
			exactFareHandoffTrips: 2,
			currencies: { SEK: 2 },
		})
	})

	it('rejects inconsistent money provenance and completed sample counts', () => {
		const invalidMoney = artifact()
		invalidMoney.observations[0]!.trips[0]!.price.ecb = null
		expect(() => assertOperatorDiscoveryArtifact(invalidMoney)).toThrow(/price provenance/)

		const invalidCount = artifact()
		invalidCount.target = 3
		expect(() => assertOperatorDiscoveryArtifact(invalidCount)).toThrow(/target/)
	})

	it('rejects purchase-side activity', () => {
		const invalid = artifact()
		invalid.safety.cartOrderPaymentCalls = 1
		expect(() => assertOperatorDiscoveryArtifact(invalid)).toThrow(/read-only/)
	})
})
