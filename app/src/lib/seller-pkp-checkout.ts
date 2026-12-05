import {
	createAutomatedSellerBookingLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import {
	PKP_SELLER_ID, type PkpExactBookingContext, type PkpExactBookingResolver,
} from './seller-pkp.js'

const PKP_WEB_ORIGIN = 'https://ebilet.intercity.pl'
const PKP_API_ORIGIN = 'https://api-gateway.intercity.pl'
const ENTRY_PATH = '/polaczenia-miedzynarodowe'
const CHOICE_PATH = `${ENTRY_PATH}/wybormiejsc`
const DEFAULT_TTL_MS = 3 * 60_000
const DEFAULT_MAX_ENTRIES = 8
const TOKEN = /^[a-f0-9]{64}$/
const SAFE_TEXT = /^[A-Za-z0-9._:@+ -]{1,180}$/
const CONNECTION_KEY = /^[A-Za-z0-9 _:+|.-]{12,2000}$/
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/

interface PkpCheckoutLegProof {
	trainNumber: number
	trainCategory: string
	departureLocal: string
	arrivalLocal: string
	originUic: number
	destinationUic: number
}

/** Sanitized exact PKP fare retained only until this WebView consumes it. */
export interface PkpCheckoutHandoff {
	entryUrl: string
	connectionKey: string
	proposalId: string
	proposalExpiresAt: number
	fareName: string
	linkFareName: string
	totalPln: number
	originName: string
	destinationName: string
	travelClass: 2
	placeType: 1
	legs: readonly PkpCheckoutLegProof[]
}

interface StoredHandoff {
	expiresAt: number
	handoff: PkpCheckoutHandoff
}

export interface PkpCheckoutHandoffStore {
	put (handoff: PkpCheckoutHandoff): string | null
	take (token: string): PkpCheckoutHandoff | null
	discard (token: string): void
}

export interface PkpCheckoutHandoffStoreOptions {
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

/** Bounded one-use memory for PKP's expiring anonymous proposal. */
export const createPkpCheckoutHandoffStore = ({
	now = Date.now,
	randomBytes = defaultRandomBytes,
	ttlMs = DEFAULT_TTL_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
}: PkpCheckoutHandoffStoreOptions = {}): PkpCheckoutHandoffStore => {
	if (!Number.isFinite(ttlMs) || ttlMs < 1_000 || ttlMs > 15 * 60_000 ||
		!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 32) {
		throw new Error('Invalid PKP checkout store bounds')
	}
	const entries = new Map<string, StoredHandoff>()
	const purge = (): void => {
		const current = now()
		for (const [token, value] of entries) if (value.expiresAt <= current) entries.delete(token)
	}
	return {
		put (handoff) {
			purge()
			const expiresAt = Math.min(now() + ttlMs, handoff.proposalExpiresAt)
			if (!Number.isFinite(expiresAt) || expiresAt <= now()) return null
			while (entries.size >= maxEntries) {
				const first = entries.keys().next().value as string | undefined
				if (!first) break
				entries.delete(first)
			}
			for (let attempt = 0; attempt < 3; attempt += 1) {
				let token: string
				try { token = tokenFor(randomBytes(32)) } catch { return null }
				if (!TOKEN.test(token) || entries.has(token)) continue
				entries.set(token, { expiresAt, handoff })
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
	return SAFE_TEXT.test(clean) ? clean : 'Verified PKP fare'
}

const providerId = (identifiers: readonly string[]): string | null => {
	const found = identifiers.find(identifier => identifier.startsWith(`${PKP_SELLER_ID}:`))
	const value = found?.slice(`${PKP_SELLER_ID}:`.length).trim()
	return value && SAFE_TEXT.test(value) ? value : null
}

const normalizedTrain = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '')

const entryUrlMatches = (
	context: PkpExactBookingContext,
	legs: readonly PkpCheckoutLegProof[],
): boolean => {
	let url: URL
	try { url = new URL(context.entryUrl) } catch { return false }
	const first = legs[0]
	const last = legs.at(-1)
	return url.origin === PKP_WEB_ORIGIN && url.pathname === ENTRY_PATH &&
		url.searchParams.get('dwyj') === context.request.isoDay &&
		url.searchParams.get('swyj') === String(first?.originUic) &&
		url.searchParams.get('sprzy') === String(last?.destinationUic) &&
		url.searchParams.get('time') === first?.departureLocal.slice(11, 16) &&
		url.searchParams.get('przy') === '0' &&
		(url.searchParams.get('sprzez') ?? '') === '' &&
		url.searchParams.get('ticket100') === '1010' &&
		(url.searchParams.get('ticket50') ?? '') === '' &&
		url.searchParams.get('polbez') === '0'
}

const localMatchesInstant = (local: string, instant: string | null): boolean =>
	LOCAL_DATE_TIME.test(local) && instant !== null &&
	local.replace(' ', 'T') === instant.slice(0, 19)

const handoffFrom = (context: PkpExactBookingContext, now: number): PkpCheckoutHandoff | null => {
	if (!SAFE_TEXT.test(context.proposalId) || !CONNECTION_KEY.test(context.connectionKey) ||
		!Number.isFinite(context.proposalExpiresAt) || context.proposalExpiresAt <= now ||
		context.fareName.trim().length === 0 || context.fareName.length > 180 ||
		!Number.isFinite(context.total.amount) || context.total.amount <= 0 ||
		context.total.currency !== 'PLN' || context.travelClass !== 2 || context.placeType !== 1 ||
		context.request.travelClass !== 'second' || context.request.bikeCarriage ||
		context.request.travellers.length !== 1) return null
	const traveller = context.request.travellers[0]
	if (!traveller || traveller.type !== 'ERWACHSENER' || traveller.bahncard !== null ||
		traveller.deutschlandTicket === true ||
		(traveller.age !== undefined && (!Number.isInteger(traveller.age) ||
			traveller.age < 27 || traveller.age > 64))) return null

	const originId = providerId(context.request.origin.identifiers)
	const destinationId = providerId(context.request.destination.identifiers)
	const requestLegs = context.request.itinerary.legs.filter(leg => leg.mode === 'rail')
	if (!originId || !destinationId || requestLegs.length === 0 || requestLegs.length > 12 ||
		requestLegs.length !== context.segments.length ||
		context.request.itinerary.legs.some(leg => leg.mode !== 'rail')) return null
	const legs: PkpCheckoutLegProof[] = []
	for (let index = 0; index < requestLegs.length; index += 1) {
		const requestLeg = requestLegs[index]
		const segment = context.segments[index]
		if (!requestLeg || !segment || !Number.isSafeInteger(segment.trainNumber) || segment.trainNumber <= 0 ||
			!SAFE_TEXT.test(segment.trainCategory) || !Number.isSafeInteger(segment.originUic) ||
			!Number.isSafeInteger(segment.destinationUic) ||
			!localMatchesInstant(segment.departureLocal, requestLeg.departure) ||
			!localMatchesInstant(segment.arrivalLocal, requestLeg.arrival) ||
			normalizedTrain(segment.trainCategory) !== normalizedTrain(requestLeg.trainCategory ?? '') ||
			String(segment.trainNumber) !== requestLeg.trainNumber) return null
		legs.push({ ...segment })
	}
	if (!entryUrlMatches(context, legs)) return null
	const linkFareName = safeLinkName(context.fareName)
	return {
		entryUrl: context.entryUrl,
		connectionKey: context.connectionKey,
		proposalId: context.proposalId,
		proposalExpiresAt: context.proposalExpiresAt,
		fareName: context.fareName.trim(),
		linkFareName,
		totalPln: Number(context.total.amount.toFixed(2)),
		originName: context.request.origin.displayName?.trim() ?? originId,
		destinationName: context.request.destination.displayName?.trim() ?? destinationId,
		travelClass: 2,
		placeType: 1,
		legs,
	}
}

/** Bind the exact PKP proposal to one fresh official webshop flow. */
export const createPkpAutomatedBookingResolver = (
	store: PkpCheckoutHandoffStore,
	now: () => number = Date.now,
): PkpExactBookingResolver => async context => {
	const handoff = handoffFrom(context, now())
	if (!handoff) return null
	const token = store.put(handoff)
	if (!token) return null
	const link = createAutomatedSellerBookingLink(
		PKP_SELLER_ID, context.request, handoff.proposalId, handoff.linkFareName, token,
	)
	if (!link) { store.discard(token); return null }
	return { ...link, precision: 'fare', automation: 'same-origin-webview' }
}

const stateMatches = (
	state: AutomatedSellerCheckoutState,
	handoff: PkpCheckoutHandoff,
): boolean => state.providerId === PKP_SELLER_ID && state.handoffToken !== undefined &&
	state.fareId === handoff.proposalId && state.fareName === handoff.linkFareName

const criticalSearchMatches = (candidate: URL, entry: URL): boolean =>
	['dwyj', 'swyj', 'sprzy', 'time', 'przy', 'sprzez', 'ticket100', 'ticket50', 'polbez'].every(key =>
		(candidate.searchParams.get(key) ?? '') === (entry.searchParams.get(key) ?? ''))

const choiceUrlMatches = (url: string, handoff: PkpCheckoutHandoff): boolean => {
	let candidate: URL
	let entry: URL
	try {
		candidate = new URL(url)
		entry = new URL(handoff.entryUrl)
	} catch {
		return false
	}
	return candidate.origin === PKP_WEB_ORIGIN && candidate.pathname === CHOICE_PATH &&
		criticalSearchMatches(candidate, entry)
}

const pageScript = (
	handoff: PkpCheckoutHandoff,
	token: string,
	stage: 'entry' | 'choice',
): string => `void(()=>{
	const expected=${JSON.stringify({ ...handoff, token, stage, apiOrigin: PKP_API_ORIGIN })
		.replace(/</g, '\\u003c').replace(/>/g, '\\u003e')};
	const fail=message=>{try{window.__bahnsparerPkpNetwork?.restore();}catch(_){}
		window.mobileApp.postMessage({detail:{kind:'bahnsparer-seller-error',providerId:'pkp',message}});};
	if(Date.now()>=expected.proposalExpiresAt){fail('Das PKP-Angebot ist abgelaufen');return;}
	const normalized=value=>String(value||'').normalize('NFKC').toLocaleLowerCase()
		.replace(/[^\\p{L}\\p{N}]+/gu,'');
	const requestUrl=input=>typeof input==='string'?input:(input&&typeof input.url==='string'?input.url:'');
	const blocked=(input,body)=>{try{const url=new URL(requestUrl(input),location.href);
		if(url.origin!==expected.apiOrigin)return false;
		if(url.pathname.includes('/server/private/'))return true;
		if(!url.pathname.endsWith('/server/public/endpoint/Sprzedaz'))return false;
		if(typeof body!=='string')return true;const method=JSON.parse(body).metoda;
		return !['sprawdzCene','sprawdzCenyLite','sprawdzZnizki'].includes(method);
	}catch(_){return true;}};
	if(!window.__bahnsparerPkpNetwork){const originalFetch=window.fetch.bind(window);
		const xhrOpen=XMLHttpRequest.prototype.open,xhrSend=XMLHttpRequest.prototype.send;
		const requests=new WeakMap();
		const guardedFetch=(input,init)=>blocked(input,init&&init.body)
			?Promise.reject(new Error('PKP checkout mutation blocked')):originalFetch(input,init);
		const guardedOpen=function(method,url,...rest){requests.set(this,{method,url});return xhrOpen.call(this,method,url,...rest);};
		const guardedSend=function(body){const request=requests.get(this);if(request&&blocked(request.url,body))
			throw new Error('PKP checkout mutation blocked');return xhrSend.call(this,body);};
		window.fetch=guardedFetch;XMLHttpRequest.prototype.open=guardedOpen;XMLHttpRequest.prototype.send=guardedSend;
		window.__bahnsparerPkpNetwork={restore:()=>{if(window.fetch===guardedFetch)window.fetch=originalFetch;
			if(XMLHttpRequest.prototype.open===guardedOpen)XMLHttpRequest.prototype.open=xhrOpen;
			if(XMLHttpRequest.prototype.send===guardedSend)XMLHttpRequest.prototype.send=xhrSend;
			delete window.__bahnsparerPkpNetwork;}};}
	const routeMatches=root=>{const text=normalized(root.textContent);
		const stationVisible=name=>{const full=normalized(name);return text.includes(full)||
			(full.length>12&&text.includes(full.slice(0,12)));};
		if(!stationVisible(expected.originName)||!stationVisible(expected.destinationName))return false;
		return expected.legs.every(leg=>text.includes(normalized(String(leg.trainNumber)))&&
			text.includes(normalized(leg.departureLocal.slice(11,16)))&&
			text.includes(normalized(leg.arrivalLocal.slice(11,16))));};
	if(expected.stage==='choice'){const marker=window.__bahnsparerPkpExact;
		if(!marker||marker.token!==expected.token||marker.proposalId!==expected.proposalId||marker.phase!=='confirmed'){
			fail('PKP hat die exakte Tarifauswahl verloren');return;}
		const deadline=Date.now()+25000;const wait=()=>{if(routeMatches(document.body)){
			window.__bahnsparerPkpNetwork?.restore();
			window.mobileApp.postMessage({detail:{kind:'bahnsparer-seller-ready',providerId:'pkp'}});return;}
			if(Date.now()>=deadline){fail('PKP hat die exakte Verbindung nicht best\u00e4tigt');return;}
			setTimeout(wait,150);};wait();return;}
	let marker=window.__bahnsparerPkpExact;
	if(!marker||marker.token!==expected.token){marker={token:expected.token,proposalId:expected.proposalId,phase:'card'};
		window.__bahnsparerPkpExact=marker;}
	const deadline=Date.now()+30000;const wait=()=>{try{
		const consent=Array.from(document.querySelectorAll('button,[role="button"]')).filter(button=>
			normalized(button.textContent)==='necessarycookiesonly'&&!button.disabled&&!button.hidden&&
			button.getClientRects().length===1);
		if(consent.length>1)throw new Error('ambiguous-consent');
		if(consent.length===1){consent[0].click();setTimeout(wait,150);return;}
		const card=document.getElementById(expected.connectionKey);
		if(!card||!routeMatches(card)){if(Date.now()>=deadline)throw new Error('connection');setTimeout(wait,150);return;}
		if(marker.phase==='card'){const buttons=Array.from(card.querySelectorAll('button[data-testid="OutlineButton"]'))
			.filter(button=>!button.disabled&&!button.hidden);
			if(buttons.length!==1){if(Date.now()>=deadline)throw new Error('ambiguous-card');setTimeout(wait,150);return;}
			marker.phase='expanded';buttons[0].click();setTimeout(wait,150);return;}
		if(marker.phase==='expanded'){const amount=expected.totalPln.toFixed(2);
			const money=[amount,amount.replace('.',',')];
			const buttons=Array.from(card.querySelectorAll('button[data-testid="SuperPromo-select-seat-type-1"]'));
			const matches=buttons.filter(button=>{const box=button.closest('div[class*="SuperPromo_border_container"]');
				const heading=box&&box.querySelector('h4');const text=(box&&box.textContent||'').replace(/\\s+/g,'');
				return box&&heading&&/(klasa|class|\\u043a\\u043b\\u0430\\u0441)\\s*2/i.test(heading.textContent||'')&&
					money.some(value=>text.includes(value))&&!button.disabled;});
			if(matches.length>1)throw new Error('ambiguous-fare');
			if(matches.length===1){marker.phase='fare';matches[0].click();setTimeout(wait,150);return;}
			if(Date.now()>=deadline)throw new Error('fare');setTimeout(wait,150);return;}
		if(marker.phase==='fare'){const dialogs=Array.from(document.querySelectorAll('[role="dialog"],[aria-modal="true"]'))
			.filter(dialog=>normalized(dialog.textContent).includes(normalized(expected.fareName)));
			if(dialogs.length>1)throw new Error('ambiguous-confirmation');
			if(dialogs.length===1){const confirms=Array.from(dialogs[0].querySelectorAll('button[data-testid="ConfirmButton"]'))
				.filter(button=>!button.disabled&&!button.hidden);
				if(confirms.length!==1)throw new Error('confirmation');
				marker.phase='confirmed';confirms[0].click();return;}
			if(Date.now()>=deadline)throw new Error('confirmation');setTimeout(wait,150);return;}
	}catch(_){fail('PKP konnte den exakten Tarif nicht vorbereiten');}};wait();
})();`

/** Select the exact fare and stop on PKP's seat-choice page before ticket generation. */
export const createPkpSellerCheckoutFlow = (
	store: PkpCheckoutHandoffStore,
): SellerCheckoutFlow => {
	const claimed = new Map<string, PkpCheckoutHandoff>()
	const claim = (state: AutomatedSellerCheckoutState): PkpCheckoutHandoff | null => {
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
		providerId: PKP_SELLER_ID,
		title: 'PKP Intercity',
		entryUrl: state => {
			const handoff = claim(state)
			return handoff?.entryUrl ?? `${PKP_WEB_ORIGIN}${ENTRY_PATH}`
		},
		allowsUrl: (url, state) => {
			const handoff = claim(state)
			return handoff !== null && (url === handoff.entryUrl || choiceUrlMatches(url, handoff))
		},
		scriptFor: (url, state) => {
			const handoff = claim(state)
			if (!handoff || !state.handoffToken) {
				return sellerCheckoutErrorScript(PKP_SELLER_ID, 'Die PKP-Auswahl ist abgelaufen')
			}
			if (url === handoff.entryUrl) return pageScript(handoff, state.handoffToken, 'entry')
			return choiceUrlMatches(url, handoff)
				? pageScript(handoff, state.handoffToken, 'choice')
				: null
		},
		isReadyUrl: (url, state) => {
			const handoff = claim(state)
			return handoff !== null && choiceUrlMatches(url, handoff)
		},
		finish: state => {
			if (!state.handoffToken) return
			claimed.delete(state.handoffToken)
			store.discard(state.handoffToken)
		},
	}
}
