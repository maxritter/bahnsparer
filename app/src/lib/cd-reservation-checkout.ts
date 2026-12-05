import {
	createAutomatedSellerBookingLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import type {
	ReservationBooking, ReservationRequest,
} from './reservation-providers.js'
import type { SellerQuoteRequest } from './seller-quotes.js'
import { sellerExplicitInstant } from './seller-request.js'

export const CD_RESERVATION_CHECKOUT_ID = 'cd-reservation'
const CD_ORIGIN = 'https://www.cd.cz'
const CD_ENTRY_URL = `${CD_ORIGIN}/en/spojeni-a-jizdenka/`
const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_ENTRIES = 8
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SAFE_NAME = /^[^<>\u0000-\u001f]{1,160}$/
const SUPPORTED_CATEGORIES = new Set(['ICE', 'IC', 'EC', 'RJ'])

export interface CdReservationCheckoutHandoff {
	originId: string
	destinationId: string
	originName: string
	destinationName: string
	isoDay: string
	departure: string
	arrival: string
	departureDate: string
	arrivalDate: string
	departureTime: string
	arrivalTime: string
	trainCategory: string
	trainNumber: string
	expectedPriceCzk: number
}

export interface CdReservationCheckoutStore {
	put (handoff: CdReservationCheckoutHandoff): string | null
	take (token: string): CdReservationCheckoutHandoff | null
	discard (token: string): void
}

export interface CdReservationCheckoutStoreOptions {
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	ttlMs?: number
	maxEntries?: number
}

export interface CdReservationBookingContext {
	request: ReservationRequest
	expectedPriceCzk: number
}

export type CdReservationBookingResolver = (
	context: CdReservationBookingContext,
) => Promise<ReservationBooking | null>

interface StoredHandoff {
	expiresAt: number
	handoff: CdReservationCheckoutHandoff
}

const localParts = (iso: string): { date: string, time: string } | null => {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso)
	if (!match || !sellerExplicitInstant(iso)) return null
	return { date: `${Number(match[3])}.${Number(match[2])}.${match[1]}`, time: `${match[4]}:${match[5]}` }
}

const normalizedTrain = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '')

const checkoutHandoff = (
	request: ReservationRequest,
	expectedPriceCzk: number,
): CdReservationCheckoutHandoff | null => {
	const train = request.train
	const departure = localParts(train.departure)
	const arrival = localParts(train.arrival)
	const explicitDeparture = sellerExplicitInstant(train.departure)
	const explicitArrival = sellerExplicitInstant(train.arrival)
	if (request.firstClass || request.seats !== 1 || !train.category || !train.number ||
		!SUPPORTED_CATEGORIES.has(train.category) || !departure || !arrival ||
		!explicitDeparture || !explicitArrival ||
		!train.fromExtId || !/^80\d{5}$/.test(train.fromExtId) ||
		!train.toExtId || !/^80\d{5}$/.test(train.toExtId) ||
		!SAFE_NAME.test(train.from) || !SAFE_NAME.test(train.to) ||
		!Number.isFinite(expectedPriceCzk) || expectedPriceCzk <= 0 ||
		Math.round(expectedPriceCzk * 100) !== expectedPriceCzk * 100) return null
	return {
		originId: train.fromExtId,
		destinationId: train.toExtId,
		originName: train.from,
		destinationName: train.to,
		isoDay: train.departure.slice(0, 10),
		departure: explicitDeparture,
		arrival: explicitArrival,
		departureDate: departure.date,
		arrivalDate: arrival.date,
		departureTime: departure.time,
		arrivalTime: arrival.time,
		trainCategory: train.category,
		trainNumber: train.number,
		expectedPriceCzk,
	}
}

const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

const hexToken = (bytes: Uint8Array): string =>
	Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

