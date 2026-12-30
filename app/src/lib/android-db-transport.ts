import { Capacitor, registerPlugin } from '@capacitor/core'
import { isAndroidDbTransportUrl } from './transport.js'
import type { Transport, TransportRequest, TransportResponse } from './types.js'

export { isAndroidDbTransportUrl } from './transport.js'

interface AndroidDbTransportPlugin {
	request(request: TransportRequest): Promise<TransportResponse>
	resetSession(): Promise<void>
}

const nativePlugin = registerPlugin<AndroidDbTransportPlugin>('AndroidDbTransport')

export const createAndroidDbTransport = (
	plugin: Pick<AndroidDbTransportPlugin, 'request'>,
	fallback: Transport,
): Transport => async request =>
	isAndroidDbTransportUrl(request.url) ? await plugin.request(request) : await fallback(request)

export const androidDbTransport = (fallback: Transport): Transport =>
	createAndroidDbTransport(nativePlugin, fallback)

/** Drops Cronet's in-memory cookie jar on Android by retiring the active engine. */
export const resetAndroidDbTransportSession = async (
	plugin: Pick<AndroidDbTransportPlugin, 'resetSession'> = nativePlugin,
): Promise<boolean> => {
	if (Capacitor.getPlatform() !== 'android') {
		return false
	}
	await plugin.resetSession()
	return true
}
