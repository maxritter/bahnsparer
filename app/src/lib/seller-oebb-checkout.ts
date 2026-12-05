import type { PluginListenerHandle } from '@capacitor/core'
import {
	createAutomatedSellerBookingLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutBrowserClient, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import {
	OEBB_SELLER_ID, type OebbExactBookingResolver, type OebbExactFareContext,
	type OebbExactFareEvidence, type OebbExactFareResolution, type OebbExactFareResolver,
	type OebbFareWithoutBooking, type OebbReservationBookingResolver, type OebbStationRecord,
} from './seller-oebb.js'
import type { SellerFareTerms, SellerProviderFailure, SellerQuoteRequest } from './seller-quotes.js'

const OEBB_ORIGIN = 'https://shop.oebbtickets.at'
const OEBB_ENTRY_URL = `${OEBB_ORIGIN}/en/ticket`
const OEBB_TIMETABLE_PATH = '/en/ticket/timetable'
const OEBB_OFFER_PATH = '/en/ticket/offer'
const OEBB_RESERVATION_PATH = '/en/ticket/offer/reservation'
const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_ENTRIES = 8
const DEFAULT_QUOTE_TIMEOUT_MS = 45_000
const SAFE_TEXT = /^[^<>\u0000-\u001f]{1,180}$/
const CONNECTION_ID = /^[a-f0-9]{64}$/i
const FARE_ID = /^[a-f0-9]{32}$/i
const HANDOFF_TOKEN = /^[a-f0-9]{64}$/

interface OebbCheckoutLeg {
	originEva: number
	destinationEva: number
	departure: string
	arrival: string
	trainCategory: string
	trainNumber: string
}

/** Proof retained briefly after the automatic comparison and rechecked on booking. */
export interface OebbCheckoutHandoff {
	kind: 'ticket' | 'reservation'
	originId: string
	destinationId: string
	isoDay: string
	origin: OebbStationRecord
	destination: OebbStationRecord
	leg: OebbCheckoutLeg
	fareId: string
	fareName: string
	flexibility: 'NON-FLEX' | 'FLEX'
	amountEur: number
	optionalSeatPriceEur: number
}

export interface OebbCheckoutHandoffStore {
	put (handoff: OebbCheckoutHandoff): string | null
	take (token: string): OebbCheckoutHandoff | null
	discard (token: string): void
}

export interface OebbCheckoutHandoffStoreOptions {
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	ttlMs?: number
	maxEntries?: number
}

interface StoredHandoff {
	expiresAt: number
	handoff: OebbCheckoutHandoff
}

interface OebbWebInput {
	origin: OebbStationRecord
	destination: OebbStationRecord
	isoDay: string
	departure: string
	arrival: string
	trainCategory: string
	trainNumber: string
}

interface RawFareEvidence {
	connectionId: string
	fareId: string
	fareName: string
	flexibility: 'NON-FLEX' | 'FLEX'
	total: { amount: number, currency: 'EUR' }
	legs: [OebbCheckoutLeg]
	optionalSeatPriceEur: number
	reservationOnly: {
		offerId: string
		travelClass: 'second'
		amountEur: number
	}
}

export interface OebbWebViewQuoteResolverOptions {
	client: SellerCheckoutBrowserClient
	store: OebbCheckoutHandoffStore
	timeoutMs?: number
	randomBytes?: (length: number) => Uint8Array
}

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const finiteNumber = (value: unknown): number | null =>
	typeof value === 'number' && Number.isFinite(value) ? value : null

const integer = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

const closeMoney = (left: number, right: number): boolean => Math.abs(left - right) <= 0.005

const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

const hexToken = (bytes: Uint8Array): string =>
	Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

/** Bounded one-use memory. No OEBB access token, cookie or raw response is retained. */
export const createOebbCheckoutHandoffStore = ({
	now = Date.now,
	randomBytes = defaultRandomBytes,
	ttlMs = DEFAULT_TTL_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
}: OebbCheckoutHandoffStoreOptions = {}): OebbCheckoutHandoffStore => {
	if (!Number.isFinite(ttlMs) || ttlMs < 1_000 || ttlMs > 15 * 60_000 ||
		!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 32) {
		throw new Error('Invalid OEBB checkout store bounds')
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
				if (!HANDOFF_TOKEN.test(token) || entries.has(token)) continue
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

const localApiInstant = (instant: string): string | null => {
	const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/.exec(instant)
	return match && Number.isFinite(Date.parse(instant)) ? `${match[1]}.000` : null
}

const validStation = (station: OebbStationRecord): boolean =>
	Number.isSafeInteger(station.searchNumber) && station.searchNumber > 0 &&
	Number.isSafeInteger(station.eva) && station.eva > 0 &&
	Number.isSafeInteger(station.latitude) && Math.abs(station.latitude) <= 90_000_000 &&
	Number.isSafeInteger(station.longitude) && Math.abs(station.longitude) <= 180_000_000 &&
	(station.name === '' || SAFE_TEXT.test(station.name)) &&
	(station.meta === '' || SAFE_TEXT.test(station.meta)) &&
	(station.name !== '' || station.meta !== '')

const webInput = (context: OebbExactFareContext): OebbWebInput | null => {
	const departure = localApiInstant(context.leg.departure)
	const arrival = localApiInstant(context.leg.arrival)
	if (!validStation(context.origin) || !validStation(context.destination) ||
		!validStation(context.leg.origin) || !validStation(context.leg.destination) ||
		context.origin.eva !== context.leg.origin.eva ||
		context.destination.eva !== context.leg.destination.eva ||
		!departure || !arrival || departure.slice(0, 10) !== context.request.isoDay ||
		!SAFE_TEXT.test(context.leg.trainCategory) || !SAFE_TEXT.test(context.leg.trainNumber)) return null
	return {
		origin: { ...context.origin },
		destination: { ...context.destination },
		isoDay: context.request.isoDay,
		departure,
		arrival,
		trainCategory: context.leg.trainCategory,
		trainNumber: context.leg.trainNumber,
	}
}

const providerId = (identifiers: readonly string[]): string | null => {
	const prefix = `${OEBB_SELLER_ID}:`
	const value = identifiers.find(identifier => identifier.startsWith(prefix))?.slice(prefix.length).trim()
	return value && /^\d{1,9}$/.test(value) ? value : null
}

const handoffFrom = (
	context: OebbExactFareContext,
	fare: RawFareEvidence,
): OebbCheckoutHandoff | null => {
	const originId = providerId(context.request.origin.identifiers)
	const destinationId = providerId(context.request.destination.identifiers)
	const leg = fare.legs[0]
	if (!originId || !destinationId || !leg) return null
	return {
		kind: 'ticket',
		originId,
		destinationId,
		isoDay: context.request.isoDay,
		origin: { ...context.origin },
		destination: { ...context.destination },
		leg: { ...leg },
		fareId: fare.fareId,
		fareName: fare.fareName,
		flexibility: fare.flexibility,
		amountEur: fare.total.amount,
		optionalSeatPriceEur: fare.optionalSeatPriceEur,
	}
}

const nonFlexTerms = (): SellerFareTerms => ({
	trainBinding: 'bound',
	validity: { kind: 'itinerary' },
	refund: 'not-permitted',
	exchange: 'not-permitted',
	seatReservation: 'not-included',
	localTransit: 'not-included',
})

const rawLeg = (value: unknown): OebbCheckoutLeg | null => {
	const leg = objectValue(value)
	const originEva = integer(leg?.originEva)
	const destinationEva = integer(leg?.destinationEva)
	const departure = stringValue(leg?.departure)
	const arrival = stringValue(leg?.arrival)
	const trainCategory = stringValue(leg?.trainCategory)
	const trainNumber = stringValue(leg?.trainNumber)
	if (!originEva || !destinationEva || !departure || !arrival ||
		!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000$/.test(departure) ||
		!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000$/.test(arrival) ||
		!trainCategory || !SAFE_TEXT.test(trainCategory) || !trainNumber || !SAFE_TEXT.test(trainNumber)) {
		return null
	}
	return { originEva, destinationEva, departure, arrival, trainCategory, trainNumber }
}

const rawFare = (value: unknown): RawFareEvidence | null => {
	const raw = objectValue(value)
	const connectionId = stringValue(raw?.connectionId)
	const fareId = stringValue(raw?.fareId)
	const fareName = stringValue(raw?.fareName)
	const total = objectValue(raw?.total)
	const amount = finiteNumber(total?.amount)
	const optionalSeatPriceEur = finiteNumber(raw?.optionalSeatPriceEur)
	const reservationOnly = objectValue(raw?.reservationOnly)
	const reservationOfferId = stringValue(reservationOnly?.offerId)
	const reservationAmountEur = finiteNumber(reservationOnly?.amountEur)
	const legs = Array.isArray(raw?.legs) ? raw.legs.map(rawLeg) : []
	if (!connectionId || !CONNECTION_ID.test(connectionId) || !fareId || !FARE_ID.test(fareId) ||
		!fareName || !SAFE_TEXT.test(fareName) ||
		(raw?.flexibility !== 'NON-FLEX' && raw?.flexibility !== 'FLEX') ||
		total?.currency !== 'EUR' || amount === null || amount <= 0 ||
		!closeMoney(amount, Math.round(amount * 100) / 100) ||
		optionalSeatPriceEur === null || optionalSeatPriceEur < 0 || !reservationOfferId ||
		!FARE_ID.test(reservationOfferId) || reservationOnly?.travelClass !== 'second' ||
		reservationAmountEur === null || !closeMoney(reservationAmountEur, optionalSeatPriceEur) ||
		legs.length !== 1 || !legs[0]) return null
	return {
		connectionId,
		fareId,
		fareName,
		flexibility: raw.flexibility,
		total: { amount, currency: 'EUR' },
		legs: [legs[0]],
		optionalSeatPriceEur,
		reservationOnly: {
			offerId: reservationOfferId,
			travelClass: 'second',
			amountEur: reservationAmountEur,
		},
	}
}

const providerFailure = (value: unknown): SellerProviderFailure => {
	const code = value === 'rate-limited' || value === 'challenge' || value === 'blocked' ||
		value === 'invalid-response' || value === 'incomplete-response'
		? value
		: 'network'
	return { code, retryable: code === 'network' || code === 'rate-limited', message: null }
}

const resolutionFrom = (
	value: unknown,
	context: OebbExactFareContext,
	store: OebbCheckoutHandoffStore,
): OebbExactFareResolution => {
	if (!Array.isArray(value) || value.length > 8) {
		return { kind: 'failure', failure: providerFailure('invalid-response') }
	}
	let payloadSize = Number.POSITIVE_INFINITY
	try {
		payloadSize = JSON.stringify(value).length
	} catch {
		return { kind: 'failure', failure: providerFailure('invalid-response') }
	}
	if (payloadSize > 100_000) {
		return { kind: 'failure', failure: providerFailure('invalid-response') }
	}
	const parsed = value.map(rawFare)
	if (parsed.some(fare => fare === null)) {
		return { kind: 'failure', failure: providerFailure('invalid-response') }
	}
	const createdTokens: string[] = []
	const fares: OebbExactFareEvidence[] = []
	for (const fare of parsed as RawFareEvidence[]) {
		const handoff = handoffFrom(context, fare)
		if (!handoff) {
			for (const token of createdTokens) store.discard(token)
			return { kind: 'failure', failure: providerFailure('invalid-response') }
		}
		const token = store.put(handoff)
		if (!token) {
			for (const created of createdTokens) store.discard(created)
			return { kind: 'failure', failure: providerFailure('network') }
		}
		createdTokens.push(token)
		const link = createAutomatedSellerBookingLink(
			OEBB_SELLER_ID, context.request, fare.fareId, fare.fareName, token,
		)
		if (!link) {
			for (const created of createdTokens) store.discard(created)
			return { kind: 'failure', failure: providerFailure('invalid-response') }
		}
		fares.push({
			...fare,
			terms: nonFlexTerms(),
			booking: { ...link, precision: 'fare', automation: 'same-origin-webview' },
		})
	}
	return { kind: 'success', fares }
}

const scriptJson = (value: unknown): string => JSON.stringify(value)
	.replace(/</g, '\\u003c')
	.replace(/>/g, '\\u003e')
	.replace(/&/g, '\\u0026')
	.replace(/\u2028/g, '\\u2028')
	.replace(/\u2029/g, '\\u2029')

const OEBB_API_PROOF_BODY = `
	const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
	const until=async(check,ms=20000)=>{const end=Date.now()+ms;while(Date.now()<end){
		const value=check();if(value)return value;await sleep(100);}throw {code:'network'};};
	await until(()=>location.origin==='${OEBB_ORIGIN}'&&location.pathname==='/en/ticket'&&
		window.config&&document.querySelector('app-root'));
	const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
	const text=value=>typeof value==='string'?value.trim():'';
	const number=value=>typeof value==='number'&&Number.isFinite(value)?value:null;
	const integer=value=>Number.isSafeInteger(value)?value:null;
	const normalized=value=>text(value).toLowerCase().replace(/[^a-z0-9]/g,'');
	const moneyEqual=(left,right)=>number(left)!==null&&number(right)!==null&&Math.abs(left-right)<=0.005;
	const randomPart=()=>{const bytes=crypto.getRandomValues(new Uint8Array(8));
		return Array.from(bytes,byte=>(byte%36).toString(36)).join('');};
	const supportId='WEB_OEBB_'+randomPart()+'_'+randomPart();
	const classify=async response=>{const body=await response.text();
		if(response.status===429)throw {code:'rate-limited'};
		if(response.status===401||response.status===403){
			if(/captcha|challenge|just a moment|temporarily restricted/i.test(body))throw {code:'challenge'};
			throw {code:'blocked'};}
		if(response.status>=500||response.status===408)throw {code:'network'};
		if(!response.ok)throw {code:'invalid-response'};
		try{return JSON.parse(body);}catch(_){throw {code:'invalid-response'};}};
	const tokenResponse=await fetch('/api/domain/v1/anonymousToken',{credentials:'include',headers:{
		Accept:'application/json, text/plain, */*',Channel:'inet',Lang:'en',ClientId:'8'}});
	const tokenData=await classify(tokenResponse);
	const accessToken=text(tokenData&&tokenData.access_token);
	if(accessToken.length<100||accessToken.length>4096)throw {code:'invalid-response'};
	const version=text(window.version);
	if(!/^[A-Za-z0-9._-]{1,80}$/.test(version))throw {code:'invalid-response'};
	const headers={Accept:'application/json, text/plain, */*',Channel:'inet',Lang:'en',ClientId:'8',
		AccessToken:accessToken,clientversion:version,'x-ts-supportid':supportId,
		'Content-Type':'application/json'};
	const request=async(path,method='GET',body)=>classify(await fetch(path,{method,credentials:'include',
		headers,body:body===undefined?undefined:JSON.stringify(body)}));
	await request('/api/domain/v1/initUserData','POST',{});
	const from={number:expected.origin.searchNumber,longitude:expected.origin.longitude,
		latitude:expected.origin.latitude,name:expected.origin.name,meta:expected.origin.meta};
	const to={number:expected.destination.searchNumber,longitude:expected.destination.longitude,
		latitude:expected.destination.latitude,name:expected.destination.name,meta:expected.destination.meta};
	const travelActions=await request('/api/offer/v2/travelActions','POST',{
		departureTime:true,from,to,datetime:expected.departure,customerVias:[],travelActionTypes:['timetable'],
		filter:{productTypes:[],history:true,maxEntries:5,channel:'inet'}});
	const actions=Array.isArray(travelActions&&travelActions.travelActions)?travelActions.travelActions.filter(action=>
		object(action)&&text(action.type)==='timetable'&&object(action.entrypoint)&&
		text(action.entrypoint.id)==='timetable'&&object(action.from)&&object(action.to)&&
		integer(action.from.number)===expected.origin.searchNumber&&
		integer(action.to.number)===expected.destination.searchNumber&&/^[a-f0-9]{32}$/i.test(text(action.id))):[];
	if(actions.length!==1)throw {code:'incomplete-response'};
	const passengerId=100000000+crypto.getRandomValues(new Uint32Array(1))[0]%1900000000;
	const passenger={me:false,remembered:false,markedForDeath:false,challengedFlags:{
		hasHandicappedPass:false,hasAssistanceDog:false,hasWheelchair:false,hasAttendant:false},
		cards:[],relations:[],id:passengerId,type:'ADULT',birthdateChangeable:true,birthdateDeletable:true,
		nameChangeable:true,passengerDeletable:true};
	const debugFilter={noAggregationFilter:false,noEqclassFilter:false,noNrtpathFilter:false,
		noPaymentFilter:false,useTripartFilter:false,noVbxFilter:false,noCategoriesFilter:false};
	const timetable=await request('/api/hafas/v4/timetable','POST',{
		travelActionId:actions[0].id,datetimeDeparture:expected.departure,filter:{regionaltrains:false,
		direct:false,wheelchair:false,bikes:false,trains:false,motorail:false,connections:[]},
		passengers:[passenger],entryPointId:'timetable',count:5,debugFilter,sortType:'DEPARTURE',from,to});
	const legMatches=leg=>object(leg)&&object(leg.from)&&object(leg.to)&&object(leg.category)&&
		text(leg.type)==='journey'&&leg.category.train===true&&
		integer(leg.from.esn)===expected.origin.eva&&integer(leg.to.esn)===expected.destination.eva&&
		text(leg.from.departure)===expected.departure&&text(leg.to.arrival)===expected.arrival&&
		normalized(leg.category.name)===normalized(expected.trainCategory)&&
		text(leg.category.number)===expected.trainNumber;
	const connectionMatches=connection=>object(connection)&&/^[a-f0-9]{64}$/i.test(text(connection.id))&&
		object(connection.from)&&object(connection.to)&&connection.switches===0&&
		integer(connection.from.esn)===expected.origin.eva&&integer(connection.to.esn)===expected.destination.eva&&
		text(connection.from.departure)===expected.departure&&text(connection.to.arrival)===expected.arrival&&
		Array.isArray(connection.sections)&&connection.sections.length===1&&legMatches(connection.sections[0]);
	const connections=Array.isArray(timetable&&timetable.connections)?
		timetable.connections.filter(connectionMatches):[];
	if(connections.length===0)return [];
	if(connections.length!==1)throw {code:'incomplete-response'};
	const connection=connections[0];
	const prices=await request('/api/offer/v1/prices?connectionIds%5B%5D='+
		encodeURIComponent(connection.id)+'&sortType=DEPARTURE&bestPriceId=undefined');
	const priceRows=Array.isArray(prices&&prices.offers)?prices.offers.filter(offer=>object(offer)&&
		text(offer.connectionId)===connection.id&&offer.firstClass===false&&offer.offerError===false&&
		number(offer.price)!==null&&offer.price>0):[];
	if(priceRows.length!==1)throw {code:'incomplete-response'};
	const offers=await request('/api/offer/v6/offers','POST',{
		selection:{connectionId:connection.id,offerSections:[]},ignoreSelectionOnOfferChange:false,
		passengers:[passenger],debugFilter,datetime:expected.departure.slice(0,19)});
	if(!object(offers)||offers.offerError!==false||!object(offers.connection)||
		!Array.isArray(offers.connection.sections)||offers.connection.sections.length!==1||
		!legMatches(offers.connection.sections[0])||!Array.isArray(offers.offerSections)||
		offers.offerSections.length!==1)throw {code:'incomplete-response'};
	const section=offers.offerSections[0];
	if(!object(section)||text(section.id)!=='0'||!object(section.from)||!object(section.to)||
		text(section.from.departure)!==expected.departure||text(section.to.arrival)!==expected.arrival||
		normalized(section.rideNames)!==normalized(expected.trainCategory+expected.trainNumber)||
		!Array.isArray(section.travelClasses))throw {code:'incomplete-response'};
	const classes=section.travelClasses.filter(item=>object(item)&&text(item.class)==='2'&&item.isSelected===true);
	if(classes.length!==1||!Array.isArray(classes[0].offers))throw {code:'incomplete-response'};
	const property=(properties,type)=>Array.isArray(properties)?properties.filter(item=>
		object(item)&&text(item.type)===type):[];
	const reservationRoot=section.reservationOnly;
	const reservationOffers=object(reservationRoot)&&Array.isArray(reservationRoot.offers)?
		reservationRoot.offers.filter(item=>object(item)&&text(item.class)==='2'):[];
	if(!object(reservationRoot)||reservationRoot.isSelected!==false||reservationOffers.length!==1)
		throw {code:'incomplete-response'};
	const reservationOffer=reservationOffers[0];
	const reservationValidity=property(reservationOffer.properties,'VALIDITY');
	const reservationRides=property(reservationOffer.properties,'RIDES');
	const reservationNote=property(reservationOffer.properties,'NOTE');
	if(!/^[a-f0-9]{32}$/i.test(text(reservationOffer.id))||reservationOffer.isSelected!==false||
		number(reservationOffer.price)===null||reservationOffer.price<=0||
		!Array.isArray(reservationOffer.relevantReductions)||reservationOffer.relevantReductions.length!==0||
		!Array.isArray(reservationOffer.vehicleSpaces)||reservationOffer.vehicleSpaces.length!==0||
		reservationValidity.length!==1||reservationRides.length!==1||reservationNote.length!==1||
		!text(reservationValidity[0].text&&reservationValidity[0].text.en).includes(expected.departure.slice(11,16))||
		!text(reservationValidity[0].text&&reservationValidity[0].text.en).includes(expected.arrival.slice(11,16))||
		!normalized(reservationRides[0].text&&reservationRides[0].text.en).includes(
			normalized(expected.trainCategory+expected.trainNumber))||
		!/^valid only in combination with a ticket/i.test(
			text(reservationNote[0].text&&reservationNote[0].text.en)))throw {code:'incomplete-response'};
	const exactFare=offer=>{
		if(!object(offer)||text(offer.flexibility&&offer.flexibility.en)!=='NON-FLEX'||
			!/^[a-f0-9]{32}$/i.test(text(offer.id))||number(offer.price)===null||offer.price<=0||
			offer.registrationRequired!==false||!Array.isArray(offer.relevantReductions)||
			offer.relevantReductions.length!==0||!Array.isArray(offer.products)||offer.products.length!==1||
			!object(offer.reservation)||offer.reservation.isSelected!==false||
			offer.reservation.isChangeable!==true||number(offer.reservation.price)===null||
			offer.reservation.price<0)return null;
		const product=offer.products[0];
		if(!object(product)||text(product.class)!=='2'||text(product.trafficType)!=='ONEWAY'||
			!moneyEqual(product.price,offer.price)||!Array.isArray(product.passengerIds)||
			product.passengerIds.length!==1||product.passengerIds[0]!==passengerId||
			!Array.isArray(product.relevantReductions)||product.relevantReductions.length!==0||
			!Array.isArray(product.scopes)||product.scopes.length!==1||
			text(product.scopes[0].stationFrom)!==text(offers.connection.from.name)||
			text(product.scopes[0].stationTo)!==text(offers.connection.to.name)||
			!Array.isArray(product.passengerPriceDetails)||product.passengerPriceDetails.length!==1||
			!moneyEqual(product.passengerPriceDetails[0].price,offer.price)||
			product.passengerPriceDetails[0].passengerId!==passengerId||
			text(product.passengerPriceDetails[0].ticketState)!=='NONE'||
			!Array.isArray(product.owners)||product.owners.length!==1||
			text(product.owners[0].nameShort)!=='\u00d6BB')return null;
		const name=text(product.name&&product.name.de)||text(product.name&&product.name.en);
		if(!name||name.length>180)return null;
		const cancellations=property(product.properties,'CANCELABILITY');
		const validity=property(product.properties,'VALIDITY');
		const rides=property(product.properties,'RIDES');
		if(cancellations.length!==1||validity.length!==1||rides.length!==1||
			normalized(cancellations[0].title&&cancellations[0].title.en)!=='cancellationnotpossible'||
			normalized(validity[0].title&&validity[0].title.en)!=='depdateandtimecannotbechanged'||
			!text(validity[0].text&&validity[0].text.en).includes(expected.departure.slice(11,16))||
			!text(validity[0].text&&validity[0].text.en).includes(expected.arrival.slice(11,16))||
			normalized(rides[0].text&&rides[0].text.en)!==normalized(expected.trainCategory+expected.trainNumber))return null;
		const reservations=Array.isArray(offer.reservation.details)?offer.reservation.details:[];
			if(reservations.length!==1||text(reservations[0].class)!=='2'||
				!moneyEqual(reservations[0].price,offer.reservation.price)||
				!Array.isArray(reservations[0].passengerIds)||reservations[0].passengerIds.length!==1||
				reservations[0].passengerIds[0]!==passengerId||
				!moneyEqual(offer.reservation.price,reservationOffer.price))return null;
			return {connectionId:connection.id,fareId:offer.id,fareName:name,flexibility:'NON-FLEX',
				total:{amount:offer.price,currency:'EUR'},optionalSeatPriceEur:offer.reservation.price,
				reservationOnly:{offerId:reservationOffer.id,travelClass:'second',
					amountEur:reservationOffer.price},
			legs:[{originEva:expected.origin.eva,destinationEva:expected.destination.eva,
				departure:expected.departure,arrival:expected.arrival,trainCategory:expected.trainCategory,
				trainNumber:expected.trainNumber}]};
	};
	const fares=classes[0].offers.map(exactFare).filter(Boolean);
	if(fares.some(fare=>!moneyEqual(fare.total.amount,priceRows[0].price)))throw {code:'incomplete-response'};
	return fares;
`

const quotePageScript = (expected: OebbWebInput, requestId: string): string => `void (async () => {
	const expected=${scriptJson(expected)};
	const requestId=${scriptJson(requestId)};
	const send=(kind,detail={})=>window.mobileApp.postMessage({detail:{kind,providerId:'${OEBB_SELLER_ID}',
		requestId,...detail}});
	try {
		if(window.__bahnsparerOebbQuote===requestId)return;
		window.__bahnsparerOebbQuote=requestId;
		const resolveExactFares=async()=>{${OEBB_API_PROOF_BODY}};
		const fares=await resolveExactFares();
		send('bahnsparer-oebb-quote-ready',{fares});
	} catch (error) {
		send('bahnsparer-oebb-quote-error',{code:error&&typeof error.code==='string'?error.code:'network'});
	}
})();`

const exactEntryUrl = (rawUrl: string): boolean => {
	try {
		const url = new URL(rawUrl)
		return url.protocol === 'https:' && url.origin === OEBB_ORIGIN &&
			url.pathname === '/en/ticket' && !url.search && !url.hash
	} catch {
		return false
	}
}

/**
 * Resolve final OEBB fares in an isolated hidden official page. Native direct
 * HTTP remains injectable through OebbExactFareResolver when Cloudflare allows it.
 */
export const createOebbWebViewQuoteResolver = ({
	client,
	store,
	timeoutMs = DEFAULT_QUOTE_TIMEOUT_MS,
	randomBytes = defaultRandomBytes,
}: OebbWebViewQuoteResolverOptions): OebbExactFareResolver => async context => {
	const expected = webInput(context)
	if (!expected || !Number.isFinite(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 120_000) {
		return { kind: 'failure', failure: providerFailure('invalid-response') }
	}
	let requestId: string
	try {
		requestId = hexToken(randomBytes(16))
	} catch {
		return { kind: 'failure', failure: providerFailure('network') }
	}
	if (!/^[a-f0-9]{32}$/.test(requestId)) {
		return { kind: 'failure', failure: providerFailure('invalid-response') }
	}
	const script = quotePageScript(expected, requestId)
	let activeId: string | null = null
	let settled = false
	let timer: ReturnType<typeof setTimeout> | null = null
	const handles: PluginListenerHandle[] = []
	let queuedLoad = false
	const cleanup = async (): Promise<void> => {
		if (timer !== null) clearTimeout(timer)
		await Promise.all(handles.map(handle => handle.remove()))
	}
	let resolveResolution!: (value: OebbExactFareResolution) => void
	const resolutionPromise = new Promise<OebbExactFareResolution>(resolve => {
		resolveResolution = resolve
	})
	const finish = async (result: OebbExactFareResolution): Promise<void> => {
		if (settled) return
		settled = true
		await cleanup()
		if (activeId) await client.close({ id: activeId }).catch(() => undefined)
		resolveResolution(result)
	}
	const inject = async (): Promise<void> => {
		if (!activeId || settled) return
		await client.executeScript({ id: activeId, code: script })
	}
	try {
		handles.push(await client.addListener('urlChangeEvent', event => {
				if (activeId !== null && event.id !== undefined && event.id !== activeId) return
				if (!exactEntryUrl(event.url)) {
					void finish({ kind: 'failure', failure: providerFailure('blocked') })
				}
			}))
			handles.push(await client.addListener('browserPageLoaded', event => {
				if (activeId === null) { queuedLoad = true; return }
				if (event.id !== undefined && event.id !== activeId) return
				void inject().catch(() => finish({ kind: 'failure', failure: providerFailure('network') }))
			}))
			handles.push(await client.addListener('closeEvent', event => {
				if (activeId !== null && event.id !== undefined && event.id !== activeId) return
				void finish({ kind: 'failure', failure: providerFailure('network') })
			}))
			handles.push(await client.addListener('messageFromWebview', event => {
				if (activeId === null || (event.id !== undefined && event.id !== activeId) || settled) return
				const detail = event.detail
				if (detail?.providerId !== OEBB_SELLER_ID || detail.requestId !== requestId) return
				if (detail.kind === 'bahnsparer-oebb-quote-error') {
					void finish({ kind: 'failure', failure: providerFailure(detail.code) })
					return
				}
				if (detail.kind !== 'bahnsparer-oebb-quote-ready') return
				void finish(resolutionFrom(detail.fares, context, store))
			}))

			const opened = await client.openWebView({
				url: OEBB_ENTRY_URL,
				hidden: true,
				persistWebViewData: false,
				openBlankTargetInWebView: true,
			})
			activeId = opened.id
			if (queuedLoad) await inject()
			timer = setTimeout(() => {
				void finish({ kind: 'failure', failure: providerFailure('network') })
			}, timeoutMs)
	} catch {
		await finish({ kind: 'failure', failure: providerFailure('network') })
	}
	return resolutionPromise
}

const normalizedTrain = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '')

const handoffMatchesState = (
	handoff: OebbCheckoutHandoff,
	state: AutomatedSellerCheckoutState,
): boolean => {
	if (state.providerId !== OEBB_SELLER_ID || !state.handoffToken ||
		state.originId !== handoff.originId || state.destinationId !== handoff.destinationId ||
		state.isoDay !== handoff.isoDay || state.travelClass !== 'second' ||
		state.fareId !== handoff.fareId || state.fareName !== handoff.fareName || state.legs.length !== 1) return false
	const leg = state.legs[0]
	return Boolean(leg && leg.originId === handoff.originId && leg.destinationId === handoff.destinationId &&
		localApiInstant(leg.departure) === handoff.leg.departure &&
		localApiInstant(leg.arrival) === handoff.leg.arrival &&
		normalizedTrain(leg.trainCategory) === normalizedTrain(handoff.leg.trainCategory) &&
		leg.trainNumber === handoff.leg.trainNumber)
}

const checkoutExpected = (handoff: OebbCheckoutHandoff, token: string): Record<string, unknown> => ({
	kind: handoff.kind,
	origin: handoff.origin,
	destination: handoff.destination,
	isoDay: handoff.isoDay,
	departure: handoff.leg.departure,
	arrival: handoff.leg.arrival,
	trainCategory: handoff.leg.trainCategory,
	trainNumber: handoff.leg.trainNumber,
	fare: {
		id: handoff.fareId,
		name: handoff.fareName,
		flexibility: handoff.flexibility,
		amountEur: handoff.amountEur,
		optionalSeatPriceEur: handoff.optionalSeatPriceEur,
	},
	reservationOnly: {
		offerId: handoff.kind === 'reservation' ? handoff.fareId : null,
		amountEur: handoff.kind === 'reservation' ? handoff.amountEur : handoff.optionalSeatPriceEur,
		travelClass: 'second',
	},
	token,
})

const checkoutPageScript = (
	handoff: OebbCheckoutHandoff,
	token: string,
	body: string,
): string => `void (async () => {
	const expected=${scriptJson(checkoutExpected(handoff, token))};
	const fail=message=>window.mobileApp.postMessage({detail:{
		kind:'bahnsparer-seller-error',providerId:'${OEBB_SELLER_ID}',message}});
	try { ${body} } catch (_) { fail('Die \\u00d6BB-Buchung konnte nicht vorbereitet werden. \\u00d6ffne sie erneut.'); }
})();`

const OEBB_CHECKOUT_ENTRY_BODY = `
	if(window.__bahnsparerOebbCheckout==='entry')return;
	window.__bahnsparerOebbCheckout='entry';
	const resolveExactFares=async()=>{${OEBB_API_PROOF_BODY}};
	const fares=await resolveExactFares();
	const selected=expected.kind==='reservation'?fares.filter(fare=>fare.reservationOnly&&
		fare.reservationOnly.travelClass==='second'&&
		Math.abs(fare.reservationOnly.amountEur-expected.reservationOnly.amountEur)<=0.005):
		fares.filter(fare=>fare.fareName===expected.fare.name&&
			fare.flexibility===expected.fare.flexibility&&
			Math.abs(fare.total.amount-expected.fare.amountEur)<=0.005&&
			Math.abs(fare.optionalSeatPriceEur-expected.fare.optionalSeatPriceEur)<=0.005);
	if(selected.length!==1){fail('Der \\u00d6BB-Preis hat sich ge\\u00e4ndert. \\u00d6ffne die Buchung erneut.');return;}
	const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
	const until=async(check,ms=20000)=>{const end=Date.now()+ms;while(Date.now()<end){
		const value=check();if(value)return value;await sleep(100);}throw new Error('timeout');};
	const normalize=value=>String(value||'').replace(/\\s+/g,' ').trim().toLowerCase();
	const setInput=(input,value)=>{const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
		setter.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));
		input.dispatchEvent(new Event('change',{bubbles:true}));};
	const bodyText=normalize(document.body&&document.body.innerText);
	if(!bodyText.includes('1 \\u00d7 adult')||!bodyText.includes('without discounts'))throw new Error('party');
	const reservation=document.querySelector('input[type="checkbox"][aria-label*="Seat reservation only"]');
	if(!reservation||reservation.checked)throw new Error('reservation-mode');
	const fields=await until(()=>({
		from:document.querySelector('input[role="combobox"][aria-label="departure point or station"]'),
		to:document.querySelector('input[role="combobox"][aria-label="arrival point or station"]'),
		day:document.querySelector('input[aria-label="travel date - select the day"]'),
		month:document.querySelector('input[aria-label="travel date - select the month"]'),
		year:document.querySelector('input[aria-label="travel date - select the year"]'),
		hour:document.querySelector('input[aria-label="travel time - select hours"]'),
		minute:document.querySelector('input[aria-label="travel time - select minutes"]')
	}));
	if(Object.values(fields).some(value=>!value))throw new Error('fields');
	setInput(fields.from,expected.origin.name||expected.origin.meta);
	const fromOption=await until(()=>document.querySelector('[role="option"] .option-wrapper[data-unique-id="test_'+
		expected.origin.searchNumber+'"]'));
	fromOption.closest('[role="option"]').click();
	setInput(fields.to,expected.destination.meta||expected.destination.name);
	const toOption=await until(()=>document.querySelector('[role="option"] .option-wrapper[data-unique-id="test_'+
		expected.destination.searchNumber+'"]'));
	toOption.closest('[role="option"]').click();
	const parts=/^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2})/.exec(expected.departure);
	if(!parts)throw new Error('date');
	setInput(fields.day,String(Number(parts[3])));setInput(fields.month,String(Number(parts[2])));
	setInput(fields.year,parts[1]);setInput(fields.hour,parts[4]);setInput(fields.minute,parts[5]);
	fields.minute.blur();
	const find=await until(()=>Array.from(document.querySelectorAll('button')).filter(button=>
		normalize(button.innerText||button.textContent)==='find'));
	if(find.length!==1||find[0].disabled)throw new Error('find');
	find[0].click();
`

const OEBB_CHECKOUT_TIMETABLE_BODY = `
	if(window.__bahnsparerOebbCheckout==='timetable')return;
	window.__bahnsparerOebbCheckout='timetable';
	const normalize=value=>String(value||'').toLowerCase().replace(/[^a-z0-9]/g,'');
	const clock=value=>String(value||'').slice(11,16);
	const started=Date.now();
	const wait=setInterval(()=>{
		const cards=Array.from(document.querySelectorAll('timetable-connection-v2')).filter(card=>{
			const sections=card.querySelectorAll('shared-connection-section-item-v2');
			const text=String(card.innerText||card.textContent||'');
			return sections.length===1&&normalize(sections[0].textContent)===
				normalize(expected.trainCategory+expected.trainNumber)&&
				text.includes(clock(expected.departure))&&text.includes(clock(expected.arrival))&&
				normalize(text).includes(normalize(expected.origin.name||expected.origin.meta))&&
				normalize(text).includes(normalize(expected.destination.meta||expected.destination.name));
		});
		if(cards.length===1){
			const buttons=Array.from(cards[0].querySelectorAll('button')).filter(button=>
				/^from\\s*\\u20ac/i.test(String(button.innerText||button.textContent||'').trim()));
			if(buttons.length!==1){clearInterval(wait);fail('Die \\u00d6BB-Verbindung konnte nicht vorbereitet werden. \\u00d6ffne die Buchung erneut.');return;}
			clearInterval(wait);buttons[0].click();
		}else if(cards.length>1||Date.now()-started>20000){
			clearInterval(wait);fail('Die \\u00d6BB-Verbindung konnte nicht vorbereitet werden. \\u00d6ffne die Buchung erneut.');
		}
	},100);
`

const OEBB_CHECKOUT_OFFER_BODY = `
	if(window.__bahnsparerOebbCheckout==='offer')return;
	window.__bahnsparerOebbCheckout='offer';
	const normalize=value=>String(value||'').replace(/\\s+/g,' ').trim().toLowerCase();
	const money=value=>{const match=String(value||'').replace(/\\s/g,'').replace(',','.').match(/\\u20ac(\\d+(?:\\.\\d{1,2})?)/);
		return match?Number(match[1]):null;};
	const started=Date.now();
	const wait=setInterval(()=>{
		const cards=Array.from(document.querySelectorAll('offer-item')).filter(card=>{
			const flexibility=normalize(card.querySelector('.offer-item-title')&&
				card.querySelector('.offer-item-title').textContent);
			const name=normalize(card.querySelector('.offer-product-info')&&
				card.querySelector('.offer-product-info').textContent);
			const price=money(card.querySelector('[data-unique-id="offerItemComponentHeaderPriceText"]')&&
				card.querySelector('[data-unique-id="offerItemComponentHeaderPriceText"]').textContent);
			const text=normalize(card.innerText||card.textContent);
			const reservation=card.querySelector('input[type="checkbox"]');
			const reservationPrice=money(reservation&&reservation.getAttribute('aria-label'));
			const conditions=expected.fare.flexibility==='NON-FLEX'?
				text.includes('cancellation not possible'):text.includes('cancellation free of charge');
			return flexibility===normalize(expected.fare.flexibility)&&name===normalize(expected.fare.name)&&
				price!==null&&Math.abs(price-expected.fare.amountEur)<=0.005&&reservation&&
				reservation.checked===false&&reservationPrice!==null&&
				Math.abs(reservationPrice-expected.fare.optionalSeatPriceEur)<=0.005&&
				conditions&&
				text.includes(normalize(expected.trainCategory+' '+expected.trainNumber));
		});
		if(cards.length===1){
			const card=cards[0];
			const buttons=Array.from(card.querySelectorAll('button')).filter(button=>
				normalize(button.innerText||button.textContent)==='pick this service');
			if(buttons.length!==1){clearInterval(wait);fail('Der \\u00d6BB-Tarif konnte nicht vorbereitet werden. \\u00d6ffne die Buchung erneut.');return;}
			clearInterval(wait);buttons[0].click();
			const confirmStarted=Date.now();
			const confirm=setInterval(()=>{
				const selected=card.classList.contains('is-selected')&&
					normalize(card.innerText||card.textContent).includes('service selected');
				const body=normalize(document.body&&document.body.innerText);
				const continueButtons=Array.from(document.querySelectorAll('button')).filter(button=>
					normalize(button.innerText||button.textContent)==='continue'&&!button.disabled);
				if(selected&&body.includes('selected fare')&&body.includes(normalize(expected.fare.name))&&
					body.includes('total')&&continueButtons.length===1){
					clearInterval(confirm);window.mobileApp.postMessage({detail:{
						kind:'bahnsparer-seller-ready',providerId:'${OEBB_SELLER_ID}'}});
				}else if(Date.now()-confirmStarted>10000){
					clearInterval(confirm);fail('Der \\u00d6BB-Tarif konnte nicht best\\u00e4tigt werden. \\u00d6ffne die Buchung erneut.');
				}
			},100);
		}else if(cards.length>1||Date.now()-started>20000){
			clearInterval(wait);fail('Der \\u00d6BB-Tarif konnte nicht vorbereitet werden. \\u00d6ffne die Buchung erneut.');
		}
	},100);
`

const OEBB_CHECKOUT_RESERVATION_OFFER_BODY = `
	if(window.__bahnsparerOebbCheckout==='reservation-offer')return;
	window.__bahnsparerOebbCheckout='reservation-offer';
	const normalize=value=>String(value||'').replace(/\\s+/g,' ').trim().toLowerCase();
	const money=value=>{const match=String(value||'').replace(/\\s/g,'').replace(',','.').match(/\\u20ac(\\d+(?:\\.\\d{1,2})?)/);
		return match?Number(match[1]):null;};
	const started=Date.now();
	const wait=setInterval(()=>{
		const tabs=Array.from(document.querySelectorAll('[role="tab"]')).filter(tab=>
			normalize(tab.innerText||tab.textContent).startsWith('seat reservation only'));
		if(tabs.length!==1){if(Date.now()-started>20000){clearInterval(wait);
			fail('Die \\u00d6BB-Reservierung konnte nicht ge\\u00f6ffnet werden. \\u00d6ffne die Buchung erneut.');}return;}
		if(tabs[0].getAttribute('aria-selected')!=='true'){tabs[0].click();return;}
		const cards=Array.from(document.querySelectorAll('offer-item')).filter(card=>{
			const title=normalize(card.querySelector('.offer-item-title')&&
				card.querySelector('.offer-item-title').textContent);
			const price=money(card.querySelector('[data-unique-id="offerItemComponentHeaderPriceText"]')&&
				card.querySelector('[data-unique-id="offerItemComponentHeaderPriceText"]').textContent);
			const text=normalize(card.innerText||card.textContent);
			const checkbox=card.querySelector('input[type="checkbox"]');
			return title==='2nd class'&&price!==null&&
				Math.abs(price-expected.reservationOnly.amountEur)<=0.005&&checkbox&&checkbox.checked&&checkbox.disabled&&
				text.includes('valid only in combination with a ticket for:')&&text.includes('2nd class')&&
				text.includes(normalize(expected.trainCategory+' '+expected.trainNumber))&&
				text.includes(expected.departure.slice(11,16))&&text.includes(expected.arrival.slice(11,16));
		});
		if(cards.length===1){
			const card=cards[0];
			const buttons=Array.from(card.querySelectorAll('button')).filter(button=>
				normalize(button.innerText||button.textContent)==='pick this service');
			if(buttons.length!==1){clearInterval(wait);fail('Die \\u00d6BB-Reservierung konnte nicht vorbereitet werden. \\u00d6ffne die Buchung erneut.');return;}
			clearInterval(wait);buttons[0].click();
			const confirmStarted=Date.now();
			const confirm=setInterval(()=>{
				const body=normalize(document.body&&document.body.innerText);
				const continueButtons=Array.from(document.querySelectorAll('button')).filter(button=>
					normalize(button.innerText||button.textContent)==='continue to reservation'&&!button.disabled);
				if(card.classList.contains('is-selected')&&body.includes('your choice: seat reservation')&&
					body.includes('selected fare')&&body.includes('seat reservation')&&
					body.includes('total')&&continueButtons.length===1){
					clearInterval(confirm);continueButtons[0].click();
				}else if(Date.now()-confirmStarted>10000){clearInterval(confirm);
					fail('Die \\u00d6BB-Reservierung konnte nicht best\\u00e4tigt werden. \\u00d6ffne die Buchung erneut.');}
			},100);
		}else if(cards.length>1||Date.now()-started>20000){clearInterval(wait);
			fail('Die \\u00d6BB-Reservierung konnte nicht vorbereitet werden. \\u00d6ffne die Buchung erneut.');}
	},100);
`

const OEBB_CHECKOUT_RESERVATION_BODY = `
	if(window.__bahnsparerOebbCheckout==='reservation-ready')return;
	window.__bahnsparerOebbCheckout='reservation-ready';
	const normalize=value=>String(value||'').replace(/\\s+/g,' ').trim().toLowerCase();
	const money=value=>{const match=String(value||'').replace(/\\s/g,'').replace(',','.').match(/\\u20ac(\\d+(?:\\.\\d{1,2})?)/);
		return match?Number(match[1]):null;};
	const started=Date.now();
	const wait=setInterval(()=>{
		const body=normalize(document.body&&document.body.innerText);
		const reservation=Array.from(document.querySelectorAll('input[type="checkbox"]')).filter(input=>
			normalize(input.getAttribute('aria-label')).startsWith('reservation'));
		const price=reservation.length===1?money(reservation[0].getAttribute('aria-label')):null;
		const continueButtons=Array.from(document.querySelectorAll('button')).filter(button=>
			normalize(button.innerText||button.textContent)==='continue'&&!button.disabled);
		if(body.includes('make your reservation')&&body.includes(normalize(expected.origin.name||expected.origin.meta))&&
			body.includes(normalize(expected.destination.meta||expected.destination.name))&&
			body.includes(normalize(expected.trainCategory+' '+expected.trainNumber))&&
			body.includes(expected.departure.slice(11,16))&&body.includes(expected.arrival.slice(11,16))&&
			body.includes('your choice: seat reservation')&&body.includes('selected fare')&&
			reservation.length===1&&reservation[0].checked&&reservation[0].disabled&&price!==null&&
			Math.abs(price-expected.reservationOnly.amountEur)<=0.005&&continueButtons.length===1){
			clearInterval(wait);window.mobileApp.postMessage({detail:{
				kind:'bahnsparer-seller-ready',providerId:'${OEBB_SELLER_ID}'}});
		}else if(Date.now()-started>15000){clearInterval(wait);
			fail('Der \\u00d6BB-Reservierungsdialog konnte nicht best\\u00e4tigt werden. \\u00d6ffne die Buchung erneut.');}
	},100);
`

const exactOebbPage = (
	rawUrl: string,
): 'entry' | 'timetable' | 'offer' | 'reservation' | null => {
	let url: URL
	try {
		url = new URL(rawUrl)
	} catch {
		return null
	}
	if (url.protocol !== 'https:' || url.origin !== OEBB_ORIGIN || url.search || url.hash) return null
	if (url.pathname === '/en/ticket') return 'entry'
	if (url.pathname === OEBB_TIMETABLE_PATH) return 'timetable'
	if (url.pathname === OEBB_OFFER_PATH) return 'offer'
	if (url.pathname === OEBB_RESERVATION_PATH) return 'reservation'
	return null
}

/** Trusted OEBB flow that stops after the exact fare is selected and before passenger/order steps. */
export const createOebbSellerCheckoutFlow = (store: OebbCheckoutHandoffStore): SellerCheckoutFlow => {
	const claimed = new Map<string, OebbCheckoutHandoff>()
	const claim = (state: AutomatedSellerCheckoutState): OebbCheckoutHandoff | null => {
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
		providerId: OEBB_SELLER_ID,
		title: '\u00d6BB',
		persistWebViewData: false,
		entryUrl: () => OEBB_ENTRY_URL,
		allowsUrl: (url, state) => {
			const page = exactOebbPage(url)
			const handoff = claim(state)
			return Boolean(page && handoff && (page !== 'reservation' || handoff.kind === 'reservation'))
		},
		scriptFor: (url, state) => {
			const page = exactOebbPage(url)
			const handoff = claim(state)
			if (!page || !handoff || !state.handoffToken) {
				return sellerCheckoutErrorScript(
					OEBB_SELLER_ID,
					'Die \u00d6BB-Buchung ist abgelaufen. \u00d6ffne sie erneut.',
				)
			}
			if (page === 'entry') {
				return checkoutPageScript(handoff, state.handoffToken, OEBB_CHECKOUT_ENTRY_BODY)
			}
			if (page === 'timetable') {
				return checkoutPageScript(handoff, state.handoffToken, OEBB_CHECKOUT_TIMETABLE_BODY)
			}
			if (page === 'offer') {
				return checkoutPageScript(
					handoff,
					state.handoffToken,
					handoff.kind === 'reservation'
						? OEBB_CHECKOUT_RESERVATION_OFFER_BODY
						: OEBB_CHECKOUT_OFFER_BODY,
				)
			}
			return handoff.kind === 'reservation'
				? checkoutPageScript(handoff, state.handoffToken, OEBB_CHECKOUT_RESERVATION_BODY)
				: sellerCheckoutErrorScript(
					OEBB_SELLER_ID,
					'Die \u00d6BB-Buchung konnte nicht vorbereitet werden. \u00d6ffne sie erneut.',
				)
		},
		isReadyUrl: (url, state) => {
			const handoff = claim(state)
			const page = exactOebbPage(url)
			return Boolean(handoff && (handoff.kind === 'reservation' ? page === 'reservation' : page === 'offer'))
		},
		finish: state => {
			if (!state.handoffToken) return
			claimed.delete(state.handoffToken)
			store.discard(state.handoffToken)
		},
	}
}

/** Build the internal link for tests or direct native resolvers that already proved a fare. */
export const createOebbAutomatedFareLink = (
	store: OebbCheckoutHandoffStore,
	request: SellerQuoteRequest,
	handoff: OebbCheckoutHandoff,
): OebbExactFareEvidence['booking'] | null => {
	const token = store.put(handoff)
	if (!token) return null
	const link = createAutomatedSellerBookingLink(
		OEBB_SELLER_ID, request, handoff.fareId, handoff.fareName, token,
	)
	if (!link) {
		store.discard(token)
		return null
	}
	return { ...link, precision: 'fare', automation: 'same-origin-webview' }
}

const exactFareProof = (
	context: OebbExactFareContext,
	fare: OebbFareWithoutBooking,
): RawFareEvidence | null => {
	const parsed = rawFare(fare)
	const expected = webInput(context)
	const leg = parsed?.legs[0]
	const knownTerms = fare.flexibility === 'NON-FLEX'
		? fare.terms.trainBinding === 'bound' && fare.terms.validity.kind === 'itinerary' &&
			fare.terms.refund === 'not-permitted' && fare.terms.exchange === 'not-permitted'
		: fare.flexibility === 'FLEX' && fare.terms.trainBinding === 'unbound' &&
			fare.terms.validity.kind === 'period' && fare.terms.validity.days === 2 &&
			fare.terms.refund === 'permitted-free' && fare.terms.exchange === 'permitted-free'
	if (!parsed || !expected || !leg || !knownTerms || fare.terms.seatReservation !== 'not-included' ||
		fare.terms.localTransit !== 'not-included' || leg.originEva !== context.origin.eva ||
		leg.destinationEva !== context.destination.eva || leg.departure !== expected.departure ||
		leg.arrival !== expected.arrival ||
		normalizedTrain(leg.trainCategory) !== normalizedTrain(expected.trainCategory) ||
		leg.trainNumber !== expected.trainNumber) return null
	return parsed
}

/** Bind a direct native quote to the same one-use exact OEBB checkout flow. */
export const createOebbExactBookingResolver = (
	store: OebbCheckoutHandoffStore,
): OebbExactBookingResolver => async (context, fare) => {
	const proof = exactFareProof(context, fare)
	if (!proof) return null
	const handoff = handoffFrom(context, proof)
	return handoff ? createOebbAutomatedFareLink(store, context.request, handoff) : null
}

/** Bind an exact reservation-only quote to the shared automatic OEBB flow. */
export const createOebbReservationBookingResolver = (
	store: OebbCheckoutHandoffStore,
): OebbReservationBookingResolver => async ({ fareContext, evidence }) => {
	const expected = webInput(fareContext)
	if (!expected || !FARE_ID.test(evidence.offerId) || evidence.travelClass !== 'second' ||
		!Number.isFinite(evidence.amountEur) || evidence.amountEur <= 0) return null
	const originId = providerId(fareContext.request.origin.identifiers)
	const destinationId = providerId(fareContext.request.destination.identifiers)
	if (!originId || !destinationId) return null
	const handoff: OebbCheckoutHandoff = {
		kind: 'reservation',
		originId,
		destinationId,
		isoDay: fareContext.request.isoDay,
		origin: { ...fareContext.origin },
		destination: { ...fareContext.destination },
		leg: {
			originEva: fareContext.origin.eva,
			destinationEva: fareContext.destination.eva,
			departure: expected.departure,
			arrival: expected.arrival,
			trainCategory: expected.trainCategory,
			trainNumber: expected.trainNumber,
		},
		fareId: evidence.offerId,
		fareName: 'Seat reservation',
		flexibility: 'NON-FLEX',
		amountEur: evidence.amountEur,
		optionalSeatPriceEur: evidence.amountEur,
	}
	const link = createOebbAutomatedFareLink(store, fareContext.request, handoff)
	return link ? { url: link.href, precision: 'fare', automation: 'same-origin-webview' } : null
}
