import { describe, expect, it } from 'vitest'
import { isDbOfferUrl } from '../../desktop/bahn-request.mjs'

describe('desktop DB offer transport', () => {
	it('selects only the HTTPS offer endpoints', () => {
		expect(isDbOfferUrl('https://int.bahn.de/web/api/angebote/tagesbestpreis')).toBe(true)
		expect(isDbOfferUrl('https://www.bahn.de/web/api/angebote/recon')).toBe(true)
		expect(isDbOfferUrl('https://app.services-bahn.de/mob/angebote/fahrplan')).toBe(true)
		expect(isDbOfferUrl('https://int.bahn.de/web/api/reiseloesung/orte')).toBe(false)
		expect(isDbOfferUrl('https://app.services-bahn.de/mob/location/search')).toBe(false)
		expect(isDbOfferUrl('https://int.bahn.de.example.test/web/api/angebote/fahrplan')).toBe(false)
		expect(isDbOfferUrl('http://int.bahn.de/web/api/angebote/fahrplan')).toBe(false)
	})
})
