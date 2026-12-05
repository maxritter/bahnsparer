import {
	createAutomatedSellerBookingLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import {
	EUROPEAN_SLEEPER_AVAILABILITY_ENDPOINT, EUROPEAN_SLEEPER_SEARCH_ENDPOINT,
	EUROPEAN_SLEEPER_SELLER_ID, type EuropeanSleeperExactBookingContext,
	type EuropeanSleeperExactBookingLink, type EuropeanSleeperExactBookingResolver,
} from './seller-european-sleeper.js'

const BOOKING_ORIGIN = 'https://booking.europeansleeper.eu'
const ENTRY_URL = `${BOOKING_ORIGIN}/en`
const FARE_URL = `${BOOKING_ORIGIN}/en/fare-selection`
const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_ENTRIES = 8
const TOKEN = /^[a-f0-9]{64}$/
const STATION_ID = /^\d{7}$/
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/

export interface EuropeanSleeperCheckoutHandoff {
	searchRequest: EuropeanSleeperExactBookingContext['searchRequest']
	routeId: string
	trainNumber: string
	travelDate: string
	departureTime: string
	arrivalTime: string
	actualFromLocationId: string
	actualToLocationId: string
	placeTypeKey: 'seat-second-class'
	fareId: 'easy-night'
	fareName: 'Easy Night'
	totalEur: number
}

export interface EuropeanSleeperCheckoutHandoffStore {
	put (handoff: EuropeanSleeperCheckoutHandoff): string | null
	take (token: string): EuropeanSleeperCheckoutHandoff | null
	discard (token: string): void
}

export interface EuropeanSleeperCheckoutHandoffStoreOptions {
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	ttlMs?: number
	maxEntries?: number
}

interface StoredHandoff {
	expiresAt: number
	handoff: EuropeanSleeperCheckoutHandoff
}

const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

const hexToken = (bytes: Uint8Array): string =>
	Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

const handoffFrom = (
	context: EuropeanSleeperExactBookingContext,
): EuropeanSleeperCheckoutHandoff | null => {
	const leg = context.request.itinerary.legs[0]
	if (!leg || context.request.itinerary.legs.length !== 1 || context.request.travelClass !== 'second' ||
		context.request.travellers.length !== 1 || context.request.bikeCarriage ||
		context.searchRequest.fromLocationId.length !== 7 ||
		context.searchRequest.toLocationId.length !== 7 ||
		context.searchRequest.departureDate !== context.request.isoDay ||
		context.searchRequest.passengerTypes.length !== 1 ||
		context.searchRequest.passengerTypes[0] !== 72 || context.searchRequest.bicycleCount !== 0 ||
		context.searchRequest.petsCount !== 0 || !STATION_ID.test(context.actualFromLocationId) ||
		!STATION_ID.test(context.actualToLocationId) || !LOCAL_DATE_TIME.test(context.departureTime) ||
		!LOCAL_DATE_TIME.test(context.arrivalTime) || context.travelDate !== context.request.isoDay ||
		context.departureTime.slice(0, 16) !== leg.departure?.slice(0, 16) ||
		context.arrivalTime.slice(0, 16) !== leg.arrival?.slice(0, 16) ||
		context.trainNumber.replace(/^0+/, '') !== leg.trainNumber?.trim().replace(/^0+/, '') ||
		context.placeTypeKey !== 'seat-second-class' || context.fareId !== 'easy-night' ||
		context.fareName !== 'Easy Night' || !Number.isFinite(context.totalEur) ||
		context.totalEur <= 0 || context.totalEur > 10_000) return null
	return {
		searchRequest: {
			...context.searchRequest,
			passengerTypes: [72],
		},
		routeId: context.routeId,
		trainNumber: context.trainNumber,
		travelDate: context.travelDate,
		departureTime: context.departureTime,
		arrivalTime: context.arrivalTime,
		actualFromLocationId: context.actualFromLocationId,
		actualToLocationId: context.actualToLocationId,
		placeTypeKey: context.placeTypeKey,
		fareId: context.fareId,
		fareName: context.fareName,
		totalEur: Number(context.totalEur.toFixed(2)),
	}
}

/** Create a bounded one-use store for European Sleeper's fare handoff. */
export const createEuropeanSleeperCheckoutHandoffStore = ({
	now = Date.now,
	randomBytes = defaultRandomBytes,
	ttlMs = DEFAULT_TTL_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
}: EuropeanSleeperCheckoutHandoffStoreOptions = {}): EuropeanSleeperCheckoutHandoffStore => {
	if (!Number.isFinite(ttlMs) || ttlMs < 1_000 || ttlMs > 15 * 60_000 ||
		!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 32) {
		throw new Error('Invalid European Sleeper checkout store bounds')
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

/** Convert a verified quote into a one-use automatic official handoff. */
export const createEuropeanSleeperAutomatedBookingResolver = (
	store: EuropeanSleeperCheckoutHandoffStore,
): EuropeanSleeperExactBookingResolver => async (
	context,
): Promise<EuropeanSleeperExactBookingLink | null> => {
	const handoff = handoffFrom(context)
	if (!handoff) return null
	const token = store.put(handoff)
	if (!token) return null
	const link = createAutomatedSellerBookingLink(
		EUROPEAN_SLEEPER_SELLER_ID,
		context.request,
		`${context.placeTypeKey}:${context.fareId}`,
		`${context.fareName} Seat`,
		token,
	)
	if (!link) {
		store.discard(token)
		return null
	}
	return { ...link, precision: 'fare', automation: 'same-origin-webview' }
}

const scriptJson = (value: unknown): string => JSON.stringify(value)
	.replace(/</g, '\\u003c')
	.replace(/>/g, '\\u003e')
	.replace(/&/g, '\\u0026')
	.replace(/\u2028/g, '\\u2028')
	.replace(/\u2029/g, '\\u2029')

const pageScript = (handoff: EuropeanSleeperCheckoutHandoff, body: string): string =>
	`void (async () => {
	const expected = ${scriptJson(handoff)};
	const fail = message => window.mobileApp.postMessage({detail:{
		kind:'bahnsparer-seller-error',providerId:'european-sleeper',message
	}});
	try { ${body} } catch (_) { fail('European Sleeper konnte den exakten Tarif nicht vorbereiten'); }
})();`

const ENTRY_BODY = `
	if(window.__bahnsparerEuropeanSleeperEntry)return;
	window.__bahnsparerEuropeanSleeperEntry=true;
	const object=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:null;
	const text=value=>typeof value==='string'?value.trim():'';
	const number=value=>typeof value==='number'&&Number.isFinite(value)?value:null;
	const sameMoney=(left,right)=>number(left)!==null&&Math.abs(left-right)<=0.005;
	const read=async(url,body)=>{const response=await fetch(url,{method:'POST',credentials:'omit',headers:{
		Accept:'application/json','Accept-Language':'en-GB,en;q=0.9','Content-Type':'application/json'
	},body:JSON.stringify(body)});if(!response.ok)throw new Error('api');return response.json();};
	const search=await read(${JSON.stringify(EUROPEAN_SLEEPER_SEARCH_ENDPOINT)},expected.searchRequest);
	const groups=object(search)&&Array.isArray(search.routeSearchResults)?search.routeSearchResults:[];
	const candidates=groups.flatMap(group=>object(group)&&Array.isArray(group.searchResultOutward)?
		group.searchResultOutward:[]).filter(result=>{const trip=object(result)&&object(result.trip);
		if(!trip)return false;const detour=object(trip.detourInfo);
		return text(result.routeId)===expected.routeId&&text(trip.trainNumber)===expected.trainNumber&&
			text(trip.travelDate)===expected.travelDate&&text(result.departureDateTime)===expected.departureTime&&
			text(trip.arrivalTime)===expected.arrivalTime&&text(trip.fromLocationId)===expected.searchRequest.fromLocationId&&
			text(trip.toLocationId)===expected.searchRequest.toLocationId&&trip.bookable===true&&
			Array.isArray(trip.passengerTypes)&&trip.passengerTypes.length===1&&trip.passengerTypes[0]===72&&
			number(trip.bicycleCount)===0&&
			(text(detour&&detour.alternativeFromId)||text(trip.fromLocationId))===expected.actualFromLocationId&&
			(text(detour&&detour.alternativeToId)||text(trip.toLocationId))===expected.actualToLocationId;});
	if(candidates.length!==1)throw new Error('trip');
	const availabilityRequest={trainRouteId:expected.routeId,
		fromLocationId:expected.searchRequest.fromLocationId,toLocationId:expected.searchRequest.toLocationId,
		passengerTypes:[72],trainNumber:expected.trainNumber,travelDate:expected.travelDate,bicycleCount:0};
	const response=await read(${JSON.stringify(EUROPEAN_SLEEPER_AVAILABILITY_ENDPOINT)},availabilityRequest);
	const availability=object(response)&&object(response.availabilityResult)&&
		object(response.availabilityResult.availability)?response.availabilityResult.availability:null;
	if(!availability||text(availability.requestedDepartureStationId)!==expected.searchRequest.fromLocationId||
		text(availability.requestedArrivalStationId)!==expected.searchRequest.toLocationId||
		text(availability.departureStationId)!==expected.actualFromLocationId||
		text(availability.arrivalStationId)!==expected.actualToLocationId||
		text(availability.departureTime)!==expected.departureTime||text(availability.arrivalTime)!==expected.arrivalTime||
		!Array.isArray(availability.priceClasses)||!Array.isArray(availability.sections))throw new Error('availability');
	const classes=availability.priceClasses.filter(item=>object(item)&&text(item.placeTypeKey)===expected.placeTypeKey&&
		item.bookable===true&&Array.isArray(item.fareTypes));
	if(classes.length!==1)throw new Error('class');
	const fares=classes[0].fareTypes.filter(item=>object(item)&&text(item.id)===expected.fareId&&
		item.bookable===true&&number(item.availableSeats)>0&&object(item.prices)&&sameMoney(item.prices.eur,expected.totalEur));
	if(fares.length!==1||!object(classes[0].prices)||!sameMoney(classes[0].prices.eur,expected.totalEur))
		throw new Error('fare');
	const bookingState={currency:1,searchRequest:{...expected.searchRequest,departureDate:expected.travelDate},
		outwardReservation:{trainRouteId:expected.routeId,trainNumber:expected.trainNumber,
			travelDate:expected.travelDate,departureTime:expected.departureTime,arrivalTime:expected.arrivalTime,
			detourInfo:{alternativeFromId:expected.actualFromLocationId===expected.searchRequest.fromLocationId?null:
				expected.actualFromLocationId,alternativeToId:expected.actualToLocationId===expected.searchRequest.toLocationId?
				null:expected.actualToLocationId,hasDetour:expected.actualFromLocationId!==expected.searchRequest.fromLocationId||
				expected.actualToLocationId!==expected.searchRequest.toLocationId},bicycleCount:0,passengerTypes:[72],
			toLocationId:expected.searchRequest.toLocationId,fromLocationId:expected.searchRequest.fromLocationId,
			petsCount:0,priceClass:{placeTypeGroupKey:'seat',placeTypeKey:expected.placeTypeKey,
				prices:classes[0].prices,fareTypes:classes[0].fareTypes},
			fareType:{...fares[0],name:expected.fareName},sections:availability.sections}};
	sessionStorage.setItem('esBookingStore',JSON.stringify(bookingState));
	location.replace(${JSON.stringify(FARE_URL)});`

const FARE_BODY = `
	if(window.__bahnsparerEuropeanSleeperReady)return;
	const stored=JSON.parse(sessionStorage.getItem('esBookingStore')||'null');
	const reservation=stored&&stored.outwardReservation;
	if(!reservation||reservation.trainRouteId!==expected.routeId||reservation.trainNumber!==expected.trainNumber||
		reservation.travelDate!==expected.travelDate||reservation.priceClass?.placeTypeKey!==expected.placeTypeKey||
		reservation.fareType?.id!==expected.fareId||Math.abs(reservation.fareType?.prices?.eur-expected.totalEur)>0.005)
		throw new Error('state');
	const deadline=Date.now()+15000;const wait=()=>{const normalized=String(document.body.textContent||
		document.body.innerText||'').normalize('NFKC').replace(/\\s+/g,' ').toLowerCase();
		const fareVisible=normalized.includes(String(expected.fareName).normalize('NFKC').toLowerCase());
		const priceVisible=normalized.replace(/,/g,'.').includes(expected.totalEur.toFixed(2));
		if(fareVisible&&priceVisible){window.__bahnsparerEuropeanSleeperReady=true;
			window.mobileApp.postMessage({detail:{kind:'bahnsparer-seller-ready',providerId:'european-sleeper'}});return;}
		if(Date.now()>=deadline){fail('European Sleeper hat den exakten Tarif nicht angezeigt');return;}
		setTimeout(wait,150);};wait();`

/** Create the strict read-only European Sleeper checkout flow. */
export const createEuropeanSleeperSellerCheckoutFlow = (
	store: EuropeanSleeperCheckoutHandoffStore,
): SellerCheckoutFlow => {
	const claimed = new Map<string, EuropeanSleeperCheckoutHandoff>()
	const claim = (state: AutomatedSellerCheckoutState): EuropeanSleeperCheckoutHandoff | null => {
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
		providerId: EUROPEAN_SLEEPER_SELLER_ID,
		title: 'European Sleeper',
		persistWebViewData: true,
		entryUrl: () => ENTRY_URL,
		allowsUrl: url => url === ENTRY_URL || url === FARE_URL,
		scriptFor: (url, state) => {
			const handoff = claim(state)
			if (!handoff) return sellerCheckoutErrorScript(
				EUROPEAN_SLEEPER_SELLER_ID,
				'Die European-Sleeper-Auswahl ist abgelaufen',
			)
			if (url === ENTRY_URL) return pageScript(handoff, ENTRY_BODY)
			if (url === FARE_URL) return pageScript(handoff, FARE_BODY)
			return null
		},
		isReadyUrl: url => url === FARE_URL,
		finish: state => {
			if (!state.handoffToken) return
			claimed.delete(state.handoffToken)
			store.discard(state.handoffToken)
		},
	}
}