/** Bounded, one-use state for an exact reservation; no CSRF token or cookie is retained. */
export const createCdReservationCheckoutStore = ({
	now = Date.now,
	randomBytes = defaultRandomBytes,
	ttlMs = DEFAULT_TTL_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
}: CdReservationCheckoutStoreOptions = {}): CdReservationCheckoutStore => {
	if (!Number.isFinite(ttlMs) || ttlMs < 1_000 || ttlMs > 15 * 60_000 ||
		!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 32) {
		throw new Error('Invalid CD reservation checkout store bounds')
	}
	const entries = new Map<string, StoredHandoff>()
	const purge = (): void => {
		const current = now()
		for (const [token, value] of entries) {
			if (value.expiresAt <= current) entries.delete(token)
		}
	}
	return {
		put (handoff) {
			purge()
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
				if (!/^[a-f0-9]{64}$/.test(token) || entries.has(token)) continue
				entries.set(token, { handoff, expiresAt: now() + ttlMs })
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
		discard (token) {
			entries.delete(token)
		},
	}
}

const linkRequest = (handoff: CdReservationCheckoutHandoff): SellerQuoteRequest => {
	const origin = { identifiers: [`${CD_RESERVATION_CHECKOUT_ID}:${handoff.originId}`] }
	const destination = { identifiers: [`${CD_RESERVATION_CHECKOUT_ID}:${handoff.destinationId}`] }
	return {
		origin,
		destination,
		isoDay: handoff.isoDay,
		travelClass: 'second',
		travellers: [{ type: 'ERWACHSENER', bahncard: null }],
		bikeCarriage: false,
		itinerary: { legs: [{
			mode: 'rail', origin, destination,
			departure: handoff.departure, arrival: handoff.arrival,
			trainCategory: handoff.trainCategory, trainNumber: handoff.trainNumber,
		}] },
	}
}

/** Turn a proven live price into an opaque automatic same-origin checkout. */
export const createCdReservationBookingResolver = (
	store: CdReservationCheckoutStore,
): CdReservationBookingResolver => async ({ request, expectedPriceCzk }) => {
	const handoff = checkoutHandoff(request, expectedPriceCzk)
	if (!handoff) return null
	const token = store.put(handoff)
	if (!token) return null
	const link = createAutomatedSellerBookingLink(
		CD_RESERVATION_CHECKOUT_ID,
		linkRequest(handoff),
		'seat-reservation',
		'Seat reservation',
		token,
	)
	if (!link) {
		store.discard(token)
		return null
	}
	return { url: link.href, precision: 'fare', automation: 'same-origin-webview' }
}

const scriptJson = (value: unknown): string => JSON.stringify(value)
	.replace(/</g, '\\u003c')
	.replace(/>/g, '\\u003e')
	.replace(/&/g, '\\u0026')
	.replace(/\u2028/g, '\\u2028')
	.replace(/\u2029/g, '\\u2029')

const pageScript = (handoff: CdReservationCheckoutHandoff, body: string): string => `void (async () => {
	const expected=${scriptJson(handoff)};
	const fail=message=>window.mobileApp.postMessage({detail:{
		kind:'bahnsparer-seller-error',providerId:'${CD_RESERVATION_CHECKOUT_ID}',message
	}});
	try { ${body} } catch (_) { fail('CD konnte die exakte Reservierung nicht vorbereiten'); }
})();`

const bootstrapBody = `
	if(window.__bahnsparerCdReservation)return;
	window.__bahnsparerCdReservation='searching';
	const token=document.querySelector('input[name="__RequestVerificationToken"]')?.value;
	if(!token)throw new Error('token');
	const request={
		ttCombination:25,formType:1,isReturnOnly:false,isLoggedUser:false,
		stations:{
			from:{listID:100003,name:expected.originName+'; Germany',errorName:'From'},
			to:{listID:100003,name:expected.destinationName+'; Germany',errorName:'To'},vias:[]
		},
		services:{bike:false,children:false,wheelChair:false,refreshment:false,carTrain:false,
			silentComp:false,ladiesComp:false,powerSupply:false,wiFi:false,beds:false,serviceClass:'Class2'},
		dateTime:{isReturn:false,date:expected.departureDate,time:expected.departureTime,isDeparture:true},
		params:{onlyDirectConnections:true,onlyConnWithoutRes:false,useBed:'NoLimit',deltaPMax:'-1',
			maxChanges:'0',minChangeTime:'-1',maxChangeTime:'240',onlyCD:false,onlyCDPartners:false,
			cdNonCom:true,trainTypes:[],historyTrain:true,addServiceReservation:false,addServiceDog:false,
			addServiceBike:false,addServiceSMS:false,showParams:false},
		passengers:{passengers:[{id:1,typeID:5,count:1,age:-1,ageState:0,cardIDs:null,isFavourite:false,
			isPredefined:true,isSelected:true,nickname:'',phone:null,cardTypeID:0,fullname:null,cardNumber:null,
			birthdate:null,avatar:null,image:null,companyName:null,order:1,isDefault:false}]},
		corporateEdit:{visible:false,discount:-1,ic:'',sap:0,company:'',sideBuy:null,specialTrains:null,
			paymentInternal:false,internalPaymentData:null},
		motoEdit:{visible:false,selectedType:0,czsOnly:false}
	};
	const response=await fetch('${CD_ENTRY_URL}',{method:'POST',credentials:'include',headers:{
		Accept:'application/json, text/javascript, */*; q=0.01','Content-Type':'application/json; charset=UTF-8',
		'X-Requested-With':'XMLHttpRequest','X-RequestToken-CD':token},body:JSON.stringify(request)});
	if(!response.ok)throw new Error('search');
	const search=await response.json();
	if(!/^[0-9a-f-]{36}$/i.test(search.guid||''))throw new Error('guid');
	const guid=search.guid;
	const listResponse=await fetch('${CD_ENTRY_URL}spojeni-tam/'+guid,{credentials:'include'});
	if(!listResponse.ok)throw new Error('list');
	const html=await listResponse.text();
	const page=new DOMParser().parseFromString(html,'text/html');
	const listToken=page.querySelector('input[name="__RequestVerificationToken"]')?.value;
	const end=html.search(/var\\s+isBackNavigation\\b/);
	const start=html.lastIndexOf('var model = ',end);
	const tail=html.slice(start+12,end);
	const stop=tail.lastIndexOf(';');
	if(!listToken||end<0||start<0||stop<0)throw new Error('model');
	const model=JSON.parse(tail.slice(0,stop));
	const normalized=value=>String(value||'').replace(/[^a-z0-9]/gi,'').toLowerCase();
	const aliases=expected.trainCategory==='RJ'?['rj','railjet']:[expected.trainCategory];
	const matches=(model.list||[]).filter(connection=>{
		const trains=connection.trains||[];
		const train=trains[0]||{};
		return trains.length===1&&String(train.trainNum)===expected.trainNumber&&
			aliases.some(alias=>normalized(train.trainTypeAndNum)===normalized(alias+expected.trainNumber))&&
			String(train.fromSR70)===expected.originId&&String(train.toSr70)===expected.destinationId&&
			train.depDate===expected.departureDate&&train.depTime===expected.departureTime&&
			train.arrDate===expected.arrivalDate&&train.arrTime===expected.arrivalTime;
	});
	if(matches.length!==1||!Number.isInteger(matches[0].id))throw new Error('match');
	const train=matches[0].trains[0];
	const form=new URLSearchParams([
		['__RequestVerificationToken',listToken],['model[guid]',guid],['model[pageType]',String(model.pageType||0)],
		['model[connID]',String(matches[0].id)],['model[there]','true'],['model[priceSelect]','false'],
		['model[isBuyOnlyReservation]','true'],['model[groupOrder]','false'],
		['model[trainsLogos][0][trainNum]',String(train.trainNum)],
		['model[trainsLogos][0][logos]',String(train.logos||0)]
	]);
	const selected=await fetch('${CD_ENTRY_URL}selectconnection/',{method:'POST',credentials:'include',headers:{
		Accept:'*/*','Content-Type':'application/x-www-form-urlencoded; charset=UTF-8',
		'X-Requested-With':'XMLHttpRequest'},body:form.toString()});
	if(!selected.ok)throw new Error('select');
	window.__bahnsparerCdReservation='selected';
	location.assign('${CD_ENTRY_URL}cesta/'+guid);
`

const readyBody = `
	if(window.__bahnsparerCdReservationReady)return;
	window.__bahnsparerCdReservationReady=true;
	const normalized=value=>String(value||'').replace(/\\s+/g,' ').trim().toLowerCase();
	const expectedPrice='procure for '+expected.expectedPriceCzk+' czk';
	const aliases=expected.trainCategory==='RJ'?['rj '+expected.trainNumber,'railjet '+expected.trainNumber]:
		[expected.trainCategory+' '+expected.trainNumber];
	const started=Date.now();
	const wait=setInterval(()=>{
		const body=normalized(document.body&&document.body.innerText);
		const priceActions=Array.from(document.querySelectorAll('button,a,[role="button"],input[type="submit"]'))
			.filter(action=>normalized(action.matches('input')?action.value:action.innerText||action.textContent)===expectedPrice);
		const cartButtons=Array.from(document.querySelectorAll('button')).map(button=>
			normalized(button.innerText||button.textContent)).filter(label=>label.startsWith('shopping cart'));
		const cartSafe=cartButtons.every(label=>/^shopping cart for 0(?:[.,]0+)? czk$/.test(label));
		const trainMatches=aliases.some(label=>body.includes(normalized(label)));
		if(body.includes('reservation')&&trainMatches&&
			body.includes(normalized(expected.originName))&&body.includes(normalized(expected.destinationName))&&
			body.includes(expected.departureTime)&&body.includes(expected.arrivalTime)&&
			priceActions.length>0&&cartSafe){
			clearInterval(wait);
			window.mobileApp.postMessage({detail:{kind:'bahnsparer-seller-ready',
				providerId:'${CD_RESERVATION_CHECKOUT_ID}'}});
		}else if(Date.now()-started>20000){
			clearInterval(wait);fail('CD konnte den bestaetigten Reservierungspreis nicht anzeigen');
		}
	},100);
`

const exactPage = (rawUrl: string): 'entry' | 'internal' | 'ready' | null => {
	let url: URL
	try {
		url = new URL(rawUrl)
	} catch {
		return null
	}
	if (url.origin !== CD_ORIGIN || url.protocol !== 'https:' || url.username || url.password ||
		url.port || url.search || url.hash) return null
	if (url.pathname === '/en/spojeni-a-jizdenka/') return 'entry'
	if (url.pathname === '/en/spojeni-a-jizdenka/selectconnection/') return 'internal'
	const listPrefix = '/en/spojeni-a-jizdenka/spojeni-tam/'
	if (url.pathname.startsWith(listPrefix) && GUID.test(url.pathname.slice(listPrefix.length))) {
		return 'internal'
	}
	const prefix = '/en/spojeni-a-jizdenka/cesta/'
	return url.pathname.startsWith(prefix) && GUID.test(url.pathname.slice(prefix.length)) ? 'ready' : null
}

const handoffMatchesState = (
	handoff: CdReservationCheckoutHandoff,
	state: AutomatedSellerCheckoutState,
): boolean => state.providerId === CD_RESERVATION_CHECKOUT_ID && Boolean(state.handoffToken) &&
	state.originId === handoff.originId && state.destinationId === handoff.destinationId &&
	state.isoDay === handoff.isoDay && state.travelClass === 'second' &&
	state.fareId === 'seat-reservation' && state.fareName === 'Seat reservation' &&
	state.legs.length === 1 && state.legs[0]?.originId === handoff.originId &&
	state.legs[0]?.destinationId === handoff.destinationId &&
	state.legs[0]?.departure === handoff.departure && state.legs[0]?.arrival === handoff.arrival &&
	normalizedTrain(state.legs[0]?.trainCategory ?? '') === normalizedTrain(handoff.trainCategory) &&
	state.legs[0]?.trainNumber === handoff.trainNumber

/** Trusted local flow that reveals CD only at the exact priced reservation dialog. */
export const createCdReservationCheckoutFlow = (
	store: CdReservationCheckoutStore,
): SellerCheckoutFlow => {
	const claimed = new Map<string, CdReservationCheckoutHandoff>()
	const claim = (state: AutomatedSellerCheckoutState): CdReservationCheckoutHandoff | null => {
		const token = state.handoffToken
		if (!token) return null
		const existing = claimed.get(token)
		if (existing) return handoffMatchesState(existing, state) ? existing : null
		const handoff = store.take(token)
		if (!handoff || !handoffMatchesState(handoff, state)) return null
		claimed.set(token, handoff)
		return handoff
	}
	return {
		providerId: CD_RESERVATION_CHECKOUT_ID,
		title: '\u010cD',
		// The CD page reads localStorage during bootstrap. Capgo disables DOM
		// storage on Android when this is false, which crashes the official page
		// before the hidden exact-reservation flow can settle reliably.
		persistWebViewData: true,
		entryUrl: () => CD_ENTRY_URL,
		allowsUrl: url => exactPage(url) !== null,
		scriptFor: (url, state) => {
			const page = exactPage(url)
			// WKWebView reports the two same-origin requests made by our own trusted
			// preparation script as URL changes. They remain hidden and never receive
			// injected code; only the final checked journey page can become visible.
			if (page === 'internal') return null
			const handoff = claim(state)
			if (!page || !handoff) {
				return sellerCheckoutErrorScript(
					CD_RESERVATION_CHECKOUT_ID, 'CD-Reservierungsdaten sind abgelaufen',
				)
			}
			return pageScript(handoff, page === 'entry' ? bootstrapBody : readyBody)
		},
		isReadyUrl: url => exactPage(url) === 'ready',
		finish: state => {
			if (!state.handoffToken) return
			claimed.delete(state.handoffToken)
			store.discard(state.handoffToken)
		},
	}
}
