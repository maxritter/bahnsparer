import { afterEach, describe, expect, it, vi } from 'vitest'
import { Capacitor } from '@capacitor/core'
import {
	createAndroidDbTransport,
	isAndroidDbTransportUrl,
	resetAndroidDbTransportSession,
} from '../../src/lib/android-db-transport.js'
import type { TransportRequest } from '../../src/lib/types.js'

const request = (url: string): TransportRequest => ({
	url,
	method: 'POST',
	headers: { Accept: 'application/json' },
	body: '{}',
})

describe('Android DB transport', () => {
	afterEach(() => {
		vi.restoreAllMocks()
	})

	it('recognizes all Vendo /mob/ and DB web offer requests while blocking other paths', () => {
		expect(isAndroidDbTransportUrl('https://app.services-bahn.de/mob/angebote/tagesbestpreis')).toBe(true)
		expect(isAndroidDbTransportUrl('https://app.services-bahn.de/mob/angebote/fahrplan')).toBe(true)
		expect(isAndroidDbTransportUrl('https://app.services-bahn.de/mob/angebote/recon')).toBe(true)
		expect(isAndroidDbTransportUrl('https://app.services-bahn.de/mob/bahnhofstafel/abfahrt')).toBe(true)
		expect(isAndroidDbTransportUrl('https://app.services-bahn.de/mob/bahnhofstafel/ankunft')).toBe(true)
		expect(isAndroidDbTransportUrl('https://app.services-bahn.de/mob/location/search')).toBe(true)
		expect(isAndroidDbTransportUrl('https://app.services-bahn.de/mob/location/nearby/bytypes')).toBe(true)
		expect(isAndroidDbTransportUrl('https://app.services-bahn.de/mob/zuglauf/2%7C%23VN%231')).toBe(true)
		expect(isAndroidDbTransportUrl('https://int.bahn.de/web/api/angebote/fahrplan')).toBe(true)
		expect(isAndroidDbTransportUrl('https://www.bahn.de/web/api/angebote/recon')).toBe(true)
		expect(isAndroidDbTransportUrl('https://app.services-bahn.de/other/path')).toBe(false)
		expect(isAndroidDbTransportUrl('https://app.services-bahn.de/mob/../secret')).toBe(false)
		expect(isAndroidDbTransportUrl('https://app.services-bahn.de/mob/%2e%2e/secret')).toBe(false)
		expect(isAndroidDbTransportUrl('https://int.bahn.de/web/api/reiseloesung/orte')).toBe(false)
		expect(isAndroidDbTransportUrl('http://app.services-bahn.de/mob/bahnhofstafel/abfahrt')).toBe(false)
		expect(isAndroidDbTransportUrl('http://int.bahn.de/web/api/angebote/fahrplan')).toBe(false)
		expect(isAndroidDbTransportUrl('https://app.services-bahn.de.example.test/mob/bahnhofstafel/abfahrt')).toBe(false)
		expect(isAndroidDbTransportUrl('https://int.bahn.de.example.test/web/api/angebote/fahrplan')).toBe(false)
		expect(isAndroidDbTransportUrl('not a URL')).toBe(false)
	})

	it('uses the native plugin for Vendo board, train-run and fare requests', async () => {
		const plugin = { request: vi.fn().mockResolvedValue({ status: 200, body: '{"ok":true}' }) }
		const fallback = vi.fn()
		const board = request('https://app.services-bahn.de/mob/bahnhofstafel/abfahrt')
		const trainRun: TransportRequest = {
			url: 'https://app.services-bahn.de/mob/zuglauf/2%7C%23VN%231',
			method: 'GET',
			headers: { Accept: 'application/x.db.vendo.mob.zuglauf.v2+json' },
			body: null,
		}
		const transport = createAndroidDbTransport(plugin, fallback)

		await expect(transport(board)).resolves.toEqual({ status: 200, body: '{"ok":true}' })
		await expect(transport(trainRun)).resolves.toEqual({ status: 200, body: '{"ok":true}' })
		expect(plugin.request).toHaveBeenNthCalledWith(1, board)
		expect(plugin.request).toHaveBeenNthCalledWith(2, trainRun)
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

	it('resets the Cronet session only on Android', async () => {
		const plugin = { resetSession: vi.fn().mockResolvedValue(undefined) }

		vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('ios')
		await expect(resetAndroidDbTransportSession(plugin)).resolves.toBe(false)
		expect(plugin.resetSession).not.toHaveBeenCalled()

		vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android')
		await expect(resetAndroidDbTransportSession(plugin)).resolves.toBe(true)
		expect(plugin.resetSession).toHaveBeenCalledOnce()
	})
})
