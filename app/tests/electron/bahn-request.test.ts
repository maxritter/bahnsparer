import { describe, expect, it } from 'vitest'
import { isDbOfferUrl, isVendoUrl } from '../../desktop/bahn-request.mjs'

describe('desktop DB offer transport', () => {
	it('routes only HTTPS web offer endpoints through the Node TLS agent', () => {
		expect(isDbOfferUrl('https://int.bahn.de/web/api/angebote/tagesbestpreis')).toBe(true)
		expect(isDbOfferUrl('https://www.bahn.de/web/api/angebote/recon')).toBe(true)
		expect(isDbOfferUrl('https://app.services-bahn.de/mob/angebote/fahrplan')).toBe(false)
		expect(isDbOfferUrl('https://int.bahn.de/web/api/reiseloesung/orte')).toBe(false)
		expect(isDbOfferUrl('https://app.services-bahn.de/mob/location/search')).toBe(false)
		expect(isDbOfferUrl('https://int.bahn.de.example.test/web/api/angebote/fahrplan')).toBe(false)
		expect(isDbOfferUrl('http://int.bahn.de/web/api/angebote/fahrplan')).toBe(false)
	})

	it('identifies HTTPS Vendo endpoints so Electron omits cookies for them', () => {
		expect(isVendoUrl('https://app.services-bahn.de/mob/angebote/fahrplan')).toBe(true)
		expect(isVendoUrl('https://app.services-bahn.de/mob/location/search')).toBe(true)
		expect(isVendoUrl('https://int.bahn.de/web/api/angebote/fahrplan')).toBe(false)
		expect(isVendoUrl('https://app.services-bahn.de/other')).toBe(false)
		expect(isVendoUrl('http://app.services-bahn.de/mob/angebote/fahrplan')).toBe(false)
	})
})
