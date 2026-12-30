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
import { createHandoffClaims } from './cd-reservation-checkout-claims.js'
import { CD_ORIGIN, exactPage } from './cd-reservation-checkout-page.js'
import { cdStationSpec, supportedCdStationPair } from './cd-reservation-provider-parse.js'
import type {
	CdReservationCheckoutHandoff, CdReservationCheckoutStore,
} from './cd-reservation-checkout-store.js'

export {
	createCdReservationCheckoutStore,
	type CdReservationCheckoutHandoff, type CdReservationCheckoutStore, type CdReservationCheckoutStoreOptions,
} from './cd-reservation-checkout-store.js'

export const CD_RESERVATION_CHECKOUT_ID = 'cd-reservation'
const CD_ENTRY_URL = `${CD_ORIGIN}/en/spojeni-a-jizdenka/`
const SAFE_NAME = /^[^<>\u0000-\u001f]{1,160}$/
const SUPPORTED_CATEGORIES = new Set(['ICE', 'IC', 'EC', 'RJ', 'RJX'])

export interface CdReservationBookingContext {
	request: ReservationRequest
	expectedPriceCzk: number
}

export type CdReservationBookingResolver = (
	context: CdReservationBookingContext,
) => Promise<ReservationBooking | null>

const localParts = (iso: string): { date: string, time: string } | null => {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso)
	if (!match || !sellerExplicitInstant(iso)) {
		return null
	}
	return { date: `${Number(match[3])}.${Number(match[2])}.${match[1]}`, time: `${match[4]}:${match[5]}` }
}

const normalizedTrain = (value: string): string => value.toLowerCase().replaceAll(/[^a-z0-9]/g, '')

const isSingleSeat = (request: ReservationRequest): boolean => request.seats === 1

const hasSafeStationNames = (train: ReservationRequest['train']): boolean =>
	SAFE_NAME.test(train.from) && SAFE_NAME.test(train.to)

const isCentPrice = (price: number): boolean =>
	Number.isFinite(price) && price > 0 && Math.round(price * 100) === price * 100

type CheckoutTrain = Pick<CdReservationCheckoutHandoff,
	| 'originId' | 'destinationId' | 'originName' | 'destinationName'
	| 'originSearchName' | 'destinationSearchName' | 'originReadyName' | 'destinationReadyName'
	| 'originSr70Ids' | 'destinationSr70Ids' | 'trainCategory' | 'trainNumber'>

type CheckoutSchedule = Pick<CdReservationCheckoutHandoff,
	'departure' | 'arrival' | 'departureDate' | 'arrivalDate' | 'departureTime' | 'arrivalTime'>

const supportedTrain = (train: ReservationRequest['train']): CheckoutTrain | null => {
	const { category, number, fromExtId, toExtId } = train
	if (!category || !number || !SUPPORTED_CATEGORIES.has(category)) {
		return null
	}
	if (!fromExtId || !toExtId || !supportedCdStationPair(fromExtId, toExtId)) {
		return null
	}
	if (!hasSafeStationNames(train)) {
		return null
	}
	const fromSpec = cdStationSpec(fromExtId, train.from)
	const toSpec = cdStationSpec(toExtId, train.to)
	if (!fromSpec || !toSpec) {
		return null
	}
	return {
		originId: fromExtId,
		destinationId: toExtId,
		originName: train.from,
		destinationName: train.to,
		originSearchName: fromSpec.searchName,
		destinationSearchName: toSpec.searchName,
		originReadyName: fromSpec.readyName,
		destinationReadyName: toSpec.readyName,
		originSr70Ids: fromSpec.sr70Ids,
		destinationSr70Ids: toSpec.sr70Ids,
		trainCategory: category,
		trainNumber: number,
	}
}

const exactSchedule = (train: ReservationRequest['train']): CheckoutSchedule | null => {
	const departure = localParts(train.departure)
	const arrival = localParts(train.arrival)
	const explicitDeparture = sellerExplicitInstant(train.departure)
	const explicitArrival = sellerExplicitInstant(train.arrival)
	if (!departure || !arrival || !explicitDeparture || !explicitArrival) {
		return null
	}
	return {
		departure: explicitDeparture,
		arrival: explicitArrival,
		departureDate: departure.date,
		arrivalDate: arrival.date,
		departureTime: departure.time,
		arrivalTime: arrival.time,
	}
}

