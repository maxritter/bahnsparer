import { afterEach, describe, expect, it, vi } from 'vitest'
import { desktopTransport } from '../../src/lib/desktop.js'
import type { TransportRequest } from '../../src/lib/types.js'

describe('desktopTransport', () => {
	afterEach(() => {
		delete window.bahnsparerDesktop
	})

	it('is absent outside Electron', () => {
		expect(desktopTransport()).toBeNull()
	})

	it('forwards DB requests through the preload bridge', async () => {
		const request = vi.fn().mockResolvedValue({ status: 200, body: '{"ok":true}' })
		window.bahnsparerDesktop = { request }
		const transport = desktopTransport()
		const input: TransportRequest = {
			url: 'https://int.bahn.de/web/api/reiseloesung/orte?suchbegriff=Berlin',
			method: 'GET',
			headers: { Accept: 'application/json' },
			body: null,
		}

		await expect(transport?.(input)).resolves.toEqual({ status: 200, body: '{"ok":true}' })
		expect(request).toHaveBeenCalledOnce()
		expect(request).toHaveBeenCalledWith(input)
	})

})
