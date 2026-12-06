import { safeHttpsUrl } from './seller-checkout-desktop-pages.js'
import {
	desktopCheckoutMessageDetail, type DesktopCheckoutMessageDetail,
} from './seller-checkout-desktop-messages.js'
import { CHECKOUT_ID, record } from './seller-checkout-desktop-shared.js'

export type DesktopCheckoutEvent =
	| { type: 'urlChangeEvent', id: string, url: string }
	| { type: 'browserPageLoaded', id: string, url?: string }
	| { type: 'closeEvent', id: string, url: string }
	| { type: 'messageFromWebview', id: string, detail: DesktopCheckoutMessageDetail }

type EventEnvelope = Record<string, unknown> & { type: string, id: string }

const eventEnvelope = (value: unknown): value is EventEnvelope =>
	record(value) && typeof value.type === 'string' && typeof value.id === 'string' && CHECKOUT_ID.test(value.id)

const pageLoadedEvent = (value: EventEnvelope): DesktopCheckoutEvent | null => {
	const { url } = value
	if (url === undefined) {
		return { type: 'browserPageLoaded', id: value.id }
	}
	if (typeof url !== 'string' || safeHttpsUrl(url) === null) {
		return null
	}
	return { type: 'browserPageLoaded', id: value.id, url }
}

const urlEvent = (value: EventEnvelope): DesktopCheckoutEvent | null => {
	const { type, url } = value
	if (type !== 'urlChangeEvent' && type !== 'closeEvent') {
		return null
	}
	if (typeof url !== 'string' || safeHttpsUrl(url) === null) {
		return null
	}
	return { type, id: value.id, url }
}

/** Validate one event from the Electron preload before it reaches checkout listeners. */
export const parseDesktopCheckoutEvent = (value: unknown): DesktopCheckoutEvent | null => {
	if (!eventEnvelope(value)) {
		return null
	}
	if (value.type === 'messageFromWebview') {
		const detail = desktopCheckoutMessageDetail(value.detail)
		return detail ? { type: value.type, id: value.id, detail } : null
	}
	if (value.type === 'browserPageLoaded') {
		return pageLoadedEvent(value)
	}
	return urlEvent(value)
}
