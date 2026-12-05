import {
	createAutomatedSellerBookingLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import {
	MAV_SELLER_ID, type MavExactBookingContext, type MavExactBookingLink,
	type MavExactBookingResolver,
} from './seller-mav.js'
import { mavCodeFromIdentifiers } from './provider-network.js'

const MAV_WEB_ORIGIN = 'https://jegy.mav.hu'
const MAV_ENTRY_URL = `${MAV_WEB_ORIGIN}/`
const MAV_RESERVATION_PATH = '/jegy/szeretne-helyetfoglalni'
const MAV_OFFERS_PATH = '/jegy/ajanlatok'
const MAV_LOGIN_PATH = '/bejelentkezes'
const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_ENTRIES = 8
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SAFE_TEXT = /^[A-Za-z0-9._:@+ -]{1,180}$/

interface MavCheckoutLegProof {
	originId: string
	destinationId: string
	departure: string
	arrival: string
	trainCategory: string
	trainNumber: string
}

/** Sanitized proof retained only until the user opens this exact fare. */
export interface MavCheckoutHandoff {
	sessionId: string
	originId: string
	destinationId: string
	isoDay: string
	firstDeparture: string
	lastArrival: string
	travelReturnDate: string
	fareId: string
	fareName: string
	checkoutHuf: number
	nativeEur: number
	legs: readonly MavCheckoutLegProof[]
}

export interface MavCheckoutHandoffStore {
	put (handoff: MavCheckoutHandoff): string | null
	take (token: string): MavCheckoutHandoff | null
	discard (token: string): void
}

export interface MavCheckoutHandoffStoreOptions {
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	ttlMs?: number
	maxEntries?: number
}

interface StoredHandoff {
	expiresAt: number
	handoff: MavCheckoutHandoff
}

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const finiteNumber = (value: unknown): number | null =>
	typeof value === 'number' && Number.isFinite(value) ? value : null

const providerId = mavCodeFromIdentifiers

const shiftedInstant = (instant: string, minutes: number): string | null => {
	const offset = /(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(instant)
	const parsed = Date.parse(instant)
	if (!offset || !Number.isFinite(parsed)) return null
	const offsetMinutes = instant.endsWith('Z') ? 0 :
		(Number(offset[2]) * 60 + Number(offset[3])) * (offset[1] === '+' ? 1 : -1)
	const local = new Date(parsed + (offsetMinutes + minutes) * 60_000)
	if (!Number.isFinite(local.getTime())) return null
	return `${local.toISOString().slice(0, 19)}${instant.endsWith('Z') ? 'Z' : instant.slice(-6)}`
}

const normalizedTrain = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '')

const closeMoney = (left: number, right: number): boolean => Math.abs(left - right) <= 0.005

const farePrice = (ticket: Record<string, unknown>): { huf: number, eur: number } | null => {
	const price = objectValue(ticket.discountedGrossPrice)
	const huf = finiteNumber(price?.amountInDefaultCurrency)
	const eur = finiteNumber(price?.amount)
	return huf !== null && eur !== null ? { huf, eur } : null
}

const checkoutHandoff = (context: MavExactBookingContext): MavCheckoutHandoff | null => {
	if (!UUID.test(context.sessionId) || !SAFE_TEXT.test(context.fareId) ||
		!Number.isSafeInteger(context.checkoutHuf) || context.checkoutHuf <= 0 ||
		!Number.isFinite(context.nativeEur) || context.nativeEur <= 0 ||
		context.request.travelClass !== 'second' || context.request.bikeCarriage ||
		context.request.travellers.length !== 1) return null
	const traveller = context.request.travellers[0]
	if (!traveller || traveller.type !== 'ERWACHSENER' || traveller.bahncard !== null ||
		traveller.deutschlandTicket === true ||
		(traveller.age !== undefined && (!Number.isInteger(traveller.age) ||
			traveller.age < 27 || traveller.age > 64))) return null

	const originId = providerId(context.request.origin.identifiers)
	const destinationId = providerId(context.request.destination.identifiers)
	const requestLegs = context.request.itinerary.legs
	if (!originId || !destinationId || requestLegs.length === 0 || requestLegs.length > 12 ||
		requestLegs.some(leg => leg.mode !== 'rail')) return null
	const legs: MavCheckoutLegProof[] = []
	for (const leg of requestLegs) {
		const legOrigin = leg.origin && providerId(leg.origin.identifiers)
		const legDestination = leg.destination && providerId(leg.destination.identifiers)
		if (!legOrigin || !legDestination || !leg.departure || !leg.arrival ||
			!leg.trainCategory || !leg.trainNumber ||
			!Number.isFinite(Date.parse(leg.departure)) || !Number.isFinite(Date.parse(leg.arrival))) return null
		legs.push({
			originId: legOrigin,
			destinationId: legDestination,
			departure: leg.departure,
			arrival: leg.arrival,
			trainCategory: leg.trainCategory,
			trainNumber: leg.trainNumber,
		})
	}
	const firstDeparture = legs[0]?.departure
	const lastArrival = legs.at(-1)?.arrival
	const travelReturnDate = firstDeparture && shiftedInstant(firstDeparture, 30)
	if (!firstDeparture || !lastArrival || !travelReturnDate ||
		firstDeparture.slice(0, 10) !== context.request.isoDay ||
		legs[0]?.originId !== originId || legs.at(-1)?.destinationId !== destinationId) return null

	let rawLength = Number.POSITIVE_INFINITY
	try {
		rawLength = JSON.stringify(context.rawRoute).length
	} catch {
		return null
	}
	const raw = objectValue(context.rawRoute)
	const details = objectValue(raw?.details)
	const rawLegs = Array.isArray(details?.routes) ? details.routes : null
	const tickets = Array.isArray(details?.tickets) ? details.tickets : null
	const serializedOfferData = stringValue(raw?.serializedOfferData)
	if (!raw || rawLength > 1_000_000 || !serializedOfferData ||
		serializedOfferData !== context.serializedOfferData || serializedOfferData.length > 500_000 ||
		stringValue(raw.offerIdentity) !== context.offerIdentity || !rawLegs || !tickets ||
		stringValue(objectValue(raw.departure)?.time) !== firstDeparture ||
		stringValue(objectValue(raw.arrival)?.time) !== lastArrival) return null

	const fullRoute = rawLegs.map(objectValue)
	if (fullRoute.some(route => route === null) ||
		stringValue(objectValue(fullRoute[0]?.startStation)?.code) !== originId ||
		stringValue(objectValue(fullRoute.at(-1)?.destionationStation)?.code) !== destinationId ||
		fullRoute.some((route, index) => index > 0 &&
			stringValue(objectValue(fullRoute[index - 1]?.destionationStation)?.code) !==
				stringValue(objectValue(route?.startStation)?.code))) return null
	const railRoute = fullRoute.filter(route => {
		const train = objectValue(route?.trainDetails)
		return Boolean(train && objectValue(train.trainKind) && stringValue(train.trainId))
	})
	if (railRoute.length !== legs.length) return null
	const routeMatches = railRoute.every((route, index) => {
		const train = objectValue(route?.trainDetails)
		const kind = stringValue(objectValue(train?.trainKind)?.sortName)
		const expected = legs[index]
		return Boolean(route && train && kind && expected &&
			stringValue(objectValue(route.departure)?.time) === expected.departure &&
			stringValue(objectValue(route.arrival)?.time) === expected.arrival &&
			normalizedTrain(kind) === normalizedTrain(expected.trainCategory) &&
			stringValue(train.trainNumber) === expected.trainNumber && stringValue(train.trainId))
	})
	if (!routeMatches) return null

	const matchingTickets = tickets.map(objectValue).filter((ticket): ticket is Record<string, unknown> =>
		Boolean(ticket && stringValue(ticket.offerId) === context.fareId))
	if (matchingTickets.length !== 1 || matchingTickets[0]?.placeReservationNeeded !== false) return null
	const price = matchingTickets[0] && farePrice(matchingTickets[0])
	const fareName = matchingTickets[0] && stringValue(matchingTickets[0].name)
	if (!price || !fareName || !SAFE_TEXT.test(fareName) ||
		price.huf !== context.checkoutHuf || !closeMoney(price.eur, context.nativeEur)) return null

	const travelClasses = Array.isArray(raw.travelClasses) ? raw.travelClasses.map(objectValue) : []
	const second = travelClasses.filter(item => stringValue(item?.name) === '2')
	const total = second.length === 1 ? objectValue(second[0]?.price) : null
	if (finiteNumber(total?.amountInDefaultCurrency) !== context.checkoutHuf ||
		!closeMoney(finiteNumber(total?.amount) ?? Number.NaN, context.nativeEur)) return null

	return {
		sessionId: context.sessionId,
		originId,
		destinationId,
		isoDay: context.request.isoDay,
		firstDeparture,
		lastArrival,
		travelReturnDate,
		fareId: context.fareId,
		fareName,
		checkoutHuf: context.checkoutHuf,
		nativeEur: context.nativeEur,
		legs,
	}
}

const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

const hexToken = (bytes: Uint8Array): string =>
	Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

/** Bounded one-use memory: opaque M\u00c1V route data never enters a URL or durable storage. */
export const createMavCheckoutHandoffStore = ({
	now = Date.now,
	randomBytes = defaultRandomBytes,
	ttlMs = DEFAULT_TTL_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
}: MavCheckoutHandoffStoreOptions = {}): MavCheckoutHandoffStore => {
	if (!Number.isFinite(ttlMs) || ttlMs < 1_000 || ttlMs > 15 * 60_000 ||
		!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 32) {
		throw new Error('Invalid MAV checkout store bounds')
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
				if (!/^[a-f0-9]{64}$/.test(token) || entries.has(token)) continue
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

/** Convert a verified M\u00c1V quote into a one-use internal automated checkout. */
export const createMavAutomatedBookingResolver = (
	store: MavCheckoutHandoffStore,
): MavExactBookingResolver => async (context): Promise<MavExactBookingLink | null> => {
	const handoff = checkoutHandoff(context)
	if (!handoff) return null
	const token = store.put(handoff)
	if (!token) return null
	const withMavId = (
		identity: NonNullable<MavExactBookingContext['request']['itinerary']['legs'][number]['origin']>,
		code: string,
	): typeof identity => ({
		...identity,
		identifiers: [
			...identity.identifiers.filter(identifier => !identifier.startsWith(`${MAV_SELLER_ID}:`)),
			`${MAV_SELLER_ID}:${code}`,
		],
	})
	const request = {
		...context.request,
		origin: withMavId(context.request.origin, handoff.originId),
		destination: withMavId(context.request.destination, handoff.destinationId),
		itinerary: {
			legs: context.request.itinerary.legs.map((leg, index) => {
				const proof = handoff.legs[index]
				return proof && leg.origin && leg.destination ? {
					...leg,
					origin: withMavId(leg.origin, proof.originId),
					destination: withMavId(leg.destination, proof.destinationId),
				} : leg
			}),
		},
	}
	const link = createAutomatedSellerBookingLink(
		MAV_SELLER_ID, request, handoff.fareId, handoff.fareName, token,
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

const pageScript = (handoff: MavCheckoutHandoff, token: string, body: string): string => `void (async () => {
	const expected = ${scriptJson({ ...handoff, token })};
	const fail = message => window.mobileApp.postMessage({detail:{
		kind:'bahnsparer-seller-error',providerId:'mav',message
	}});
	try { ${body} } catch (_) { fail('MAV konnte die exakte Buchung nicht vorbereiten'); }
})();`

const MAV_BOOTSTRAP_BODY = `
	if (window.__bahnsparerMavStage === 'bootstrap') return;
	window.__bahnsparerMavStage = 'bootstrap';
	sessionStorage.removeItem('currentItem');
	sessionStorage.removeItem('bahnsparerMavCheckout');
	const api = 'https://jegy-a.mav.hu/IK_API_PROD/api/OfferRequestApi/';
	const post = async (path, value) => {
		const response = await fetch(api + path, {
			method:'POST',credentials:'omit',headers:{
				Accept:'application/json, text/plain, */*',
				'Content-Type':'application/json; charset=utf-8',
				Language:'en',UserSessionId:JSON.stringify(expected.sessionId)
			},body:JSON.stringify(value)
		});
		if (!response.ok) throw new Error('request');
		return response.json();
	};
	const offerRequest = {
		offerkind:'4',startStationCode:expected.originId,
		innerStationsCodes:expected.legs.slice(0,-1).map(leg => leg.destinationId),
		endStationCode:expected.destinationId,modalities:[100],
		passangers:[{passengerCount:1,passengerId:0,customerTypeKey:'44',customerDiscountsKeys:[]}],
		isOneWayTicket:true,isTravelEndTime:false,isSupplementaryTicketsOnly:false,
		hasHungaryPass:false,travelStartDate:expected.firstDeparture,
		travelReturnDate:expected.travelReturnDate,selectedServices:[50],
		selectedSearchServices:['BUDAPESTI_HELYI_KOZLEKEDESSEL'],eszkozSzamok:[],
		isOfDetailedSearch:false,isFromTimeTable:false
	};
	const [stationData, customerData, serviceData, offerData] = await Promise.all([
		post('GetStationList',{}),
		post('GetCustomersAndDiscounts',{offerKind:'InternationalTicket'}),
		post('GetServicesAndSearchServices',{offerKind:'InternationalTicket'}),
		post('GetOfferRequest',offerRequest)
	]);
	const object = value => value && typeof value === 'object' && !Array.isArray(value);
	const text = value => typeof value === 'string' ? value.trim() : '';
	const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
	const train = value => text(value).toLowerCase().replace(/[^a-z0-9]/g,'');
	const moneyMatches = value => object(value) &&
		number(value.amountInDefaultCurrency) === expected.checkoutHuf &&
		Math.abs(number(value.amount) - expected.nativeEur) <= 0.005;
	const routeMatches = route => {
		if (!object(route) || route.orderDisabled !== false || route.pricingFailed !== false ||
			text(route.departure && route.departure.time) !== expected.firstDeparture ||
			text(route.arrival && route.arrival.time) !== expected.lastArrival ||
			!text(route.serializedOfferData) || !object(route.details) ||
			!Array.isArray(route.details.routes) || route.details.routes.length === 0 ||
			!Array.isArray(route.details.tickets)) return false;
		const fullRoute = route.details.routes;
		if (text(fullRoute[0] && fullRoute[0].startStation && fullRoute[0].startStation.code) !== expected.originId ||
			text(fullRoute[fullRoute.length-1] && fullRoute[fullRoute.length-1].destionationStation &&
				fullRoute[fullRoute.length-1].destionationStation.code) !== expected.destinationId ||
			fullRoute.some((part,index) => index > 0 &&
				text(fullRoute[index-1].destionationStation && fullRoute[index-1].destionationStation.code) !==
				text(part.startStation && part.startStation.code))) return false;
		const railRoute = fullRoute.filter(part => object(part) && object(part.trainDetails) &&
			object(part.trainDetails.trainKind) && text(part.trainDetails.trainId));
		if (railRoute.length !== expected.legs.length || !railRoute.every((part,index) => {
			const leg = expected.legs[index];
			const details = object(part) && object(part.trainDetails) ? part.trainDetails : null;
			return details && leg &&
				text(part.departure && part.departure.time) === leg.departure &&
				text(part.arrival && part.arrival.time) === leg.arrival &&
				train(details.trainKind && details.trainKind.sortName) === train(leg.trainCategory) &&
				text(details.trainNumber) === leg.trainNumber && text(details.trainId);
		})) return false;
		const fare = route.details.tickets.filter(ticket => object(ticket) &&
			text(ticket.offerId) === expected.fareId && ticket.placeReservationNeeded === false &&
			moneyMatches(ticket.discountedGrossPrice));
		const second = Array.isArray(route.travelClasses) ? route.travelClasses.filter(item =>
			object(item) && text(item.name) === '2' && moneyMatches(item.price)) : [];
		return fare.length === 1 && text(fare[0].name) === expected.fareName && second.length === 1;
	};
	const matchingRoutes = Array.isArray(offerData.route) ? offerData.route.filter(routeMatches) : [];
	if (matchingRoutes.length !== 1) throw new Error('route');
	const selectedRoute = matchingRoutes[0];
	const stations = Array.isArray(stationData.stations) ? stationData.stations : [];
	const station = code => {
		const matches = stations.filter(item => object(item) && text(item.code) === code &&
			item.isAlias === false && item.canUseForOfferRequest === true);
		if (matches.length !== 1) throw new Error('station');
		return matches[0];
	};
	const customerTypes = Array.isArray(customerData.customerTypes) ? customerData.customerTypes : [];
	const customers = customerTypes.filter(item => object(item) && text(item.key) === '44');
	const services = Array.isArray(serviceData.services) ? serviceData.services.filter(item =>
		object(item) && item.code === 50 && text(item.classCode) === '2') : [];
	const searchServices = Array.isArray(serviceData.searchServices) ? serviceData.searchServices.filter(item =>
		object(item) && text(item.value) === 'BUDAPESTI_HELYI_KOZLEKEDESSEL') : [];
	if (customers.length !== 1 || services.length !== 1 || searchServices.length !== 1) throw new Error('party');
	const uuid = crypto.randomUUID();
	const passenger = {bornDate:'',discounts:[],handleParameter:'I',isNew:true,key:'44',
		customerType:customers[0],customeryTypeKey:'',temporaryId:uuid,passengerId:0};
	const trainDetails = selectedRoute.details.routes.filter(route => object(route) &&
		object(route.trainDetails) && object(route.trainDetails.trainKind) && text(route.trainDetails.trainId))
		.map(route => route.trainDetails);
	if (trainDetails.length !== expected.legs.length) throw new Error('train');
	const currentItem = {additionalData:{isReturnPurchase:false,searchData:{stations:{
		startStation:station(expected.originId),
		innerStations:expected.legs.slice(0,-1).map(leg => station(leg.destinationId)),
		endStation:station(expected.destinationId)
	},passengers:[passenger],ticketPassengers:[passenger],travelTime:{isReturnTicket:false,
		travelStartDate:expected.firstDeparture,originalTravelStartDate:expected.firstDeparture,
		returnTravelDate:expected.travelReturnDate},selectedServices:[services[0]],
		selectedSearchServices:[searchServices[0]],markedModalities:[100],isInternationalSearch:true,
		isOneWayTicket:true,isTravelEndTime:false,isSupplementaryTicketsOnly:false,hasHungaryPass:false,
		isHungaryPass:false,isOfDetailedSearch:false,isFromTimeTable:false,
		isCurrentlyOnReturnPurchase:false},odautiEszkozSzamok:trainDetails.map(item => item.trainId),
		odautiEszkozok:trainDetails,odautiIndulasISO:expected.firstDeparture,selectedOdaUtiRoute:selectedRoute}};
	sessionStorage.setItem('currentItem',JSON.stringify(currentItem));
	sessionStorage.setItem('bahnsparerMavCheckout',JSON.stringify({token:expected.token,
		fareId:expected.fareId,checkoutHuf:expected.checkoutHuf,nativeEur:expected.nativeEur,stage:'seeded'}));
	location.replace('https://jegy.mav.hu/jegy/szeretne-helyetfoglalni?step=2&placeReservationNeeded=false');
`

const MAV_RESERVATION_BODY = `
	if (window.__bahnsparerMavStage === 'reservation') return;
	window.__bahnsparerMavStage = 'reservation';
	const readProof = () => { try { return JSON.parse(sessionStorage.getItem('bahnsparerMavCheckout')); }
		catch (_) { return null; } };
	const proof = readProof();
	if (!proof || proof.token !== expected.token || proof.fareId !== expected.fareId ||
		proof.checkoutHuf !== expected.checkoutHuf || proof.stage !== 'seeded') throw new Error('proof');
	const normalized = value => String(value || '').replace(/\\s+/g,' ').trim().toLowerCase();
	const started = Date.now();
	const wait = setInterval(() => {
		const body = normalized(document.body && document.body.innerText);
		const choices = Array.from(document.querySelectorAll('button')).filter(button =>
			normalized(button.innerText || button.textContent) === 'i do not want to buy reservation.');
		if (body.includes('seat reservation') && choices.length === 1) {
			clearInterval(wait);
			proof.stage = 'reservation-selected';
			sessionStorage.setItem('bahnsparerMavCheckout',JSON.stringify(proof));
			choices[0].click();
		} else if (Date.now() - started > 15000) {
			clearInterval(wait); fail('MAV konnte die Sitzplatz-Auswahl nicht automatisch vorbereiten');
		}
	},100);
`

const MAV_OFFERS_BODY = `
	if (window.__bahnsparerMavStage === 'offers') return;
	window.__bahnsparerMavStage = 'offers';
	const readProof = () => { try { return JSON.parse(sessionStorage.getItem('bahnsparerMavCheckout')); }
		catch (_) { return null; } };
	const proof = readProof();
	if (!proof || proof.token !== expected.token || proof.fareId !== expected.fareId ||
		proof.checkoutHuf !== expected.checkoutHuf || proof.stage !== 'reservation-selected') throw new Error('proof');
	const normalized = value => String(value || '').replace(/\\s+/g,' ').trim().toLowerCase();
	const expectedPrice = 'price ' + expected.nativeEur + ' eur (' + expected.checkoutHuf + ' huf)';
	const started = Date.now();
	const wait = setInterval(() => {
		const body = normalized(document.body && document.body.innerText);
		if (body.includes('an error occurred while loading the offers')) {
			clearInterval(wait); fail('Der MAV-Preis ist abgelaufen und muss neu geprueft werden'); return;
		}
		const choices = Array.from(document.querySelectorAll('button[aria-label]')).filter(button => {
			const label = normalized(button.getAttribute('aria-label'));
			return label.includes('select the ') && label.includes('offer having second class') &&
				label.includes(expectedPrice);
		});
		if (body.includes('offers') && choices.length === 1) {
			clearInterval(wait);
			proof.stage = 'fare-selected';
			sessionStorage.setItem('bahnsparerMavCheckout',JSON.stringify(proof));
			choices[0].click();
		} else if (Date.now() - started > 20000) {
			clearInterval(wait); fail('MAV konnte den bestaetigten Tarif nicht automatisch auswaehlen');
		}
	},100);
`

const MAV_LOGIN_BODY = `
	if (window.__bahnsparerMavStage === 'login') return;
	window.__bahnsparerMavStage = 'login';
	let proof = null;
	try { proof = JSON.parse(sessionStorage.getItem('bahnsparerMavCheckout')); } catch (_) {}
	if (!proof || proof.token !== expected.token || proof.fareId !== expected.fareId ||
		proof.checkoutHuf !== expected.checkoutHuf || proof.stage !== 'fare-selected') throw new Error('proof');
	const normalized = value => String(value || '').replace(/\\s+/g,' ').trim().toLowerCase();
	const started = Date.now();
	const wait = setInterval(() => {
		const body = normalized(document.body && document.body.innerText);
		const emails = document.querySelectorAll('input[type="email"]');
		if (body.includes('log in') && body.includes('registration') &&
			body.includes('continue without signing in') && body.includes('e-mail address again') &&
			body.includes('privacy policy') && body.includes('terms of use') &&
			body.includes('continue as a guest') && emails.length >= 1) {
			clearInterval(wait);
			window.mobileApp.postMessage({detail:{kind:'bahnsparer-seller-ready',providerId:'mav'}});
		} else if (Date.now() - started > 15000) {
			clearInterval(wait); fail('MAV konnte den vorbereiteten Checkout nicht bestaetigen');
		}
	},100);
`

const exactMavPage = (rawUrl: string): 'entry' | 'reservation' | 'offers' | 'login' | null => {
	let url: URL
	try {
		url = new URL(rawUrl)
	} catch {
		return null
	}
	if (url.protocol !== 'https:' || url.origin !== MAV_WEB_ORIGIN || url.hash) return null
	if (url.pathname === '/' && !url.search) return 'entry'
	if (url.pathname === MAV_RESERVATION_PATH && url.searchParams.size === 2 &&
		url.searchParams.get('step') === '2' && url.searchParams.get('placeReservationNeeded') === 'false') {
		return 'reservation'
	}
	if (url.pathname === MAV_OFFERS_PATH && url.searchParams.size === 1 &&
		url.searchParams.get('step') === '5') return 'offers'
	if (url.pathname === MAV_LOGIN_PATH && url.searchParams.size === 2 &&
		url.searchParams.get('ticketPurchaseInProgress') === 'true' &&
		url.searchParams.get('redirect') === '/jegy/ajanlatok?step=5') return 'login'
	return null
}

const handoffMatchesState = (
	handoff: MavCheckoutHandoff,
	state: AutomatedSellerCheckoutState,
): boolean =>
	state.providerId === MAV_SELLER_ID && state.handoffToken !== undefined &&
	state.originId === handoff.originId && state.destinationId === handoff.destinationId &&
	state.isoDay === handoff.isoDay && state.travelClass === 'second' &&
	state.fareId === handoff.fareId && state.fareName === handoff.fareName &&
	state.legs.length === handoff.legs.length && state.legs.every((leg, index) => {
		const expected = handoff.legs[index]
		return Boolean(expected && leg.originId === expected.originId &&
			leg.destinationId === expected.destinationId && leg.departure === expected.departure &&
			leg.arrival === expected.arrival &&
			normalizedTrain(leg.trainCategory) === normalizedTrain(expected.trainCategory) &&
			leg.trainNumber === expected.trainNumber)
	})

/** Trusted local M\u00c1V flow. It reveals only a prepared official checkout after every proof agrees. */
export const createMavSellerCheckoutFlow = (store: MavCheckoutHandoffStore): SellerCheckoutFlow => {
	const claimed = new Map<string, MavCheckoutHandoff>()
	const claim = (state: AutomatedSellerCheckoutState): MavCheckoutHandoff | null => {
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
		providerId: MAV_SELLER_ID,
		title: 'M\u00c1V',
		persistWebViewData: true,
		entryUrl: () => MAV_ENTRY_URL,
		allowsUrl: url => exactMavPage(url) !== null,
		scriptFor: (url, state) => {
			const page = exactMavPage(url)
			const handoff = claim(state)
			if (!page || !handoff || !state.handoffToken) {
				return sellerCheckoutErrorScript(MAV_SELLER_ID, 'MAV-Buchungsdaten sind abgelaufen')
			}
			if (page === 'entry') return pageScript(handoff, state.handoffToken, MAV_BOOTSTRAP_BODY)
			if (page === 'reservation') return pageScript(handoff, state.handoffToken, MAV_RESERVATION_BODY)
			if (page === 'offers') return pageScript(handoff, state.handoffToken, MAV_OFFERS_BODY)
			return pageScript(handoff, state.handoffToken, MAV_LOGIN_BODY)
		},
		isReadyUrl: url => exactMavPage(url) === 'login',
		finish: state => {
			if (!state.handoffToken) return
			claimed.delete(state.handoffToken)
			store.discard(state.handoffToken)
		},
	}
}
