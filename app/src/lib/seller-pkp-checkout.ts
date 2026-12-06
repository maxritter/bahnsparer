import type { AutomatedSellerCheckoutState } from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import {
	PKP_SELLER_ID, type PkpExactBookingContext, type PkpExactBookingResolver,
} from './seller-pkp.js'
import { fullFareAdult } from './seller-pkp-request.js'
import {
	checkoutStateMatches, createExpiryCappedHandoffStore, safeLinkFareName,
} from './seller-checkout-handoff-store.js'
import {
	createHandoffClaims, scriptJson, storeAutomatedHandoffLink,
	type OneUseHandoffStore, type OneUseHandoffStoreOptions,
} from './seller-checkout-handoff.js'

const PKP_WEB_ORIGIN = 'https://ebilet.intercity.pl'
const PKP_API_ORIGIN = 'https://api-gateway.intercity.pl'
const ENTRY_PATH = '/polaczenia-miedzynarodowe'
const CHOICE_PATH = `${ENTRY_PATH}/wybormiejsc`
const DEFAULT_TTL_MS = 3 * 60_000
const DEFAULT_MAX_ENTRIES = 8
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

export type PkpCheckoutHandoffStore = OneUseHandoffStore<PkpCheckoutHandoff>

export type PkpCheckoutHandoffStoreOptions = OneUseHandoffStoreOptions

/** Bounded one-use memory for PKP's expiring anonymous proposal. */
export const createPkpCheckoutHandoffStore = ({
	ttlMs = DEFAULT_TTL_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
	...options
}: PkpCheckoutHandoffStoreOptions = {}): PkpCheckoutHandoffStore =>
	createExpiryCappedHandoffStore<PkpCheckoutHandoff>(
		{ ttlMs, maxEntries, ...options },
		'Invalid PKP checkout store bounds',
		handoff => handoff.proposalExpiresAt,
	)

const providerId = (identifiers: readonly string[]): string | null => {
	const found = identifiers.find(identifier => identifier.startsWith(`${PKP_SELLER_ID}:`))
	const value = found?.slice(`${PKP_SELLER_ID}:`.length).trim()
	return value && SAFE_TEXT.test(value) ? value : null
}

const normalizedTrain = (value: string): string => value.toLowerCase().replaceAll(/[^a-z0-9]/g, '')

const parsedUrl = (value: string): URL | null => {
	try {
		return new URL(value)
	} catch {
		return null
	}
}

/** The search parameters PKP's own entry link must carry for this exact trip. */
const expectedEntrySearch = (
	isoDay: string,
	first: PkpCheckoutLegProof,
	last: PkpCheckoutLegProof,
): ReadonlyArray<readonly [string, string]> => [
	['dwyj', isoDay],
	['swyj', String(first.originUic)],
	['sprzy', String(last.destinationUic)],
	['time', first.departureLocal.slice(11, 16)],
	['przy', '0'],
	['sprzez', ''],
	['ticket100', '1010'],
	['ticket50', ''],
	['polbez', '0'],
]

// PKP leaves these two parameters empty; a missing one reads as empty. Every other key must be present.
const OPTIONAL_ENTRY_KEYS: ReadonlySet<string> = new Set(['sprzez', 'ticket50'])

const searchValue = (url: URL, key: string): string | null => {
	const value = url.searchParams.get(key)
	return value === null && OPTIONAL_ENTRY_KEYS.has(key) ? '' : value
}

const entryUrlMatches = (
	context: PkpExactBookingContext,
	legs: readonly PkpCheckoutLegProof[],
): boolean => {
	const url = parsedUrl(context.entryUrl)
	const first = legs[0]
	const last = legs.at(-1)
	if (!url || !first || !last) {
		return false
	}
	return url.origin === PKP_WEB_ORIGIN && url.pathname === ENTRY_PATH &&
		expectedEntrySearch(context.request.isoDay, first, last)
			.every(([key, value]) => searchValue(url, key) === value)
}

const localMatchesInstant = (local: string, instant: string | null): boolean =>
	LOCAL_DATE_TIME.test(local) && instant !== null &&
	local.replace(' ', 'T') === instant.slice(0, 19)

const MAX_LEGS = 12

const proposalValid = (context: PkpExactBookingContext, now: number): boolean =>
	SAFE_TEXT.test(context.proposalId) &&
	CONNECTION_KEY.test(context.connectionKey) &&
	Number.isFinite(context.proposalExpiresAt) &&
	context.proposalExpiresAt > now

const fareValid = (context: PkpExactBookingContext): boolean =>
	context.fareName.trim().length > 0 &&
	context.fareName.length <= 180 &&
	Number.isFinite(context.total.amount) &&
	context.total.amount > 0

/** PKP's anonymous proposal covers one second-class seat in PLN, without a bike. */
const productValid = (context: PkpExactBookingContext): boolean =>
	context.total.currency === 'PLN' &&
	context.travelClass === 2 &&
	context.placeType === 1 &&
	context.request.travelClass === 'second'

const partyValid = ({ request }: PkpExactBookingContext): boolean =>
	!request.bikeCarriage && request.travellers.length === 1 && fullFareAdult(request.travellers[0])

type PkpSegment = PkpExactBookingContext['segments'][number]
type PkpRequestLeg = PkpExactBookingContext['request']['itinerary']['legs'][number]

const positiveSafeInteger = (value: number): boolean => Number.isSafeInteger(value) && value > 0

const segmentIdsValid = (segment: PkpSegment): boolean =>
	positiveSafeInteger(segment.trainNumber) &&
	SAFE_TEXT.test(segment.trainCategory) &&
	Number.isSafeInteger(segment.originUic) &&
	Number.isSafeInteger(segment.destinationUic)

