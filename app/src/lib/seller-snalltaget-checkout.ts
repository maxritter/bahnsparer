import {
	createAutomatedSellerBookingLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import {
	SNALLTAGET_SEARCH_ENDPOINT, SNALLTAGET_SELLER_ID, SNALLTAGET_RAIL_SERVICES,
	type SnalltagetExactBookingContext, type SnalltagetExactBookingLink,
	type SnalltagetExactBookingResolver,
} from './seller-snalltaget.js'

const BOOKING_ORIGIN = 'https://boka.snalltaget.se'
const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_ENTRIES = 8
const TOKEN = /^[a-f0-9]{64}$/
const UIC = /^\d{9}$/
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/

export interface SnalltagetCheckoutHandoff {
	searchRequest: SnalltagetExactBookingContext['searchRequest']
	routeId: string
	legId: string
	trainNumber: string
	departureTime: string
	arrivalTime: string
	originUic: string
	destinationUic: string
	bundleId: string
	productFamilyId: 'SPSF' | 'SPFF'
	flexibility: 'rebookable' | 'refundable'
	fareName: string
	totalSek: number
}

export interface SnalltagetCheckoutHandoffStore {
	put (handoff: SnalltagetCheckoutHandoff): string | null
	take (token: string): SnalltagetCheckoutHandoff | null
	discard (token: string): void
}

export interface SnalltagetCheckoutHandoffStoreOptions {
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	ttlMs?: number
	maxEntries?: number
}

interface StoredHandoff {
	expiresAt: number
	handoff: SnalltagetCheckoutHandoff
}

const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

const hexToken = (bytes: Uint8Array): string =>
	Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

const handoffFrom = (context: SnalltagetExactBookingContext): SnalltagetCheckoutHandoff | null => {
	const leg = context.request.itinerary.legs[0]
	if (!leg || context.request.itinerary.legs.length !== 1 || context.request.travelClass !== 'second' ||
		context.request.travellers.length !== 1 || context.request.bikeCarriage ||
		context.searchRequest.departure !== context.request.isoDay || context.searchRequest.oppositedate !== null ||
		context.searchRequest.passengers.length !== 1 ||
		context.searchRequest.passengers[0]?.type !== 'AD' || context.searchRequest.travelWithpet !== false ||
		!UIC.test(context.originUic) || !UIC.test(context.destinationUic) ||
		!LOCAL_DATE_TIME.test(context.departureTime) || !LOCAL_DATE_TIME.test(context.arrivalTime) ||
		context.departureTime.slice(0, 16) !== leg.departure?.slice(0, 16) ||
		context.arrivalTime.slice(0, 16) !== leg.arrival?.slice(0, 16) ||
		context.trainNumber.replace(/^0+/, '') !== leg.trainNumber?.trim().replace(/^0+/, '') ||
		(context.productFamilyId === 'SPSF' && context.flexibility !== 'rebookable') ||
		(context.productFamilyId === 'SPFF' && context.flexibility !== 'refundable') ||
		context.routeId.length < 20 || context.routeId.length > 4_000 ||
		context.legId.length < 20 || context.legId.length > 2_000 ||
		context.bundleId.length < 20 || context.bundleId.length > 4_000 ||
		context.fareName.trim().length === 0 || context.fareName.length > 180 ||
		!Number.isFinite(context.totalSek) || context.totalSek <= 0 || context.totalSek > 100_000) return null
	return {
		searchRequest: {
			...context.searchRequest,
			passengers: [{ type: 'AD' }],
		},
		routeId: context.routeId,
		legId: context.legId,
		trainNumber: context.trainNumber,
		departureTime: context.departureTime,
		arrivalTime: context.arrivalTime,
		originUic: context.originUic,
		destinationUic: context.destinationUic,
		bundleId: context.bundleId,
		productFamilyId: context.productFamilyId,
		flexibility: context.flexibility,
		fareName: context.fareName.trim(),
		totalSek: Number(context.totalSek.toFixed(2)),
	}
}

/** Create a bounded one-use store for an exact Snalltåget fare. */
export const createSnalltagetCheckoutHandoffStore = ({
	now = Date.now,
	randomBytes = defaultRandomBytes,
	ttlMs = DEFAULT_TTL_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
}: SnalltagetCheckoutHandoffStoreOptions = {}): SnalltagetCheckoutHandoffStore => {
	if (!Number.isFinite(ttlMs) || ttlMs < 1_000 || ttlMs > 15 * 60_000 ||
		!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 32) {
		throw new Error('Invalid Snallt\u00e5get checkout store bounds')
	}
	const entries = new Map<string, StoredHandoff>()
	const purgeExpired = (): void => {
		const current = now()
		for (const [token, stored] of entries) {
			if (stored.expiresAt <= current) entries.delete(token)
		}
	}
	return {
		put (handoff) {
			purgeExpired()
			while (entries.size >= maxEntries) {
				const oldest = entries.keys().next().value as string | undefined
				if (!oldest) break
				entries.delete(oldest)
			}
			for (let attempt = 0; attempt < 3; attempt += 1) {
				let token: string
				try {
					token = hexToken(randomBytes(32))
				} catch {
					return null
				}
				if (!TOKEN.test(token) || entries.has(token)) continue
				entries.set(token, { expiresAt: now() + ttlMs, handoff })
				return token
			}
			return null
		},
		take (token) {
			purgeExpired()
			const stored = entries.get(token)
			entries.delete(token)
			return stored?.handoff ?? null
		},
		discard (token) {
			entries.delete(token)
		},
	}
}

/** Convert a verified Snalltåget quote into a one-use automatic handoff. */
export const createSnalltagetAutomatedBookingResolver = (
	store: SnalltagetCheckoutHandoffStore,
): SnalltagetExactBookingResolver => async (
	context,
): Promise<SnalltagetExactBookingLink | null> => {
	const handoff = handoffFrom(context)
	if (!handoff) return null
	const token = store.put(handoff)
	if (!token) return null
	const link = createAutomatedSellerBookingLink(
		SNALLTAGET_SELLER_ID,
		context.request,
		context.productFamilyId,
		context.fareName,
		token,
	)
	if (!link) {
		store.discard(token)
		return null
	}
	return { ...link, precision: 'fare', automation: 'same-origin-webview' }
}

const entryUrl = (handoff: SnalltagetCheckoutHandoff): string => {
	const query = new URLSearchParams({
		showBooking: 'true',
		from: handoff.searchRequest.origin,
		to: handoff.searchRequest.destination,
		single: 'true',
		date: handoff.searchRequest.departure,
	})
	return `${BOOKING_ORIGIN}/en?${query.toString()}`
}

const scriptJson = (value: unknown): string => JSON.stringify(value)
	.replace(/</g, '\\u003c')
	.replace(/>/g, '\\u003e')
	.replace(/&/g, '\\u0026')
	.replace(/\u2028/g, '\\u2028')
	.replace(/\u2029/g, '\\u2029')

const pageScript = (handoff: SnalltagetCheckoutHandoff): string =>
	`void (async () => {
	const expected=${scriptJson(handoff)};
	const fail=message=>window.mobileApp.postMessage({detail:{
		kind:'bahnsparer-seller-error',providerId:'snalltaget',message
	}});
	try {
		if(window.__bahnsparerSnalltagetFlow)return;
		window.__bahnsparerSnalltagetFlow=true;
		const object=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:null;
		const text=value=>typeof value==='string'?value.trim():'';
		const number=value=>typeof value==='number'&&Number.isFinite(value)?value:null;
		const tokenResponse=await fetch('/token/v2',{method:'GET',credentials:'same-origin',headers:{
			Accept:'application/json','Accept-Language':'en','Content-Type':'application/json'}});
		if(!tokenResponse.ok)throw new Error('token');
		const token=await tokenResponse.json();const accessToken=text(token&&token.access_token);
		if(accessToken.length<20||accessToken.length>8192)throw new Error('token');
		const searchResponse=await fetch(${JSON.stringify(SNALLTAGET_SEARCH_ENDPOINT)},{method:'POST',headers:{
			Accept:'application/json','Accept-Language':'en','Content-Type':'application/json',
			Authorization:'Bearer '+accessToken},body:JSON.stringify(expected.searchRequest)});
		if(!searchResponse.ok)throw new Error('search');
		const search=await searchResponse.json();const offer=object(search)&&object(search.offer);
		const travels=offer&&Array.isArray(offer.travels)?offer.travels:[];
		const routes=travels.flatMap(travel=>object(travel)&&Array.isArray(travel.routes)?travel.routes:[]);
		const exactRoutes=routes.filter(route=>{if(!object(route)||text(route.id)!==expected.routeId||
			!Array.isArray(route.legs)||route.legs.length!==1||!Array.isArray(route.bundles))return false;
			const leg=object(route.legs[0]),from=leg&&object(leg.departureStation),to=leg&&object(leg.arrivalStation),
				type=leg&&object(leg.serviceType);
			return text(leg&&leg.id)===expected.legId&&text(leg&&leg.serviceName)===expected.trainNumber&&
				text(from&&from.uicStationCode)===expected.originUic&&text(to&&to.uicStationCode)===expected.destinationUic&&
				text(from&&from.departureTimestamp)===expected.departureTime&&
				text(to&&to.arrivalTimestamp)===expected.arrivalTime&&text(type&&type.name)==='Sn\u00e4llt\u00e5get'&&
				${JSON.stringify(SNALLTAGET_RAIL_SERVICES)}[text(type&&type.code)]===text(type&&type.modality);});
		if(exactRoutes.length!==1)throw new Error('route');
		const bundles=exactRoutes[0].bundles.filter(bundle=>object(bundle)&&text(bundle.id)===expected.bundleId&&
			text(bundle.productFamilyId)===expected.productFamilyId&&text(bundle.flexibility)===expected.flexibility&&
			number(bundle.price)===expected.totalSek&&Array.isArray(bundle.requiredItems)&&
			bundle.requiredItems.length===1&&bundle.requiredItems[0].required===true&&
			number(bundle.requiredItems[0].price)===expected.totalSek);
		if(bundles.length!==1)throw new Error('bundle');
		let stage='search';let ticks=0;const tick=()=>{ticks+=1;if(ticks>160){fail('Snallt\u00e5get hat den exakten Tarif nicht angezeigt');return;}
			const consent=Array.from(document.querySelectorAll('button,[role="button"]')).filter(button=>
				text(button.textContent).replace(/\\s+/g,' ').toLowerCase()==='necessary cookies only'&&
				!button.disabled&&!button.hidden&&button.getClientRects().length===1&&(()=>{
					const host=button.closest('.cc-window')||button;const style=getComputedStyle(host);
					return style.display!=='none'&&style.visibility!=='hidden'&&style.opacity!=='0';})());
			if(consent.length>1){fail('Snallt\u00e5get hat mehrere Cookie-Auswahlen angezeigt');return;}
			if(consent.length===1){consent[0].click();setTimeout(tick,150);return;}
			const root=document.querySelector('#s3-booking-container');if(!root){setTimeout(tick,150);return;}
			if(stage==='search'){
				const buttons=Array.from(root.querySelectorAll('button.btn-primary:not([disabled])'));
				const button=buttons.find(item=>/^search$/i.test(text(item.textContent)));
				if(button){stage='timetable';button.click();}setTimeout(tick,150);return;}
			if(stage==='timetable'){
				const cards=Array.from(root.querySelectorAll('.journey-advice'));
				const departure=expected.departureTime.slice(11,16),arrival=expected.arrivalTime.slice(11,16);
				const matches=cards.filter(card=>text(card.querySelector('.time')?.textContent).includes(departure)&&
					text(card.querySelector('.time')?.textContent).includes(arrival)&&
					/^(direct|no changes)$/i.test(text(card.querySelector('.segments-overview')?.textContent))&&
					text(card.querySelector('.price')?.textContent).replace(/\s+/g,'').includes(String(expected.totalSek)));
				if(matches.length===1){if(!matches[0].classList.contains('selected'))matches[0].click();
					else{const next=root.querySelector('.footer .submit button.btn-primary:not([disabled])');
						if(next){stage='fare';next.click();}}}setTimeout(tick,150);return;}
			const flex=Array.from(root.querySelectorAll('input[type=radio]')).find(input=>
				input.id==='flex_'+expected.flexibility);
			if(flex&&!flex.checked){flex.click();setTimeout(tick,150);return;}
			const bundle=Array.from(root.querySelectorAll('input[type=radio]')).find(input=>
				input.id==='bundle_'+expected.bundleId);
			if(bundle&&!bundle.checked){bundle.click();setTimeout(tick,150);return;}
			const normalized=text(root.textContent).replace(/\s+/g,' ').toLowerCase();
			if(flex&&flex.checked&&bundle&&bundle.checked&&normalized.includes(String(expected.totalSek))){
				window.mobileApp.postMessage({detail:{kind:'bahnsparer-seller-ready',providerId:'snalltaget'}});return;}
			setTimeout(tick,150);};tick();
	} catch (_) { fail('Snallt\u00e5get konnte den exakten Tarif nicht vorbereiten'); }
})();`

/** Create the strict Snalltåget flow that stops before its order-creating Continue action. */
export const createSnalltagetSellerCheckoutFlow = (
	store: SnalltagetCheckoutHandoffStore,
): SellerCheckoutFlow => {
	const claimed = new Map<string, SnalltagetCheckoutHandoff>()
	const claim = (state: AutomatedSellerCheckoutState): SnalltagetCheckoutHandoff | null => {
		const token = state.handoffToken
		if (!token) return null
		const existing = claimed.get(token)
		if (existing) return existing
		const handoff = store.take(token)
		if (!handoff) return null
		claimed.set(token, handoff)
		return handoff
	}
	return {
		providerId: SNALLTAGET_SELLER_ID,
		title: 'Sn\u00e4llt\u00e5get',
		entryUrl: state => {
			const handoff = claim(state)
			return handoff ? entryUrl(handoff) : `${BOOKING_ORIGIN}/en`
		},
		allowsUrl: (url, state) => {
			const handoff = claim(state)
			return handoff !== null && url === entryUrl(handoff)
		},
		scriptFor: (url, state) => {
			const handoff = claim(state)
			if (!handoff) return sellerCheckoutErrorScript(
				SNALLTAGET_SELLER_ID,
				'Die Snallt\u00e5get-Auswahl ist abgelaufen',
			)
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
