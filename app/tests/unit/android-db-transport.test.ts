import { describe, expect, it, vi } from 'vitest'
import { createAndroidDbTransport, isAndroidDbTransportUrl } from '../../src/lib/android-db-transport.js'
import type { TransportRequest } from '../../src/lib/types.js'

const request = (url: string): TransportRequest => ({
	url,
	method: 'POST',
	headers: { Accept: 'application/json' },
	body: '{}',
})

describe('Android DB transport', () => {
	it('recognizes only DB offer requests that need the Android connection profile', () => {
		expect(isAndroidDbTransportUrl('https://app.services-bahn.de/mob/angebote/tagesbestpreis')).toBe(true)
		expect(isAndroidDbTransportUrl('https://int.bahn.de/web/api/angebote/fahrplan')).toBe(true)
		expect(isAndroidDbTransportUrl('https://www.bahn.de/web/api/angebote/recon')).toBe(true)
		expect(isAndroidDbTransportUrl('https://app.services-bahn.de/mob/location/search')).toBe(false)
		expect(isAndroidDbTransportUrl('https://int.bahn.de/web/api/reiseloesung/orte')).toBe(false)
		expect(isAndroidDbTransportUrl('http://int.bahn.de/web/api/angebote/fahrplan')).toBe(false)
		expect(isAndroidDbTransportUrl('https://int.bahn.de.example.test/web/api/angebote/fahrplan')).toBe(false)
		expect(isAndroidDbTransportUrl('not a URL')).toBe(false)
	})

	it('uses the native plugin for a DB request', async () => {
		const plugin = { request: vi.fn().mockResolvedValue({ status: 200, body: '{"ok":true}' }) }
		const fallback = vi.fn()
		const input = request('https://app.services-bahn.de/mob/angebote/tagesbestpreis')

		await expect(createAndroidDbTransport(plugin, fallback)(input))
			.resolves.toEqual({ status: 200, body: '{"ok":true}' })
		expect(plugin.request).toHaveBeenCalledWith(input)
		expect(fallback).not.toHaveBeenCalled()
	})

	it('leaves every other provider on the existing transport', async () => {
		const plugin = { request: vi.fn() }
		const fallback = vi.fn().mockResolvedValue({ status: 201, body: '{}' })
		const input = request('https://www.sncf-connect.com/bff/api/v1/itineraries')

		await expect(createAndroidDbTransport(plugin, fallback)(input))
			.resolves.toEqual({ status: 201, body: '{}' })
		expect(plugin.request).not.toHaveBeenCalled()
		expect(fallback).toHaveBeenCalledWith(input)
	})
})