const segmentTimesMatch = (segment: PkpSegment, requestLeg: PkpRequestLeg): boolean =>
	localMatchesInstant(segment.departureLocal, requestLeg.departure) &&
	localMatchesInstant(segment.arrivalLocal, requestLeg.arrival)

const segmentTrainMatches = (segment: PkpSegment, requestLeg: PkpRequestLeg): boolean =>
	normalizedTrain(segment.trainCategory) === normalizedTrain(requestLeg.trainCategory ?? '') &&
	String(segment.trainNumber) === requestLeg.trainNumber

const segmentMatches = (segment: PkpSegment, requestLeg: PkpRequestLeg): boolean =>
	segmentIdsValid(segment) &&
	segmentTimesMatch(segment, requestLeg) &&
	segmentTrainMatches(segment, requestLeg)

/** Proven PKP legs for an all-rail itinerary, or null when any segment differs. */
const legProofs = (context: PkpExactBookingContext): PkpCheckoutLegProof[] | null => {
	const requestLegs = context.request.itinerary.legs
	if (requestLegs.length === 0 || requestLegs.length > MAX_LEGS || requestLegs.length !== context.segments.length) {
		return null
	}
	const legs: PkpCheckoutLegProof[] = []
	for (const [index, requestLeg] of requestLegs.entries()) {
		const segment = context.segments[index]
		if (requestLeg.mode !== 'rail' || !segment || !segmentMatches(segment, requestLeg)) {
			return null
		}
		legs.push({ ...segment })
	}
	return legs
}

const handoffFrom = (context: PkpExactBookingContext, now: number): PkpCheckoutHandoff | null => {
	if (!proposalValid(context, now) || !fareValid(context) || !productValid(context) || !partyValid(context)) {
		return null
	}
	const originId = providerId(context.request.origin.identifiers)
	const destinationId = providerId(context.request.destination.identifiers)
	const legs = legProofs(context)
	if (!originId || !destinationId || !legs || !entryUrlMatches(context, legs)) {
		return null
	}
	return {
		entryUrl: context.entryUrl,
		connectionKey: context.connectionKey,
		proposalId: context.proposalId,
		proposalExpiresAt: context.proposalExpiresAt,
		fareName: context.fareName.trim(),
		linkFareName: safeLinkFareName(context.fareName, 'Verified PKP fare'),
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
	if (!handoff) {
		return null
	}
	return storeAutomatedHandoffLink(store, handoff, {
		sellerId: PKP_SELLER_ID, request: context.request, fareId: handoff.proposalId, fareName: handoff.linkFareName,
	})
}

const stateMatches = (
	state: AutomatedSellerCheckoutState,
	handoff: PkpCheckoutHandoff,
): boolean =>
	checkoutStateMatches(state, PKP_SELLER_ID, { fareId: handoff.proposalId, linkFareName: handoff.linkFareName })

const criticalSearchMatches = (candidate: URL, entry: URL): boolean =>
	['dwyj', 'swyj', 'sprzy', 'time', 'przy', 'sprzez', 'ticket100', 'ticket50', 'polbez'].every(key =>
		(candidate.searchParams.get(key) ?? '') === (entry.searchParams.get(key) ?? ''))

const choiceUrlMatches = (url: string, handoff: PkpCheckoutHandoff): boolean => {
	const candidate = parsedUrl(url)
	const entry = parsedUrl(handoff.entryUrl)
	if (!candidate || !entry) {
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
	const expected=${scriptJson({ ...handoff, token, stage, apiOrigin: PKP_API_ORIGIN })};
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
		const spellings=name=>[name,String(name||'').replace(/\\bhbf\\b/gi,'Hauptbahnhof')];
		const stationVisible=name=>spellings(name).some(spelling=>{const full=normalized(spelling);
			return text.includes(full)||(full.length>12&&text.includes(full.slice(0,12)));});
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

const allowedUrl = (url: string, handoff: PkpCheckoutHandoff | null): boolean =>
	handoff !== null && (url === handoff.entryUrl || choiceUrlMatches(url, handoff))

const stageFor = (url: string, handoff: PkpCheckoutHandoff): 'entry' | 'choice' | null => {
	if (url === handoff.entryUrl) {
		return 'entry'
	}
	return choiceUrlMatches(url, handoff) ? 'choice' : null
}

/** Select the exact fare and stop on PKP's seat-choice page before ticket generation. */
export const createPkpSellerCheckoutFlow = (
	store: PkpCheckoutHandoffStore,
): SellerCheckoutFlow => {
	const claims = createHandoffClaims(store, (handoff, state) => stateMatches(state, handoff))
	return {
		providerId: PKP_SELLER_ID,
		title: 'PKP Intercity',
		entryUrl: state => claims.claim(state)?.entryUrl ?? `${PKP_WEB_ORIGIN}${ENTRY_PATH}`,
		allowsUrl: (url, state) => allowedUrl(url, claims.claim(state)),
		scriptFor: (url, state) => {
			const handoff = claims.claim(state)
			if (!handoff || !state.handoffToken) {
				return sellerCheckoutErrorScript(PKP_SELLER_ID, 'Die PKP-Auswahl ist abgelaufen')
			}
			const stage = stageFor(url, handoff)
			return stage ? pageScript(handoff, state.handoffToken, stage) : null
		},
		isReadyUrl: (url, state) => {
			const handoff = claims.claim(state)
			return handoff !== null && choiceUrlMatches(url, handoff)
		},
		finish: state => claims.release(state),
	}
}
