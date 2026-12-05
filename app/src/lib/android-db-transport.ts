import { registerPlugin } from '@capacitor/core'
import { isAndroidDbTransportUrl } from './transport.js'
import type { Transport, TransportRequest, TransportResponse } from './types.js'

export { isAndroidDbTransportUrl } from './transport.js'

interface AndroidDbTransportPlugin {
	request(request: TransportRequest): Promise<TransportResponse>
}

const nativePlugin = registerPlugin<AndroidDbTransportPlugin>('AndroidDbTransport')

export const createAndroidDbTransport = (
	plugin: AndroidDbTransportPlugin,
	fallback: Transport,
): Transport => async request =>
	isAndroidDbTransportUrl(request.url) ? await plugin.request(request) : await fallback(request)

export const androidDbTransport = (fallback: Transport): Transport =>
	createAndroidDbTransport(nativePlugin, fallback)
