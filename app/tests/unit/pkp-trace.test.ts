import { afterEach, describe, expect, it, vi } from 'vitest'
import { tracePkpResponse } from '../../scripts/provider-benchmark-android-http-client-pkp-trace.js'

const SALE_PATH = '/server/public/endpoint/Sprzedaz'

/** The `expiresInSeconds` the trace prints for one offer expiring at `expiry` (Warsaw local time). */
const tracedExpiry = (expiry: string): unknown => {
	const lines: string[] = []
	vi.spyOn(process.stdout, 'write').mockImplementation(chunk => {
		lines.push(String(chunk))
		return true
	})
	tracePkpResponse(SALE_PATH, JSON.stringify({ cache: 0, bledy: [], ceny: [{ dataWaznosciPropozycji: expiry }] }))
	const line = lines.find(value => value.startsWith('[pkp-android] Sprzedaz '))
	return JSON.parse(line?.slice('[pkp-android] Sprzedaz '.length) ?? '{}').offers[0].expiresInSeconds
}

describe('PKP sale trace', () => {
	afterEach(() => {
		vi.restoreAllMocks()
		vi.useRealTimers()
	})

	it('reads a winter expiry in CET, not summer time', () => {
		vi.useFakeTimers({ now: new Date('2026-12-10T10:00:00Z') })
		// 11:30 in Warsaw is 10:30 UTC in December: thirty minutes ahead.
		expect(tracedExpiry('2026-12-10 11:30:00')).toBe(1800)
	})

	it('reads a summer expiry in CEST', () => {
		vi.useFakeTimers({ now: new Date('2026-07-10T10:00:00Z') })
		expect(tracedExpiry('2026-07-10 12:30:00')).toBe(1800)
	})

	it('reports no expiry for a value PKP did not write as local time', () => {
		vi.useFakeTimers({ now: new Date('2026-12-10T10:00:00Z') })
		expect(tracedExpiry('2026-12-10T11:30:00Z')).toBeNull()
	})
})
