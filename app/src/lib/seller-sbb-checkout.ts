import type { AutomatedSellerCheckoutState } from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import {
	SBB_SELLER_ID, type SbbExactBookingContext, type SbbExactBookingResolver,
} from './seller-sbb.js'
import { checkoutStateMatches, safeLinkFareName } from './seller-checkout-handoff-store.js'
import {
	createHandoffClaims, createOneUseHandoffStore, storeAutomatedHandoffLink,
	type OneUseHandoffStore, type OneUseHandoffStoreOptions,
} from './seller-checkout-handoff.js'

const SBB_ORIGIN = 'https://shop.sbb.ch'
const ENTRY_PATH = '/offers/en/alw/ip-offers/outward'
const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_ENTRIES = 8
const SBB_CURRENCY = 'CHF'

export interface SbbCheckoutHandoff {
	tripId: string
	offerId: string
	fareName: string
	linkFareName: string
	flexibility: string
	total: { amount: number, currency: string }
}

export type SbbCheckoutHandoffStore = OneUseHandoffStore<SbbCheckoutHandoff>

export type SbbCheckoutHandoffStoreOptions = OneUseHandoffStoreOptions

export const createSbbCheckoutHandoffStore = ({
	ttlMs = DEFAULT_TTL_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
	...options
}: SbbCheckoutHandoffStoreOptions = {}): SbbCheckoutHandoffStore =>
	createOneUseHandoffStore<SbbCheckoutHandoff>({ ttlMs, maxEntries, ...options }, 'Invalid SBB checkout store bounds')

/** Whether a trimmed value is at least `min` long and the raw value at most `max`. */
const boundedText = (value: string, min: number, max: number): boolean =>
	value.trim().length >= min && value.length <= max

const textFieldsValid = (context: SbbExactBookingContext): boolean =>
	boundedText(context.tripId, 8, 4000) &&
	boundedText(context.offerId, 4, 180) &&
	boundedText(context.fareName, 1, 180) &&
	boundedText(context.flexibility, 1, 80)

const totalValid = ({ amount, currency }: SbbExactBookingContext['total']): boolean =>
	Number.isFinite(amount) && amount > 0 && currency === SBB_CURRENCY

const handoffFrom = (context: SbbExactBookingContext): SbbCheckoutHandoff | null => {
	if (!textFieldsValid(context) || !totalValid(context.total)) {
		return null
	}
	return {
		tripId: context.tripId.trim(),
		offerId: context.offerId.trim(),
		fareName: context.fareName.trim(),
		linkFareName: safeLinkFareName(context.fareName, 'Verified SBB fare'),
		flexibility: context.flexibility.trim(),
		total: { amount: Number(context.total.amount.toFixed(2)), currency: SBB_CURRENCY },
	}
}

/** Bind the exact API offer to one fresh official SBB fare screen. */
export const createSbbAutomatedBookingResolver = (
	store: SbbCheckoutHandoffStore,
): SbbExactBookingResolver => async context => {
	const handoff = handoffFrom(context)
	if (!handoff) {
		return null
	}
	return storeAutomatedHandoffLink(store, handoff, {
		sellerId: SBB_SELLER_ID, request: context.request, fareId: handoff.offerId, fareName: handoff.linkFareName,
	})
}

const entryUrl = (handoff: SbbCheckoutHandoff): string =>
	`${SBB_ORIGIN}${ENTRY_PATH}?tripId=${encodeURIComponent(handoff.tripId)}`

// String.raw so the emitted `\s+` is a real whitespace class; the JSON escapes only `<` and `>`.
const pageScript = (handoff: SbbCheckoutHandoff): string => String.raw`void(()=>{
	const expected=${JSON.stringify(handoff).replaceAll('<', String.raw`\u003c`).replaceAll('>', String.raw`\u003e`)};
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
): boolean =>
	checkoutStateMatches(state, SBB_SELLER_ID, { fareId: handoff.offerId, linkFareName: handoff.linkFareName })

const entryUrlFor = (handoff: SbbCheckoutHandoff | null): string =>
	handoff ? entryUrl(handoff) : `${SBB_ORIGIN}${ENTRY_PATH}`

const isEntryUrl = (url: string, handoff: SbbCheckoutHandoff | null): boolean =>
	handoff !== null && url === entryUrl(handoff)

/** Select the exact fare locally and stop before SBB's /ip/preorders mutation. */
export const createSbbSellerCheckoutFlow = (
	store: SbbCheckoutHandoffStore,
): SellerCheckoutFlow => {
	const claims = createHandoffClaims(store, (handoff, state) => stateMatches(state, handoff))
	return {
		providerId: SBB_SELLER_ID,
		title: 'SBB',
		entryUrl: state => entryUrlFor(claims.claim(state)),
		allowsUrl: (url, state) => isEntryUrl(url, claims.claim(state)),
		scriptFor: (url, state) => {
			const handoff = claims.claim(state)
			if (!handoff) {
				return sellerCheckoutErrorScript(SBB_SELLER_ID, 'Die SBB-Auswahl ist abgelaufen')
			}
			return url === entryUrl(handoff) ? pageScript(handoff) : null
		},
		isReadyUrl: (url, state) => isEntryUrl(url, claims.claim(state)),
		finish: state => claims.release(state),
	}
}
