import type { Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { desktopDbTransport } from '../../scripts/operator-checkout-smoke-electron-bridge.js'
import { providerFor, type CheckoutInfrastructure } from '../../scripts/operator-checkout-smoke-providers.js'
import type { SellerCheckoutBrowserClient } from '../../src/lib/seller-checkout-runtime.js'
import type { Station, Transport, TransportRequest } from '../../src/lib/types.js'

// Station handles as int.bahn.de returns them, international code included.
const TIMES = String.fromCodePoint(0xd7)
const BERLIN: Station = {
	extId: '8011160',
	id: `A=1@O=Berlin Hbf@X=13369549@Y=52525589@U=80@L=8011160@p=1796235237@i=U${TIMES}008065969@`,
	name: 'Berlin Hbf',
}
const PRAHA: Station = {
	extId: '5400014',
	id: `A=1@O=Praha hl.n.@X=14436038@Y=50083058@U=81@L=5400014@p=1796235150@i=U${TIMES}005457076@`,
	name: 'Praha hl.n.',
}

const unusedTransport: Transport = () => Promise.reject(new Error('no network in this test'))

describe('operator checkout smoke wiring', () => {
	it('serves the Berlin -> Praha CD sample through the app route gate', async () => {
		const infrastructure = { cdBooking: () => Promise.resolve(null) } as unknown as CheckoutInfrastructure
		const provider = await providerFor(
			{ providerId: 'cd', providerName: 'CD', origin: BERLIN, destination: PRAHA, isoDay: '2026-12-15' },
			unusedTransport,
			{} as SellerCheckoutBrowserClient,
			infrastructure,
		)

		expect(provider.serves(BERLIN, PRAHA)).toMatchObject({ providerId: 'cd', origin: BERLIN, destination: PRAHA })
	})

	describe('desktop DB transport', () => {
		const root = globalThis as { bahnsparerDesktop?: unknown }
		const page = { evaluate: (run: (value: unknown) => unknown, value: unknown) => run(value) } as unknown as Page
		const request: TransportRequest = {
			url: 'https://int.bahn.de/web/api/reiseloesung/orte?suchbegriff=Berlin',
			method: 'GET',
			headers: { Accept: 'application/json' },
			body: null,
		}

		afterEach(() => {
			delete root.bahnsparerDesktop
		})

		it('sends the request through the renderer preload bridge', async () => {
			const sent: unknown[] = []
			root.bahnsparerDesktop = {
				request: (value: unknown) => {
					sent.push(value)
					return Promise.resolve({ status: 200, body: '[]' })
				},
			}

			await expect(desktopDbTransport(page)(request)).resolves.toEqual({ status: 200, body: '[]' })
			expect(sent).toEqual([request])
		})

		it('fails loudly when the bridge is missing', async () => {
			await expect(desktopDbTransport(page)(request)).rejects.toThrow('Electron DB bridge unavailable')
		})
	})
})
