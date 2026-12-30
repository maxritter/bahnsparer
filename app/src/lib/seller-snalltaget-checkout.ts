import type { AutomatedSellerCheckoutState } from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import {
	createHandoffBookingResolver, createHandoffClaims, createOneUseHandoffStore, scriptJson,
	type OneUseHandoffStore, type OneUseHandoffStoreOptions,
} from './seller-checkout-handoff.js'
import {
	SNALLTAGET_SEARCH_ENDPOINT, SNALLTAGET_SELLER_ID, SNALLTAGET_RAIL_SERVICES,
	type ProductFamilyId, type SnalltagetExactBookingContext, type SnalltagetExactBookingResolver,
} from './seller-snalltaget.js'
import { MAX_SNALLTAGET_PASSENGERS } from './seller-snalltaget-request.js'
import {
	LOCAL_DATE_TIME, MAX_TOTAL_SEK, UIC, sameMinute, trainMatches,
} from './seller-snalltaget-values.js'

const BOOKING_ORIGIN = 'https://boka.snalltaget.se'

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
	productFamilyId: ProductFamilyId
	flexibility: 'rebookable' | 'refundable'
	fareName: string
	totalSek: number
}

export type SnalltagetCheckoutHandoffStore = OneUseHandoffStore<SnalltagetCheckoutHandoff>

export type SnalltagetCheckoutHandoffStoreOptions = OneUseHandoffStoreOptions

type Context = SnalltagetExactBookingContext

const MIN_ID_LENGTH = 20
const MAX_FARE_NAME_LENGTH = 180

const idLengthWithin = (value: string, maximum: number): boolean =>
	value.length >= MIN_ID_LENGTH && value.length <= maximum

const requestIsSupported = ({ request }: Context): boolean =>
	request.itinerary.legs.length === 1 &&
	(request.travelClass === 'second' || request.travelClass === 'first') &&
	request.travellers.length >= 1 && request.travellers.length <= MAX_SNALLTAGET_PASSENGERS &&
	!request.bikeCarriage

const passengersAreSupportedAdults = (
	passengers: Context['searchRequest']['passengers'],
	expectedCount: number,
): boolean =>
	passengers.length === expectedCount &&
	passengers.length >= 1 && passengers.length <= MAX_SNALLTAGET_PASSENGERS &&
	passengers.every(passenger => passenger?.type === 'AD')

const searchIsOneWayForAdults = ({ request, searchRequest }: Context): boolean =>
	searchRequest.departure === request.isoDay && searchRequest.oppositedate === null &&
	searchRequest.travelWithpet === false &&
	passengersAreSupportedAdults(searchRequest.passengers, request.travellers.length)

const stationsAndTimesAreValid = (context: Context): boolean =>
	[context.originUic, context.destinationUic].every(uic => UIC.test(uic)) &&
	[context.departureTime, context.arrivalTime].every(time => LOCAL_DATE_TIME.test(time))

const legMatches = (context: Context): boolean => {
	const leg = context.request.itinerary.legs[0]
	return leg !== undefined && sameMinute(context.departureTime, leg.departure) &&
		sameMinute(context.arrivalTime, leg.arrival) && trainMatches(context.trainNumber, leg.trainNumber)
}

const FAMILY_FLEXIBILITY: Readonly<Record<ProductFamilyId, 'rebookable' | 'refundable'>> = {
	SPSF: 'rebookable',
	SPFF: 'refundable',
	FCSCSF: 'rebookable',
	FCSCFF: 'refundable',
}

const FAMILY_CLASS: Readonly<Record<ProductFamilyId, 'first' | 'second'>> = {
	SPSF: 'second',
	SPFF: 'second',
	FCSCSF: 'first',
	FCSCFF: 'first',
}

const flexibilityMatchesFamily = ({ productFamilyId, flexibility, request }: Context): boolean =>
	FAMILY_FLEXIBILITY[productFamilyId] === flexibility &&
	FAMILY_CLASS[productFamilyId] === request.travelClass

const identifiersAreBounded = (context: Context): boolean =>
	idLengthWithin(context.routeId, 4000) && idLengthWithin(context.legId, 2000) &&
	idLengthWithin(context.bundleId, 4000)

const fareNameIsBounded = ({ fareName }: Context): boolean =>
	fareName.trim().length > 0 && fareName.length <= MAX_FARE_NAME_LENGTH

const totalIsBounded = ({ totalSek }: Context): boolean =>
	Number.isFinite(totalSek) && totalSek > 0 && totalSek <= MAX_TOTAL_SEK

const HANDOFF_CHECKS: readonly ((context: Context) => boolean)[] = [
	requestIsSupported,
	searchIsOneWayForAdults,
	stationsAndTimesAreValid,
	legMatches,
	flexibilityMatchesFamily,
	identifiersAreBounded,
	fareNameIsBounded,
	totalIsBounded,
]

