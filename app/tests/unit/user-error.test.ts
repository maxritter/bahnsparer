import { describe, expect, it } from 'vitest'
import { userErrorMessage } from '../../src/lib/user-error.js'

describe('userErrorMessage', () => {
	it('does not expose transport details in a user-visible message', () => {
		const internal = new Error('https://int.bahn.de/private -> HTTP 500: secret response body')

		expect(userErrorMessage(internal)).toBe(
			'Die Daten konnten nicht geladen werden. Pr\u00fcfe deine Verbindung und versuche es erneut.',
		)
		expect(userErrorMessage(internal)).not.toMatch(/https|HTTP|secret/i)
	})

	it('explains a blocked data request without exposing its internal code', () => {
		const blocked = Object.assign(new Error('OPS_BLOCKED'), { name: 'BlockedError' })

		expect(userErrorMessage(blocked)).toBe(
			'Die Datenquelle lehnt den Datenabruf ab. Versuche es sp\u00e4ter oder \u00fcber ein anderes Netzwerk erneut.',
		)
		expect(userErrorMessage(blocked)).not.toContain('OPS_BLOCKED')
	})
})
