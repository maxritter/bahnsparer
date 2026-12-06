import { describe, expect, it, vi } from 'vitest'
import type { PluginListenerHandle } from '@capacitor/core'
import { InvisibilityMode, type InAppBrowserPlugin } from '@capgo/capacitor-inappbrowser'
import { createCapgoSellerCheckoutBrowserClient } from '../../src/lib/seller-checkout-capgo.js'

describe('Capgo seller checkout client', () => {
	it('opens an isolated hidden WebView and forwards only structured message detail', async () => {
		type MessageListener = (event: {
			id?: string
			detail?: Record<string, unknown>
			rawMessage?: string
		}) => void
		const captured: { message: MessageListener | null } = { message: null }
		const handle: PluginListenerHandle = { remove: vi.fn(async () => undefined) }
		const plugin = {
			openWebView: vi.fn(async () => ({ id: 'mav-webview' })),
			executeScript: vi.fn(async () => undefined),
			show: vi.fn(async () => undefined),
			close: vi.fn(async () => undefined),
			addListener: vi.fn(async (eventName: string, listener: MessageListener) => {
				if (eventName === 'messageFromWebview') captured.message = listener
				return handle
			}),
		} as unknown as InAppBrowserPlugin
		const client = createCapgoSellerCheckoutBrowserClient(plugin)
		const received: unknown[] = []
		await client.addListener('messageFromWebview', event => received.push(event))

		await client.openWebView({
			url: 'https://jegy.mav.hu/',
			hidden: true,
			persistWebViewData: false,
			openBlankTargetInWebView: true,
		})
		const messageListener = captured.message
		if (!messageListener) throw new Error('message listener missing')
		messageListener({
			id: 'mav-webview',
			detail: { kind: 'bahnsparer-seller-ready', providerId: 'mav' },
			rawMessage: 'ignored',
		})
		expect(received).toEqual([])

		await client.executeScript({ id: 'mav-webview', code: 'prepareExactFare()' })
		const injected = vi.mocked(plugin.executeScript).mock.calls[0]?.[0]?.code ?? ''
		const capability = /capability:"([a-f0-9]{64})"/.exec(injected)?.[1]
		if (!capability) throw new Error('capability missing')
		messageListener({
			id: 'mav-webview',
			detail: {
				capability,
				message: { kind: 'bahnsparer-seller-ready', providerId: 'mav' },
			},
		})
		messageListener({
			id: 'mav-webview',
			detail: {
				capability,
				message: { kind: 'bahnsparer-seller-ready', providerId: 'mav' },
			},
		})

		expect(plugin.openWebView).toHaveBeenCalledWith({
			url: 'https://jegy.mav.hu/',
			hidden: true,
			persistWebViewData: false,
			openBlankTargetInWebView: true,
			invisibilityMode: InvisibilityMode.FAKE_VISIBLE,
		})
		expect(received).toEqual([{
			id: 'mav-webview',
			detail: { kind: 'bahnsparer-seller-ready', providerId: 'mav' },
		}])
		expect(injected).toContain('prepareExactFare()')
	})
})
