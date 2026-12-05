import type { Transport, TransportRequest, TransportResponse } from './types.js'

export interface BahnsparerDesktopBridge {
	request: (request: TransportRequest) => Promise<TransportResponse>
	/**
	 * Optional because the preload bundle is built separately from the renderer:
	 * a desktop app packaged before this existed still has to run.
	 */
	clearCookies?: () => Promise<void>
}

declare global {
	interface Window {
		bahnsparerDesktop?: BahnsparerDesktopBridge
	}
}

/** The Electron preload bridge, or null in web/mobile runtimes. */
export const desktopBridge = (): BahnsparerDesktopBridge | null =>
	(typeof window === 'undefined' ? undefined : window.bahnsparerDesktop) ?? null

/** The Electron transport exposed by the preload bridge, or null in web/mobile runtimes. */
export const desktopTransport = (): Transport | null => {
	const bridge = desktopBridge()
	return bridge ? request => bridge.request(request) : null
}
