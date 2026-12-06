import {
	createAutomatedSellerBookingLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import {
	MAV_RESERVATION_HANDOFF_FARE_NAME, MAV_RESERVATION_PROVIDER_ID,
	type MavReservationBookingContext, type MavReservationBookingResolver,
} from './mav-reservation-provider.js'
import { allEqual, offsetMinutes } from './mav-reservation-provider-values.js'
import type { SellerQuoteRequest } from './seller-quotes.js'
import {
	createExpiringHandoffStore, createHandoffClaims, defaultRandomBytes,
	type ExpiringHandoffStore, type ExpiringHandoffStoreOptions,
} from './mav-reservation-checkout-store.js'

const MAV_ORIGIN = 'https://jegy.mav.hu'
const MAV_ENTRY = `${MAV_ORIGIN}/`
const MAV_OFFERS = `${MAV_ORIGIN}/jegy/ajanlatok?step=5`
const MAV_LOGIN = `${MAV_ORIGIN}/bejelentkezes?ticketPurchaseInProgress=true&redirect=` +
	encodeURIComponent('/jegy/ajanlatok?step=5')
const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_ENTRIES = 8
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const STATION = /^\d{9}$/

export interface MavReservationCheckoutHandoff {
	sessionId: string
	originId: string
	destinationId: string
	isoDay: string
	departure: string
	arrival: string
	returnDate: string
	trainId: string
	trainCategory: string
	trainNumber: string
	fareId: string
	apiFareName: string
	checkoutHuf: number
	nativeEur: number
}

export type MavReservationCheckoutStore = ExpiringHandoffStore<MavReservationCheckoutHandoff>

export type MavReservationCheckoutStoreOptions = Partial<ExpiringHandoffStoreOptions>

export const createMavReservationCheckoutStore = ({
	now = Date.now,
	randomBytes = defaultRandomBytes,
	ttlMs = DEFAULT_TTL_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
}: MavReservationCheckoutStoreOptions = {}): MavReservationCheckoutStore =>
	createExpiringHandoffStore<MavReservationCheckoutHandoff>({ now, randomBytes, ttlMs, maxEntries })

const normalizedTrain = (value: string): string =>
	value.toLowerCase().replaceAll(/[^a-z0-9]/g, '')

const shiftedWallInstant = (value: string, minutes: number): string | null => {
	const suffix = /(?:Z|[+-]\d{2}:\d{2})$/.exec(value)?.[0]
	const parsed = Date.parse(value)
	if (!suffix || !Number.isFinite(parsed)) {
		return null
	}
	const shifted = new Date(parsed + (offsetMinutes(suffix) + minutes) * 60_000)
	return Number.isFinite(shifted.getTime()) ? `${shifted.toISOString().slice(0, 19)}${suffix}` : null
}

const MAX_TEXT_LENGTH = 180

const boundedText = (value: string): boolean =>
	value.trim().length > 0 && value.length <= MAX_TEXT_LENGTH

const identifiersFit = (context: MavReservationBookingContext): boolean =>
	UUID.test(context.sessionId) && STATION.test(context.origin.code) && STATION.test(context.destination.code)

/** Only one second-class seat on a train that still runs can be handed off. */
const requestFits = ({ request }: MavReservationBookingContext): boolean =>
	!request.firstClass && request.seats === 1 && !request.train.cancelled

const scheduleFits = (context: MavReservationBookingContext): boolean =>
	context.bookingFareName === MAV_RESERVATION_HANDOFF_FARE_NAME &&
	context.departure === context.request.train.departure &&
	context.arrival === context.request.train.arrival

const priceFits = ({ checkoutHuf, nativeEur }: MavReservationBookingContext): boolean =>
	checkoutHuf > 0 && Number.isSafeInteger(checkoutHuf) && Number.isFinite(nativeEur) && nativeEur > 0

const textsFit = (context: MavReservationBookingContext): boolean =>
	[context.fareId, context.fareName, context.trainId].every(boundedText)

const CONTEXT_CHECKS = [identifiersFit, requestFits, scheduleFits, priceFits, textsFit]

const handoffFrom = (context: MavReservationBookingContext): MavReservationCheckoutHandoff | null => {
	const category = context.request.train.category?.trim()
	const number = context.request.train.number?.trim()
	const returnDate = shiftedWallInstant(context.departure, 30)
	if (!category || !number || !returnDate || !CONTEXT_CHECKS.every(check => check(context))) {
		return null
	}
	return {
		sessionId: context.sessionId,
		originId: context.origin.code,
		destinationId: context.destination.code,
		isoDay: context.departure.slice(0, 10),
		departure: context.departure,
		arrival: context.arrival,
		returnDate,
		trainId: context.trainId,
		trainCategory: category,
		trainNumber: number,
		fareId: context.fareId.trim(),
		apiFareName: context.fareName.trim(),
		checkoutHuf: context.checkoutHuf,
		nativeEur: Number(context.nativeEur.toFixed(2)),
	}
}

const quoteRequest = (handoff: MavReservationCheckoutHandoff): SellerQuoteRequest => ({
	origin: { identifiers: [`${MAV_RESERVATION_PROVIDER_ID}:${handoff.originId}`] },
	destination: { identifiers: [`${MAV_RESERVATION_PROVIDER_ID}:${handoff.destinationId}`] },
	isoDay: handoff.isoDay,
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', age: 30, bahncard: null }],
	bikeCarriage: false,
	itinerary: { legs: [{
		mode: 'rail',
		origin: { identifiers: [`${MAV_RESERVATION_PROVIDER_ID}:${handoff.originId}`] },
		destination: { identifiers: [`${MAV_RESERVATION_PROVIDER_ID}:${handoff.destinationId}`] },
		departure: handoff.departure,
		arrival: handoff.arrival,
		trainCategory: handoff.trainCategory,
		trainNumber: handoff.trainNumber,
	}] },
})

/** Bind a fresh M\u00c1V quote to one expiring automatic reservation handoff. */
export const createMavReservationBookingResolver = (
	store: MavReservationCheckoutStore,
): MavReservationBookingResolver => async context => {
	const handoff = handoffFrom(context)
	if (!handoff) {
		return null
	}
	const token = store.put(handoff)
	if (!token) {
		return null
	}
	const link = createAutomatedSellerBookingLink(
		MAV_RESERVATION_PROVIDER_ID,
		quoteRequest(handoff),
		handoff.fareId,
		MAV_RESERVATION_HANDOFF_FARE_NAME,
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

const pageScript = (handoff: MavReservationCheckoutHandoff, token: string, body: string): string =>
	`void (async()=>{const expected=${scriptJson({ ...handoff, token })};` +
	`const fail=message=>window.mobileApp.postMessage({detail:{kind:'bahnsparer-seller-error',` +
	`providerId:'mav-reservation',message}});try{${body}}catch(_){` +
	`fail('MAV konnte die exakte Sitzplatzreservierung nicht vorbereiten');}})();`

const ENTRY_BODY = `
	if(window.__bahnsparerMavReservationStage==='entry')return;
	window.__bahnsparerMavReservationStage='entry';
	sessionStorage.removeItem('currentItem');sessionStorage.removeItem('bahnsparerMavReservation');
	const api='https://jegy-a.mav.hu/IK_API_PROD/api/OfferRequestApi/';
	const post=async(path,value)=>{const response=await fetch(api+path,{method:'POST',credentials:'omit',headers:{
		Accept:'application/json, text/plain, */*','Content-Type':'application/json; charset=utf-8',
		Language:'en',UserSessionId:JSON.stringify(expected.sessionId)},body:JSON.stringify(value)});
		if(!response.ok)throw new Error('request');return response.json();};
	const request={offerkind:'4',startStationCode:expected.originId,innerStationsCodes:[],
		endStationCode:expected.destinationId,modalities:[100],passangers:[{passengerCount:1,
		passengerId:0,customerTypeKey:'44',customerDiscountsKeys:[]}],isOneWayTicket:true,
		isTravelEndTime:false,isSupplementaryTicketsOnly:true,hasHungaryPass:false,
		travelStartDate:expected.departure,travelReturnDate:expected.returnDate,
		selectedServices:[62],selectedSearchServices:['IK_CSAK_FELARAK','ATSZALLAS_NELKUL'],
		eszkozSzamok:[],isOfDetailedSearch:false,isFromTimeTable:false};
	const [stationData,customerData,serviceData,offerData]=await Promise.all([
		post('GetStationList',{}),post('GetCustomersAndDiscounts',{offerKind:'InternationalTicket'}),
		post('GetServicesAndSearchServices',{offerKind:'InternationalTicket'}),post('GetOfferRequest',request)]);
	const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
	const text=value=>typeof value==='string'?value.trim():'';
	const number=value=>typeof value==='number'&&Number.isFinite(value)?value:null;
	const train=value=>text(value).toLowerCase().replace(/[^a-z0-9]/g,'');
	const money=value=>object(value)&&number(value.amountInDefaultCurrency)===expected.checkoutHuf&&
		Math.abs(number(value.amount)-expected.nativeEur)<=0.005;
	const routes=Array.isArray(offerData.route)?offerData.route:[];
	const exact=routes.filter(route=>{if(!object(route)||route.orderDisabled!==false||route.pricingFailed!==false||
		text(route.departure&&route.departure.time)!==expected.departure||
		text(route.arrival&&route.arrival.time)!==expected.arrival||!object(route.details)||
		!Array.isArray(route.details.routes)||!Array.isArray(route.details.tickets))return false;
		const rail=route.details.routes.filter(part=>object(part)&&object(part.trainDetails)&&
			object(part.trainDetails.trainKind)&&text(part.trainDetails.trainId));
		if(rail.length!==1)return false;const details=rail[0].trainDetails;
		if(text(rail[0].startStation&&rail[0].startStation.code)!==expected.originId||
			text(rail[0].destionationStation&&rail[0].destionationStation.code)!==expected.destinationId||
			text(rail[0].departure&&rail[0].departure.time)!==expected.departure||
			text(rail[0].arrival&&rail[0].arrival.time)!==expected.arrival||
			train(details.trainKind&&details.trainKind.sortName)!==train(expected.trainCategory)||
			text(details.trainNumber)!==expected.trainNumber||text(details.trainId)!==expected.trainId)return false;
		const fares=route.details.tickets.filter(ticket=>object(ticket)&&text(ticket.offerId)===expected.fareId&&
			text(ticket.name)===expected.apiFareName&&ticket.placeReservationNeeded===true&&
			ticket.quotaReservationNeeded===false&&money(ticket.discountedGrossPrice)&&
			object(ticket.placeTicket)&&ticket.placeTicket.reserved===false&&
			ticket.placeTicket.reservationID===null&&ticket.placeTicket.seatPosition===null&&
			ticket.placeTicket.carriageNumber===null);
		const second=Array.isArray(route.travelClasses)?route.travelClasses.filter(item=>
			object(item)&&text(item.name)==='2'&&money(item.price)):[];
		return fares.length===1&&second.length===1&&text(route.offerIdentity)&&text(route.serializedOfferData);});
	if(exact.length!==1||!Array.isArray(offerData.warningMessages)||offerData.warningMessages.length!==0)
		throw new Error('offer');const selected=exact[0];
	const stations=Array.isArray(stationData.stations)?stationData.stations:[];
	const station=code=>{const matches=stations.filter(item=>object(item)&&text(item.code)===code&&
		item.isAlias===false&&item.canUseForOfferRequest===true);if(matches.length!==1)throw new Error('station');
		return matches[0];};
	const customers=Array.isArray(customerData.customerTypes)?customerData.customerTypes.filter(item=>
		object(item)&&text(item.key)==='44'):[];
	const services=Array.isArray(serviceData.services)?serviceData.services.filter(item=>
		object(item)&&number(item.code)===62&&text(item.classCode)==='2'):[];
	const searches=Array.isArray(serviceData.searchServices)?serviceData.searchServices.filter(item=>
		object(item)&&(text(item.value)==='IK_CSAK_FELARAK'||text(item.value)==='ATSZALLAS_NELKUL')):[];
	if(customers.length!==1||services.length!==1||searches.length!==2)throw new Error('catalogue');
	const uuid=crypto.randomUUID();const passenger={bornDate:'',discounts:[],handleParameter:'I',isNew:true,
		key:'44',customerType:customers[0],customeryTypeKey:'',temporaryId:uuid,passengerId:0};
	const searchData={stations:{startStation:station(expected.originId),innerStations:[],
		endStation:station(expected.destinationId)},passengers:[passenger],ticketPassengers:[passenger],
		travelTime:{isReturnTicket:false,travelStartDate:expected.departure,
		originalTravelStartDate:expected.departure,returnTravelDate:request.travelReturnDate},
		selectedServices:[services[0]],selectedSearchServices:searches,markedModalities:[100],
		isInternationalSearch:true,isOneWayTicket:true,isTravelEndTime:false,
		isSupplementaryTicketsOnly:true,hasHungaryPass:false,isHungaryPass:false,
		isOfDetailedSearch:false,isFromTimeTable:false,isCurrentlyOnReturnPurchase:false};
	const currentItem={additionalData:{isReturnPurchase:false,searchData,
		odautiEszkozSzamok:[expected.trainId],odautiEszkozok:[selected.details.routes[0].trainDetails],
		odautiIndulasISO:expected.departure,selectedOdaUtiRoute:selected}};
	sessionStorage.setItem('sessionId',expected.sessionId);sessionStorage.setItem('currentItem',JSON.stringify(currentItem));
	sessionStorage.setItem('bahnsparerMavReservation',JSON.stringify({token:expected.token,
		fareId:expected.fareId,checkoutHuf:expected.checkoutHuf,nativeEur:expected.nativeEur,stage:'seeded'}));
	location.replace('https://jegy.mav.hu/jegy/ajanlatok?step=5');`

// OFFERS_BODY and LOGIN_BODY are String.raw so the emitted `\s+` is a real whitespace class.
const OFFERS_BODY = String.raw`
	if(window.__bahnsparerMavReservationStage==='offers')return;
	window.__bahnsparerMavReservationStage='offers';
	let proof=null;try{proof=JSON.parse(sessionStorage.getItem('bahnsparerMavReservation'));}catch(_){}
	if(!proof||proof.token!==expected.token||proof.fareId!==expected.fareId||
		proof.checkoutHuf!==expected.checkoutHuf||proof.stage!=='seeded')throw new Error('proof');
	const normalized=value=>String(value||'').replace(/\s+/g,' ').trim().toLowerCase();
	const expectedPrice='price '+expected.nativeEur+' eur ('+expected.checkoutHuf+' huf)';
	const deadline=Date.now()+20000;const wait=()=>{const body=normalized(document.body&&document.body.innerText);
		if(body.includes('an error occurred while loading the offers')){fail('Der MAV-Preis ist abgelaufen');return;}
		const choices=Array.from(document.querySelectorAll('button[aria-label]')).filter(button=>{
			const label=normalized(button.getAttribute('aria-label'));return label.includes('select the ')&&
			label.includes('offer having second class')&&label.includes(expectedPrice);});
		if(body.includes('offers')&&choices.length===1){proof.stage='fare-selected';
			sessionStorage.setItem('bahnsparerMavReservation',JSON.stringify(proof));choices[0].click();return;}
		if(Date.now()>=deadline){fail('MAV hat den exakten Reservierungstarif nicht angezeigt');return;}
		setTimeout(wait,150);};wait();`

const LOGIN_BODY = String.raw`
	if(window.__bahnsparerMavReservationStage==='login')return;
	window.__bahnsparerMavReservationStage='login';
	let proof=null;try{proof=JSON.parse(sessionStorage.getItem('bahnsparerMavReservation'));}catch(_){}
	if(!proof||proof.token!==expected.token||proof.fareId!==expected.fareId||
		proof.checkoutHuf!==expected.checkoutHuf||proof.stage!=='fare-selected')throw new Error('proof');
	const normalized=value=>String(value||'').replace(/\s+/g,' ').trim().toLowerCase();
	const deadline=Date.now()+15000;const wait=()=>{const body=normalized(document.body&&document.body.innerText);
		if(body.includes('log in')&&body.includes('continue without signing in')&&
			document.querySelectorAll('input[type="email"]').length>=1){
			window.mobileApp.postMessage({detail:{kind:'bahnsparer-seller-ready',providerId:'mav-reservation'}});return;}
		if(Date.now()>=deadline){fail('MAV hat den vorbereiteten Gastzugang nicht angezeigt');return;}
		setTimeout(wait,150);};wait();`

type Stage = 'entry' | 'offers' | 'login'

const STAGE_BY_URL = new Map<string, Stage>([
	[MAV_ENTRY, 'entry'],
	[MAV_OFFERS, 'offers'],
	[MAV_LOGIN, 'login'],
])

const STAGE_BODIES: Record<Stage, string> = {
	entry: ENTRY_BODY,
	offers: OFFERS_BODY,
	login: LOGIN_BODY,
}

const page = (value: string): Stage | null => STAGE_BY_URL.get(value) ?? null

type CheckoutLeg = AutomatedSellerCheckoutState['legs'][number]

const offerMatches = (handoff: MavReservationCheckoutHandoff, state: AutomatedSellerCheckoutState): boolean => allEqual([
	[state.providerId, MAV_RESERVATION_PROVIDER_ID],
	[state.originId, handoff.originId],
	[state.destinationId, handoff.destinationId],
	[state.isoDay, handoff.isoDay],
	[state.travelClass, 'second'],
	[state.fareId, handoff.fareId],
	[state.fareName, MAV_RESERVATION_HANDOFF_FARE_NAME],
])

const legMatches = (handoff: MavReservationCheckoutHandoff, leg: CheckoutLeg | undefined): boolean => allEqual([
	[leg?.originId, handoff.originId],
	[leg?.destinationId, handoff.destinationId],
	[leg?.departure, handoff.departure],
	[leg?.arrival, handoff.arrival],
	[normalizedTrain(leg?.trainCategory ?? ''), normalizedTrain(handoff.trainCategory)],
	[leg?.trainNumber, handoff.trainNumber],
])

const stateMatches = (
	handoff: MavReservationCheckoutHandoff,
	state: AutomatedSellerCheckoutState,
): boolean => offerMatches(handoff, state) && state.legs.length === 1 && legMatches(handoff, state.legs[0])

/** Requote and select the exact seat fare, stopping before PlaceTicketsReservation. */
export const createMavReservationCheckoutFlow = (
	store: MavReservationCheckoutStore,
): SellerCheckoutFlow => {
	const claims = createHandoffClaims(store, stateMatches)
	return {
		providerId: MAV_RESERVATION_PROVIDER_ID,
		title: 'M\u00c1V',
		persistWebViewData: true,
		entryUrl: () => MAV_ENTRY,
		allowsUrl: url => page(url) !== null,
		scriptFor: (url, state) => {
			const handoff = claims.claim(state)
			const stage = page(url)
			const token = state.handoffToken
			if (!handoff || !stage || !token) {
				return sellerCheckoutErrorScript(
					MAV_RESERVATION_PROVIDER_ID, 'Die MAV-Sitzplatzauswahl ist abgelaufen',
				)
			}
			return pageScript(handoff, token, STAGE_BODIES[stage])
		},
		isReadyUrl: url => page(url) === 'login',
		finish: state => {
			if (!state.handoffToken) {
				return
			}
			claims.release(state.handoffToken)
			store.discard(state.handoffToken)
		},
	}
}
