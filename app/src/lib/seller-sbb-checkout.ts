import {
	createAutomatedSellerBookingLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import {
	SBB_SELLER_ID, type SbbExactBookingContext, type SbbExactBookingResolver,
} from './seller-sbb.js'

const SBB_ORIGIN = 'https://shop.sbb.ch'
const ENTRY_PATH = '/offers/en/alw/ip-offers/outward'
const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_ENTRIES = 8
const TOKEN = /^[a-f0-9]{64}$/
const SAFE_TEXT = /^[A-Za-z0-9._:@+ -]{1,180}$/

export interface SbbCheckoutHandoff {
	tripId: string
	offerId: string
	fareName: string
	linkFareName: string
	flexibility: string
	total: { amount: number, currency: string }
}

interface StoredHandoff { expiresAt: number, handoff: SbbCheckoutHandoff }

export interface SbbCheckoutHandoffStore {
	put (handoff: SbbCheckoutHandoff): string | null
	take (token: string): SbbCheckoutHandoff | null
	discard (token: string): void
}

export interface SbbCheckoutHandoffStoreOptions {
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	ttlMs?: number
	maxEntries?: number
}

const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

const tokenFor = (bytes: Uint8Array): string =>
	Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

export const createSbbCheckoutHandoffStore = ({
	now = Date.now,
	randomBytes = defaultRandomBytes,
	ttlMs = DEFAULT_TTL_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
}: SbbCheckoutHandoffStoreOptions = {}): SbbCheckoutHandoffStore => {
	if (!Number.isFinite(ttlMs) || ttlMs < 1_000 || ttlMs > 15 * 60_000 ||
		!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 32) {
		throw new Error('Invalid SBB checkout store bounds')
	}
	const entries = new Map<string, StoredHandoff>()
	const purge = (): void => {
		for (const [token, value] of entries) if (value.expiresAt <= now()) entries.delete(token)
	}
	return {
		put (handoff) {
			purge()
			while (entries.size >= maxEntries) {
				const first = entries.keys().next().value as string | undefined
				if (!first) break
				entries.delete(first)
			}
			for (let attempt = 0; attempt < 3; attempt += 1) {
				let token: string
				try { token = tokenFor(randomBytes(32)) } catch { return null }
				if (!TOKEN.test(token) || entries.has(token)) continue
				entries.set(token, { expiresAt: now() + ttlMs, handoff })
				return token
			}
			return null
		},
		take (token) {
			purge()
			const value = entries.get(token)
			entries.delete(token)
			return value?.handoff ?? null
		},
		discard (token) { entries.delete(token) },
	}
}

const safeLinkName = (value: string): string => {
	const clean = value.normalize('NFKD').replace(/[^\x20-\x7E]/g, '').replace(/\s+/g, ' ').trim()
	return SAFE_TEXT.test(clean) ? clean : 'Verified SBB fare'
}

const handoffFrom = (context: SbbExactBookingContext): SbbCheckoutHandoff | null => {
	if (context.tripId.trim().length < 8 || context.tripId.length > 4_000 ||
		context.offerId.trim().length < 4 || context.offerId.length > 180 ||
		context.fareName.trim().length === 0 || context.fareName.length > 180 ||
		context.flexibility.trim().length === 0 || context.flexibility.length > 80 ||
		!Number.isFinite(context.total.amount) || context.total.amount <= 0 ||
		context.total.currency !== 'CHF') return null
	return {
		tripId: context.tripId.trim(),
		offerId: context.offerId.trim(),
		fareName: context.fareName.trim(),
		linkFareName: safeLinkName(context.fareName),
		flexibility: context.flexibility.trim(),
		total: { amount: Number(context.total.amount.toFixed(2)), currency: 'CHF' },
	}
}

/** Bind the exact API offer to one fresh official SBB fare screen. */
export const createSbbAutomatedBookingResolver = (
	store: SbbCheckoutHandoffStore,
): SbbExactBookingResolver => async context => {
	const handoff = handoffFrom(context)
	if (!handoff) return null
	const token = store.put(handoff)
	if (!token) return null
	const link = createAutomatedSellerBookingLink(
		SBB_SELLER_ID, context.request, handoff.offerId, handoff.linkFareName, token,
	)
	if (!link) { store.discard(token); return null }
	return { ...link, precision: 'fare', automation: 'same-origin-webview' }
}

const entryUrl = (handoff: SbbCheckoutHandoff): string =>
	`${SBB_ORIGIN}${ENTRY_PATH}?tripId=${encodeURIComponent(handoff.tripId)}`

const pageScript = (handoff: SbbCheckoutHandoff): string => `void(()=>{
	const expected=${JSON.stringify(handoff).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')};
	const fail=message=>window.mobileApp.postMessage({detail:{
		kind:'bahnsparer-seller-error',providerId:'sbb',message}});
	if(window.__bahnsparerSbbFlow)return;window.__bahnsparerSbbFlow=true;
	const text=value=>String(value||'').replace(/\s+/g,' ').trim();
	const normalized=value=>text(value).toLowerCase().replace(/[^a-z0-9]/g,'');
	const closeMoney=(left,right)=>typeof left==='number'&&Number.isFinite(left)&&Math.abs(left-right)<=0.005;
	const selected=panel=>panel.checked===true||panel.getAttribute('aria-checked')==='true'||
		panel.querySelector('input[type="radio"]')?.checked===true||
		panel.shadowRoot?.querySelector('input[type="radio"]')?.checked===true;
	const deadline=Date.now()+25000;const wait=()=>{try{
		const panels=Array.from(document.querySelectorAll('sbb-radio-button-panel[data-test-id^="offer-option-"]'));
		const matches=panels.filter(panel=>{const value=panel.value;
			return value&&typeof value==='object'&&value.offerId===expected.offerId&&
				value.flexibility===expected.flexibility&&closeMoney(value.price,expected.total.amount)&&
				normalized(panel.textContent).includes(normalized('CHF '+expected.total.amount.toFixed(2)));});
		if(matches.length>1)throw new Error('ambiguous');
		if(matches.length===1){const panel=matches[0];if(!selected(panel)){panel.click();setTimeout(wait,150);return;}
			const summary=document.querySelector('app-offer-summary-total-panel');
			const buy=document.querySelector('[data-test-id="summary-buy-outward-trip-button"]');
			if(summary&&normalized(summary.textContent).includes(normalized(expected.total.amount.toFixed(2)))&&
				buy&&!buy.hidden&&!buy.disabled){window.mobileApp.postMessage({detail:{
					kind:'bahnsparer-seller-ready',providerId:'sbb'}});return;}}
		if(Date.now()>=deadline){fail('SBB hat den exakten Tarif nicht angezeigt');return;}
		setTimeout(wait,150);}catch(_){fail('SBB konnte den exakten Tarif nicht vorbereiten');}};wait();
})();`

const stateMatches = (
	state: AutomatedSellerCheckoutState,
	handoff: SbbCheckoutHandoff,
): boolean => state.providerId === SBB_SELLER_ID && state.handoffToken !== undefined &&
	state.fareId === handoff.offerId && state.fareName === handoff.linkFareName

/** Select the exact fare locally and stop before SBB's /ip/preorders mutation. */
export const createSbbSellerCheckoutFlow = (
	store: SbbCheckoutHandoffStore,
): SellerCheckoutFlow => {
	const claimed = new Map<string, SbbCheckoutHandoff>()
	const claim = (state: AutomatedSellerCheckoutState): SbbCheckoutHandoff | null => {
		const token = state.handoffToken
		if (!token) return null
		const existing = claimed.get(token)
		if (existing) return stateMatches(state, existing) ? existing : null
		const handoff = store.take(token)
		if (!handoff || !stateMatches(state, handoff)) return null
		claimed.set(token, handoff)
		return handoff
	}
	return {
		providerId: SBB_SELLER_ID,
		title: 'SBB',
		entryUrl: state => {
			const handoff = claim(state)
			return handoff ? entryUrl(handoff) : `${SBB_ORIGIN}${ENTRY_PATH}`
		},
		allowsUrl: (url, state) => {
			const handoff = claim(state)
			return handoff !== null && url === entryUrl(handoff)
		},
		scriptFor: (url, state) => {
			const handoff = claim(state)
			if (!handoff) return sellerCheckoutErrorScript(SBB_SELLER_ID, 'Die SBB-Auswahl ist abgelaufen')
			return url === entryUrl(handoff) ? pageScript(handoff) : null
		},
		isReadyUrl: (url, state) => {
			const handoff = claim(state)
			return handoff !== null && url === entryUrl(handoff)
		},
		finish: state => {
			if (!state.handoffToken) return
			claimed.delete(state.handoffToken)
			store.discard(state.handoffToken)
		},
	}
}