const checkoutHandoff = (
	request: ReservationRequest,
	expectedPriceCzk: number,
): CdReservationCheckoutHandoff | null => {
	if (!isSingleSeat(request) || !isCentPrice(expectedPriceCzk)) {
		return null
	}
	const train = supportedTrain(request.train)
	const schedule = exactSchedule(request.train)
	if (!train || !schedule) {
		return null
	}
	return {
		...train,
		firstClass: request.firstClass,
		isoDay: request.train.departure.slice(0, 10),
		...schedule,
		expectedPriceCzk,
	}
}

const linkRequest = (handoff: CdReservationCheckoutHandoff): SellerQuoteRequest => {
	const origin = { identifiers: [`${CD_RESERVATION_CHECKOUT_ID}:${handoff.originId}`] }
	const destination = { identifiers: [`${CD_RESERVATION_CHECKOUT_ID}:${handoff.destinationId}`] }
	return {
		origin,
		destination,
		isoDay: handoff.isoDay,
		travelClass: handoff.firstClass ? 'first' : 'second',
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
	if (!handoff) {
		return null
	}
	const token = store.put(handoff)
	if (!token) {
		return null
	}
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
	.replaceAll('<', String.raw`\u003c`)
	.replaceAll('>', String.raw`\u003e`)
	.replaceAll('&', String.raw`\u0026`)
	.replaceAll('\u2028', String.raw`\u2028`)
	.replaceAll('\u2029', String.raw`\u2029`)

const pageScript = (handoff: CdReservationCheckoutHandoff, body: string): string => `void (async () => {
	const expected=${scriptJson(handoff)};
	const fail=message=>window.mobileApp.postMessage({detail:{
		kind:'bahnsparer-seller-error',providerId:'${CD_RESERVATION_CHECKOUT_ID}',message
	}});
	try { ${body} } catch (_) { fail('CD konnte die exakte Reservierung nicht vorbereiten'); }
})();`

const bootstrapBody = String.raw`
	if(window.__bahnsparerCdReservation)return;
	window.__bahnsparerCdReservation='searching';
	const token=document.querySelector('input[name="__RequestVerificationToken"]')?.value;
	if(!token)throw new Error('token');
	const request={
		ttCombination:25,formType:1,isReturnOnly:false,isLoggedUser:false,
		stations:{
			from:{listID:100003,name:expected.originSearchName||(expected.originName+'; Germany'),errorName:'From'},
			to:{listID:100003,name:expected.destinationSearchName||(expected.destinationName+'; Germany'),errorName:'To'},vias:[]
		},
		services:{bike:false,children:false,wheelChair:false,refreshment:false,carTrain:false,
			silentComp:false,ladiesComp:false,powerSupply:false,wiFi:false,beds:false,
			serviceClass:expected.firstClass?'Class1':'Class2'},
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
	const end=html.search(/var\s+isBackNavigation\b/);
	const start=html.lastIndexOf('var model = ',end);
	const tail=html.slice(start+12,end);
	const stop=tail.lastIndexOf(';');
	if(!listToken||end<0||start<0||stop<0)throw new Error('model');
	const model=JSON.parse(tail.slice(0,stop));
	const spaced=value=>String(value||'').trim().replace(/\s+/g,' ').toLowerCase();
	const cat=String(expected.trainCategory||'').toLowerCase();
	const aliases=cat==='rj'?['rj','railjet']:cat==='rjx'?['rjx','railjet xpress','railjetxpress']:[cat];
	const fromIds=Array.isArray(expected.originSr70Ids)&&expected.originSr70Ids.length>0?expected.originSr70Ids:[expected.originId];
	const toIds=Array.isArray(expected.destinationSr70Ids)&&expected.destinationSr70Ids.length>0?expected.destinationSr70Ids:[expected.destinationId];
	const matches=(model.list||[]).filter(connection=>{
		const trains=connection.trains||[];
		const train=trains[0]||{};
		const label=spaced(train.trainTypeAndNum);
		return trains.length===1&&String(train.trainNum)===expected.trainNumber&&
			aliases.some(alias=>{const prefix=spaced(alias+' '+expected.trainNumber);return label===prefix||label.startsWith(prefix+' ');})&&
			fromIds.includes(String(train.fromSR70))&&toIds.includes(String(train.toSr70))&&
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

const readyBody = String.raw`
	if(window.__bahnsparerCdReservationReady)return;
	window.__bahnsparerCdReservationReady=true;
	const normalized=value=>String(value||'').replace(/\s+/g,' ').trim().toLowerCase();
	const expectedPrice='procure for '+expected.expectedPriceCzk+' czk';
	const cat=String(expected.trainCategory||'').toLowerCase();
	const aliases=cat==='rj'?['rj '+expected.trainNumber,'railjet '+expected.trainNumber]:
		cat==='rjx'?['rjx '+expected.trainNumber,'railjet xpress '+expected.trainNumber]:
		[expected.trainCategory+' '+expected.trainNumber];
	const readyOrigin=normalized(expected.originReadyName||expected.originName);
	const readyDestination=normalized(expected.destinationReadyName||expected.destinationName);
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
			body.includes(readyOrigin)&&body.includes(readyDestination)&&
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

type CheckoutLeg = AutomatedSellerCheckoutState['legs'][number]

const isTokenedCdState = (state: AutomatedSellerCheckoutState): boolean =>
	state.providerId === CD_RESERVATION_CHECKOUT_ID && Boolean(state.handoffToken)

const isMatchingClassSeatFare = (
	handoff: CdReservationCheckoutHandoff,
	state: AutomatedSellerCheckoutState,
): boolean => state.travelClass === (handoff.firstClass ? 'first' : 'second') &&
	state.fareId === 'seat-reservation' && state.fareName === 'Seat reservation'

const stateMatchesFare = (
	handoff: CdReservationCheckoutHandoff,
	state: AutomatedSellerCheckoutState,
): boolean => isTokenedCdState(state) && isMatchingClassSeatFare(handoff, state)

const stateMatchesRoute = (handoff: CdReservationCheckoutHandoff, state: AutomatedSellerCheckoutState): boolean =>
	state.originId === handoff.originId && state.destinationId === handoff.destinationId &&
	state.isoDay === handoff.isoDay

const legMatchesStations = (handoff: CdReservationCheckoutHandoff, leg: CheckoutLeg): boolean =>
	leg.originId === handoff.originId && leg.destinationId === handoff.destinationId

const legMatchesTimes = (handoff: CdReservationCheckoutHandoff, leg: CheckoutLeg): boolean =>
	leg.departure === handoff.departure && leg.arrival === handoff.arrival

const legMatchesTrain = (handoff: CdReservationCheckoutHandoff, leg: CheckoutLeg): boolean =>
	normalizedTrain(leg.trainCategory ?? '') === normalizedTrain(handoff.trainCategory) &&
	leg.trainNumber === handoff.trainNumber

const onlyLegMatches = (handoff: CdReservationCheckoutHandoff, legs: CheckoutLeg[]): boolean => {
	const [leg] = legs
	if (legs.length !== 1 || !leg) {
		return false
	}
	return legMatchesStations(handoff, leg) && legMatchesTimes(handoff, leg) && legMatchesTrain(handoff, leg)
}

const handoffMatchesState = (
	handoff: CdReservationCheckoutHandoff,
	state: AutomatedSellerCheckoutState,
): boolean => stateMatchesFare(handoff, state) && stateMatchesRoute(handoff, state) && onlyLegMatches(handoff, state.legs)

/** Trusted local flow that reveals CD only at the exact priced reservation dialog. */
export const createCdReservationCheckoutFlow = (
	store: CdReservationCheckoutStore,
): SellerCheckoutFlow => {
	const claims = createHandoffClaims<AutomatedSellerCheckoutState, CdReservationCheckoutHandoff>(
		token => store.take(token),
		handoffMatchesState,
	)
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
			if (page === 'internal') {
				return null
			}
			const handoff = claims.claim(state.handoffToken, state)
			if (!page || !handoff) {
				return sellerCheckoutErrorScript(
					CD_RESERVATION_CHECKOUT_ID, 'CD-Reservierungsdaten sind abgelaufen',
				)
			}
			return pageScript(handoff, page === 'entry' ? bootstrapBody : readyBody)
		},
		isReadyUrl: url => exactPage(url) === 'ready',
		finish: state => {
			if (!state.handoffToken) {
				return
			}
			claims.release(state.handoffToken)
			store.discard(state.handoffToken)
		},
	}
}