const handoffFrom = (context: Context): SnalltagetCheckoutHandoff | null => {
	if (!HANDOFF_CHECKS.every(check => check(context))) {
		return null
	}
	return {
		searchRequest: {
			...context.searchRequest,
			passengers: context.searchRequest.passengers.map(() => ({ type: 'AD' as const })),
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

const INVALID_STORE_BOUNDS = 'Invalid Snallt\u00e5get checkout store bounds'

/** Create a bounded one-use store for an exact Snallt\u00e5get fare. */
export const createSnalltagetCheckoutHandoffStore = (
	options: SnalltagetCheckoutHandoffStoreOptions = {},
): SnalltagetCheckoutHandoffStore =>
	createOneUseHandoffStore<SnalltagetCheckoutHandoff>(options, INVALID_STORE_BOUNDS)

/** Convert a verified Snallt\u00e5get quote into a one-use automatic handoff. */
export const createSnalltagetAutomatedBookingResolver = (
	store: SnalltagetCheckoutHandoffStore,
): SnalltagetExactBookingResolver => createHandoffBookingResolver(store, handoffFrom, context => ({
	sellerId: SNALLTAGET_SELLER_ID,
	fareId: context.productFamilyId,
	fareName: context.fareName,
}))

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

// A plain template literal on purpose: its unicode-escaped names must cook to characters,
// so every emitted whitespace class is written with a doubled backslash.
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
				const extraNeeded=expected.searchRequest.passengers.length-1;
				if(extraNeeded>0&&root.querySelectorAll('button[title="Remove traveller"]').length<extraNeeded){
					const addButton=Array.from(root.querySelectorAll('button:not([disabled])')).find(item=>
						/^add traveller$/i.test(text(item.textContent)));
					if(addButton){addButton.click();}setTimeout(tick,150);return;}
				const buttons=Array.from(root.querySelectorAll('button.btn-primary:not([disabled])'));
				const button=buttons.find(item=>/^search$/i.test(text(item.textContent)));
				if(button){stage='timetable';button.click();}setTimeout(tick,150);return;}
			if(stage==='timetable'){
				const cards=Array.from(root.querySelectorAll('.journey-advice'));
				const departure=expected.departureTime.slice(11,16),arrival=expected.arrivalTime.slice(11,16);
				const matches=cards.filter(card=>{
					const priceText=text(card.querySelector('.price')?.textContent).replace(/\\s+/g,'');
					const cardPrice=Number((priceText.match(/\\d+/)||[])[0]);
					return text(card.querySelector('.time')?.textContent).includes(departure)&&
						text(card.querySelector('.time')?.textContent).includes(arrival)&&
						/^(direct|no changes)$/i.test(text(card.querySelector('.segments-overview')?.textContent))&&
						Number.isFinite(cardPrice)&&cardPrice>0&&cardPrice<=expected.totalSek;});
				if(matches.length===1){if(!matches[0].classList.contains('selected'))matches[0].click();
					else{const next=root.querySelector('.footer .submit button.btn-primary:not([disabled])');
						if(next){stage='fare';next.click();}}}setTimeout(tick,150);return;}
			const flex=Array.from(root.querySelectorAll('input[type=radio]')).find(input=>
				input.id==='flex_'+expected.flexibility);
			if(flex&&!flex.checked){flex.click();setTimeout(tick,150);return;}
			const bundle=Array.from(root.querySelectorAll('input[type=radio]')).find(input=>
				input.id==='bundle_'+expected.bundleId);
			if(bundle&&!bundle.checked){bundle.click();setTimeout(tick,150);return;}
			const normalized=text(root.textContent).replace(/\\s+/g,' ').toLowerCase();
			if(flex&&flex.checked&&bundle&&bundle.checked&&normalized.replace(/\\s+/g,'').includes(String(expected.totalSek))){
				window.mobileApp.postMessage({detail:{kind:'bahnsparer-seller-ready',providerId:'snalltaget'}});return;}
			setTimeout(tick,150);};tick();
	} catch (_) { fail('Snallt\u00e5get konnte den exakten Tarif nicht vorbereiten'); }
})();`

/** Create the strict Snallt\u00e5get flow that stops before its order-creating Continue action. */
export const createSnalltagetSellerCheckoutFlow = (
	store: SnalltagetCheckoutHandoffStore,
): SellerCheckoutFlow => {
	const { claim, release } = createHandoffClaims(store)
	const isEntryUrl = (url: string, state: AutomatedSellerCheckoutState): boolean => {
		const handoff = claim(state)
		return handoff !== null && url === entryUrl(handoff)
	}
	return {
		providerId: SNALLTAGET_SELLER_ID,
		title: 'Sn\u00e4llt\u00e5get',
		entryUrl: state => {
			const handoff = claim(state)
			return handoff ? entryUrl(handoff) : `${BOOKING_ORIGIN}/en`
		},
		allowsUrl: isEntryUrl,
		scriptFor: (url, state) => {
			const handoff = claim(state)
			if (!handoff) {
				return sellerCheckoutErrorScript(
					SNALLTAGET_SELLER_ID,
					'Die Snallt\u00e5get-Auswahl ist abgelaufen',
				)
			}
			return url === entryUrl(handoff) ? pageScript(handoff) : null
		},
		isReadyUrl: isEntryUrl,
		finish: release,
	}
}
