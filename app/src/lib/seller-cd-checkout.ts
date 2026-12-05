import type { PluginListenerHandle } from '@capacitor/core'
import {
	createAutomatedSellerBookingLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutBrowserClient, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import { sellerStationsMatch } from './seller-match.js'
import { CD_SELLER_ID } from './seller-cd.js'
import type {
	CdExactBookingContext, CdExactBookingResolver, CdFareEvidence, CdFareEvidenceContext,
	CdFareEvidenceResolver, CdSellerRoute, CdSellerStation,
} from './seller-cd-types.js'
import type { SellerFareInclusion, SellerOperatorIdentity } from './seller-quotes.js'

const CD_ORIGIN = 'https://www.cd.cz'
const CD_BASE_PATH = '/en/spojeni-a-jizdenka/'
const CD_ENTRY_URL = `${CD_ORIGIN}${CD_BASE_PATH}`
const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_ENTRIES = 8
const DEFAULT_QUOTE_TIMEOUT_MS = 45_000
const HANDOFF_TOKEN = /^[a-f0-9]{64}$/
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const FARE_ID = /^cd-[1-9]\d{0,3}-[1-9]\d{0,3}-\d{1,3}$/
const SAFE_TEXT = /^[^<>\u0000-\u001f]{1,180}$/
const ISO_INSTANT =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/
const CD_EMPTY_CART_COUNTERS = [
	'0', '0items0czk', '00items0czk',
	'0,0items0czk', '0,00items0czk', '0.0items0czk', '0.00items0czk',
] as const

interface CdWebLeg {
	originId: string
	destinationId: string
	originKey: number
	destinationKey: number
	originNames: readonly string[]
	destinationNames: readonly string[]
	departure: string
	arrival: string
	departureDate: string
	arrivalDate: string
	departureTime: string
	arrivalTime: string
	trainCategory: string
	trainNumber: string
}

interface CdWebInput {
	originId: string
	destinationId: string
	originSearchListId: number
	destinationSearchListId: number
	originSearchName: string
	destinationSearchName: string
	isoDay: string
	departureDate: string
	departureTime: string
	priceHellers: number
	legs: readonly CdWebLeg[]
}

interface CdFareProof {
	fareId: string
	fareName: string
	priceHellers: number
	validityDays: number
	trainBinding: 'bound' | 'unbound'
	refund: 'permitted-free' | 'permitted-with-fee'
	exchange: 'permitted-free' | 'not-permitted'
	localTransit: 'not-included'
}

interface CdSelectionProof {
	fareId: string
	fareName: string
	priceHellers: number
	seatReservation: SellerFareInclusion
	operatorNames: readonly string[]
	legs: readonly CdWebLeg[]
}

/** Sanitized quote proof retained only until the traveller opens checkout. */
export interface CdSellerCheckoutHandoff extends CdWebInput {
	fare: CdFareEvidence
}

export interface CdSellerCheckoutStore {
	put (handoff: CdSellerCheckoutHandoff): string | null
	take (token: string): CdSellerCheckoutHandoff | null
	discard (token: string): void
}

export interface CdSellerCheckoutStoreOptions {
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	ttlMs?: number
	maxEntries?: number
}

export interface CdWebFareEvidenceResolverOptions {
	client: SellerCheckoutBrowserClient
	timeoutMs?: number
	randomBytes?: (length: number) => Uint8Array
	onDiagnostic?: (diagnostic: CdFareEvidenceDiagnostic) => void
}

export interface CdFareEvidenceDiagnostic {
	phase:
		| 'input-accepted' | 'input-rejected' | 'random-rejected'
		| 'listeners-ready' | 'browser-opening' | 'browser-opened' | 'setup-failed'
		| 'page-rejected' | 'script-failed' | 'browser-closed' | 'quote-error'
		| 'fare-proof-rejected' | 'selection-rejected' | 'success' | 'timeout'
	reason?: CdWebInputRejection
}

type CdWebInputRejection =
	| 'station-id' | 'first-leg' | 'departure' | 'leg-count' | 'class' | 'day' | 'price'
	| 'leg-mode' | 'leg-station' | 'leg-station-id' | 'station-key' | 'leg-time'
	| 'train-category' | 'train-number' | 'endpoints'

type CdWebInputCheck =
	| { input: CdWebInput, rejection: null }
	| { input: null, rejection: CdWebInputRejection }

interface StoredHandoff {
	expiresAt: number
	handoff: CdSellerCheckoutHandoff
}

type CdPage = 'entry' | 'transition' | 'list' | 'fare' | 'journey'

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

const integer = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

const providerId = (station: CdSellerStation): string | null => {
	const value = station.identity.identifiers.find(identifier => identifier.startsWith(`${CD_SELLER_ID}:`))
		?.slice(`${CD_SELLER_ID}:`.length).trim()
	return value && /^\d{7}$/.test(value) ? value : null
}

const localParts = (instant: string): { date: string, time: string } | null => {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(instant)
	if (!match || !ISO_INSTANT.test(instant)) return null
	return {
		date: `${Number(match[3])}.${Number(match[2])}.${match[1]}`,
		time: `${match[4]}:${match[5]}`,
	}
}

const routeStations = (route: CdSellerRoute): readonly CdSellerStation[] =>
	[route.origin, route.destination, ...route.stations]

const stationFor = (
	route: CdSellerRoute,
	identity: CdFareEvidenceContext['request']['origin'] | null,
): CdSellerStation | null => {
	if (!identity) return null
	const matching = routeStations(route).filter(station => sellerStationsMatch(station.identity, identity))
	return matching.length === 1 ? matching[0] ?? null : null
}

const webSearchName = (station: CdSellerStation): string => {
	if (station.webSearchName) return station.webSearchName
	const id = providerId(station)
	return id?.startsWith('80') ? `${station.searchName}; Germany` : station.searchName
}

const webInputCheck = (context: CdFareEvidenceContext): CdWebInputCheck => {
	const request = context.request
	const originId = providerId(context.route.origin)
	const destinationId = providerId(context.route.destination)
	const first = request.itinerary.legs[0]
	const departure = first?.departure && localParts(first.departure)
	if (!originId || !destinationId) return { input: null, rejection: 'station-id' }
	if (!first) return { input: null, rejection: 'first-leg' }
	if (!departure) return { input: null, rejection: 'departure' }
	if (request.itinerary.legs.length !== 1) return { input: null, rejection: 'leg-count' }
	if (request.travelClass !== 'second') return { input: null, rejection: 'class' }
	if (request.isoDay !== first.departure?.slice(0, 10)) return { input: null, rejection: 'day' }
	if (!Number.isSafeInteger(context.priceHellers) || context.priceHellers <= 0) {
		return { input: null, rejection: 'price' }
	}

	const legs: CdWebLeg[] = []
	for (const leg of request.itinerary.legs) {
		const origin = stationFor(context.route, leg.origin)
		const destination = stationFor(context.route, leg.destination)
		const legOriginId = origin && providerId(origin)
		const legDestinationId = destination && providerId(destination)
		const legDeparture = leg.departure && localParts(leg.departure)
		const legArrival = leg.arrival && localParts(leg.arrival)
		if (leg.mode !== 'rail') return { input: null, rejection: 'leg-mode' }
		if (!origin || !destination) return { input: null, rejection: 'leg-station' }
		if (!legOriginId || !legDestinationId) return { input: null, rejection: 'leg-station-id' }
		if (origin.stationKeys.length !== 1 || destination.stationKeys.length !== 1) {
			return { input: null, rejection: 'station-key' }
		}
		if (!legDeparture || !legArrival || !leg.departure || !leg.arrival) {
			return { input: null, rejection: 'leg-time' }
		}
		if (!leg.trainCategory || !SAFE_TEXT.test(leg.trainCategory)) {
			return { input: null, rejection: 'train-category' }
		}
		if (!leg.trainNumber || !SAFE_TEXT.test(leg.trainNumber)) {
			return { input: null, rejection: 'train-number' }
		}
		legs.push({
			originId: legOriginId,
			destinationId: legDestinationId,
			originKey: origin.stationKeys[0] as number,
			destinationKey: destination.stationKeys[0] as number,
			originNames: [...origin.stationNames],
			destinationNames: [...destination.stationNames],
			departure: leg.departure,
			arrival: leg.arrival,
			departureDate: legDeparture.date,
			arrivalDate: legArrival.date,
			departureTime: legDeparture.time,
			arrivalTime: legArrival.time,
			trainCategory: leg.trainCategory,
			trainNumber: leg.trainNumber,
		})
	}
	if (legs[0]?.originId !== originId || legs.at(-1)?.destinationId !== destinationId) {
		return { input: null, rejection: 'endpoints' }
	}
	return { input: {
		originId,
		destinationId,
		originSearchListId: context.route.origin.searchListId,
		destinationSearchListId: context.route.destination.searchListId,
		originSearchName: webSearchName(context.route.origin),
		destinationSearchName: webSearchName(context.route.destination),
		isoDay: request.isoDay,
		departureDate: departure.date,
		departureTime: departure.time,
		priceHellers: context.priceHellers,
		legs,
	}, rejection: null }
}

const webInput = (context: CdFareEvidenceContext): CdWebInput | null => webInputCheck(context).input

const sameLeg = (left: CdWebLeg, right: CdWebLeg): boolean =>
	left.originId === right.originId && left.destinationId === right.destinationId &&
	left.originKey === right.originKey && left.destinationKey === right.destinationKey &&
	left.departure === right.departure && left.arrival === right.arrival &&
	left.departureDate === right.departureDate && left.arrivalDate === right.arrivalDate &&
	left.departureTime === right.departureTime && left.arrivalTime === right.arrivalTime &&
	left.trainCategory.toLowerCase().replace(/[^a-z0-9]/g, '') ===
		right.trainCategory.toLowerCase().replace(/[^a-z0-9]/g, '') &&
	left.trainNumber === right.trainNumber

const rawLeg = (value: unknown): CdWebLeg | null => {
	const leg = objectValue(value)
	const originId = stringValue(leg?.originId)
	const destinationId = stringValue(leg?.destinationId)
	const originKey = integer(leg?.originKey)
	const destinationKey = integer(leg?.destinationKey)
	const departure = stringValue(leg?.departure)
	const arrival = stringValue(leg?.arrival)
	const departureDate = stringValue(leg?.departureDate)
	const arrivalDate = stringValue(leg?.arrivalDate)
	const departureTime = stringValue(leg?.departureTime)
	const arrivalTime = stringValue(leg?.arrivalTime)
	const trainCategory = stringValue(leg?.trainCategory)
	const trainNumber = stringValue(leg?.trainNumber)
	const originNames = Array.isArray(leg?.originNames) ? leg.originNames.filter(value => typeof value === 'string') : []
	const destinationNames = Array.isArray(leg?.destinationNames)
		? leg.destinationNames.filter(value => typeof value === 'string') : []
	if (!originId || !destinationId || !/^\d{7}$/.test(originId) || !/^\d{7}$/.test(destinationId) ||
		!originKey || !destinationKey || !departure || !arrival || !ISO_INSTANT.test(departure) ||
		!ISO_INSTANT.test(arrival) || !departureDate || !/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(departureDate) ||
		!arrivalDate || !/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(arrivalDate) ||
		!departureTime || !/^\d{2}:\d{2}$/.test(departureTime) ||
		!arrivalTime || !/^\d{2}:\d{2}$/.test(arrivalTime) ||
		!trainCategory || !SAFE_TEXT.test(trainCategory) || !trainNumber || !SAFE_TEXT.test(trainNumber) ||
		originNames.length === 0 || destinationNames.length === 0 ||
		originNames.some(name => !SAFE_TEXT.test(name)) || destinationNames.some(name => !SAFE_TEXT.test(name))) return null
	return {
		originId, destinationId, originKey, destinationKey, originNames, destinationNames,
		departure, arrival, departureDate, arrivalDate, departureTime, arrivalTime,
		trainCategory, trainNumber,
	}
}

const fareProofFrom = (value: unknown, expected: CdWebInput): CdFareProof | null => {
	const proof = objectValue(value)
	const fareId = stringValue(proof?.fareId)
	const fareName = stringValue(proof?.fareName)
	const priceHellers = integer(proof?.priceHellers)
	const validityDays = integer(proof?.validityDays)
	const firstMinute = fareName === 'First Minute Europe' && proof?.trainBinding === 'bound' &&
		proof?.refund === 'permitted-with-fee' && proof?.exchange === 'not-permitted'
	const international = fareName === 'International' && proof?.trainBinding === 'unbound' &&
		proof?.refund === 'permitted-free' && proof?.exchange === 'permitted-free'
	if (!fareId || !FARE_ID.test(fareId) || (!firstMinute && !international) ||
		priceHellers !== expected.priceHellers || !validityDays || validityDays > 7 ||
		proof?.localTransit !== 'not-included') return null
	return fareName === 'International' ? {
		fareId, fareName, priceHellers, validityDays,
		trainBinding: 'unbound', refund: 'permitted-free', exchange: 'permitted-free',
		localTransit: 'not-included',
	} : {
		fareId, fareName, priceHellers, validityDays,
		trainBinding: 'bound', refund: 'permitted-with-fee', exchange: 'not-permitted',
		localTransit: 'not-included',
	}
}

const operator = (name: string): SellerOperatorIdentity | null => {
	if (name === 'Deutsche Bahn AG') return { id: 'db-fernverkehr', name: 'DB Fernverkehr' }
	if (name === '\u010cesk\u00e9 dr\u00e1hy, a.s.') return { id: 'cd', name: '\u010cesk\u00e9 dr\u00e1hy' }
	if (name === '\u00d6BB Personenverkehr') return { id: 'oebb', name: '\u00d6BB Personenverkehr' }
	return null
}

const selectionProofFrom = (
	value: unknown,
	expected: CdWebInput,
	fare: CdFareProof,
): CdSelectionProof | null => {
	const proof = objectValue(value)
	const fareId = stringValue(proof?.fareId)
	const fareName = stringValue(proof?.fareName)
	const priceHellers = integer(proof?.priceHellers)
	const seatReservation = proof?.seatReservation
	const operatorNames = Array.isArray(proof?.operatorNames)
		? proof.operatorNames.filter(value => typeof value === 'string') : []
	const supportedOperatorNames = operatorNames.filter(name => operator(name) !== null)
	const supportedOperatorIds = supportedOperatorNames.map(name => operator(name)?.id)
	const legs = Array.isArray(proof?.legs) ? proof.legs.map(rawLeg) : []
	if ((fareId !== null && fareId !== fare.fareId) || fareName !== fare.fareName ||
		priceHellers !== expected.priceHellers ||
		(seatReservation !== 'included' && seatReservation !== 'not-included') ||
		operatorNames.length < 1 || operatorNames.length > 8 || new Set(operatorNames).size !== operatorNames.length ||
		operatorNames.some(name => !SAFE_TEXT.test(name)) || supportedOperatorNames.length < 1 ||
		new Set(supportedOperatorIds).size !== supportedOperatorIds.length ||
		legs.some(leg => leg === null) ||
		legs.length !== expected.legs.length ||
		!legs.every((leg, index) => leg !== null && sameLeg(leg, expected.legs[index] as CdWebLeg))) return null
	return {
		fareId: fare.fareId, fareName, priceHellers, seatReservation,
		operatorNames: supportedOperatorNames, legs: legs as CdWebLeg[],
	}
}

const evidenceFrom = (
	fare: CdFareProof,
	selection: CdSelectionProof,
): CdFareEvidence | null => {
	const operators = selection.operatorNames.map(operator)
	if (operators.some(value => value === null)) return null
	return {
		fareId: fare.fareId,
		fareName: fare.fareName,
		terms: {
			trainBinding: fare.trainBinding,
			validity: { kind: 'period', days: fare.validityDays },
			refund: fare.refund,
			exchange: fare.exchange,
			seatReservation: selection.seatReservation,
			localTransit: fare.localTransit,
		},
		requiredFees: 'none',
		requiredAddOns: 'none',
		operators: operators as SellerOperatorIdentity[],
	}
}

const defaultRandomBytes = (length: number): Uint8Array => {
	const bytes = new Uint8Array(length)
	globalThis.crypto.getRandomValues(bytes)
	return bytes
}

const hexToken = (bytes: Uint8Array): string =>
	Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

/** Bounded one-use state; cookies, CSRF values and CD session GUIDs are never retained. */
export const createCdSellerCheckoutStore = ({
	now = Date.now,
	randomBytes = defaultRandomBytes,
	ttlMs = DEFAULT_TTL_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
}: CdSellerCheckoutStoreOptions = {}): CdSellerCheckoutStore => {
	if (!Number.isFinite(ttlMs) || ttlMs < 1_000 || ttlMs > 15 * 60_000 ||
		!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 32) {
		throw new Error('Invalid CD seller checkout store bounds')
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

const handoffFrom = (context: CdExactBookingContext): CdSellerCheckoutHandoff | null => {
	const input = webInput(context)
	const fare = context.fare
	const firstMinute = fare.fareName === 'First Minute Europe' &&
		fare.terms.trainBinding === 'bound' && fare.terms.refund === 'permitted-with-fee' &&
		fare.terms.exchange === 'not-permitted'
	const international = fare.fareName === 'International' &&
		fare.terms.trainBinding === 'unbound' && fare.terms.refund === 'permitted-free' &&
		fare.terms.exchange === 'permitted-free'
	if (!input || !FARE_ID.test(fare.fareId) || (!firstMinute && !international) ||
		fare.terms.validity.kind !== 'period' ||
		fare.terms.validity.days < 1 || fare.terms.validity.days > 7 ||
		(fare.terms.seatReservation !== 'included' && fare.terms.seatReservation !== 'not-included') ||
		fare.terms.localTransit !== 'not-included' || fare.requiredFees !== 'none' ||
		fare.requiredAddOns !== 'none' || fare.operators.length < 1 || fare.operators.length > 8 ||
		new Set(fare.operators.map(value => value.id)).size !== fare.operators.length ||
		fare.operators.some(value => !['cd', 'db-fernverkehr', 'oebb'].includes(value.id))) return null
	return { ...input, fare }
}

/** Turn an exact web-proven CD fare into a short-lived automatic checkout. */
export const createCdAutomatedBookingResolver = (
	store: CdSellerCheckoutStore,
): CdExactBookingResolver => async context => {
	const handoff = handoffFrom(context)
	if (!handoff) return null
	const token = store.put(handoff)
	if (!token) return null
	const link = createAutomatedSellerBookingLink(
		CD_SELLER_ID, context.request, handoff.fare.fareId, handoff.fare.fareName, token,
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

/** Whether a CD cart counter names exactly zero items and zero CZK after whitespace normalization only. */
export const cdCartCounterIsEmpty = (value: string): boolean => {
	const compact = value.toLowerCase().replace(/[\s\u00a0\u202f]+/g, '')
	return (CD_EMPTY_CART_COUNTERS as readonly string[]).includes(compact)
}

const PAGE_HELPERS = `
	const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
	const text=value=>typeof value==='string'?value.trim():'';
	const integer=value=>Number.isSafeInteger(value)?value:null;
	const normalized=value=>String(value||'').toLowerCase().replace(/[^a-z0-9]/g,'');
		const assignedModel=marker=>{
			const sources=Array.from(document.scripts).map(script=>script.textContent||'')
				.filter(source=>source.includes('var model = ')&&source.includes(marker));
			if(sources.length!==1)throw new Error('model-source');
			const source=sources[0];const end=source.indexOf(marker);
			const start=source.lastIndexOf('var model = ',end);
			if(start<0||end<0)throw new Error('model-shape');
			const tail=source.slice(start+12,end);let first=0;
			while(first<tail.length&&/\s/.test(tail[first]))first++;
			const opening=tail[first];const closing=opening==='{'?'}':opening==='['?']':null;
			if(!closing)throw new Error('model-open');
			let depth=0;let quoted=false;let escaped=false;let stop=-1;
			for(let index=first;index<tail.length;index++){
				const char=tail[index];
				if(quoted){if(escaped)escaped=false;else if(char==='\\\\')escaped=true;else if(char==='"')quoted=false;continue;}
				if(char==='"'){quoted=true;continue;}
				if(char===opening)depth++;else if(char===closing){depth--;if(depth===0){stop=index+1;break;}}
			}
			if(stop<0||quoted||depth!==0)throw new Error('model-balance');
			const model=JSON.parse(tail.slice(first,stop));if(!object(model))throw new Error('model');return model;
		};
	const sameLeg=(train,leg)=>object(train)&&integer(train.fromSR70)===leg.originKey&&
		integer(train.toSr70)===leg.destinationKey&&text(train.depDate)===leg.departureDate&&
		text(train.arrDate)===leg.arrivalDate&&text(train.depTime)===leg.departureTime&&
		text(train.arrTime)===leg.arrivalTime&&text(train.trainNum)===leg.trainNumber&&
		normalized(train.trainTypeAndNum).startsWith(normalized(leg.trainCategory+leg.trainNumber));
	const exactConnection=(model)=>{
		const list=Array.isArray(model&&model.list)?model.list:[];
		const matches=list.filter(connection=>object(connection)&&Number.isInteger(connection.id)&&
			Array.isArray(connection.trains)&&connection.trains.length===expected.legs.length&&
			connection.trains.every((train,index)=>sameLeg(train,expected.legs[index])));
		if(matches.length!==1)throw new Error('connection');return matches[0];
	};
`

const entryBody = `
	if(window.__bahnsparerCdSellerStage==='entry')return;
	window.__bahnsparerCdSellerStage='entry';
	const token=document.querySelector('input[name="__RequestVerificationToken"]')?.value;
	if(!token)throw new Error('token');
	const request={ttCombination:25,formType:1,isReturnOnly:false,isLoggedUser:false,
		stations:{from:{listID:expected.originSearchListId,name:expected.originSearchName,errorName:'From'},
			to:{listID:expected.destinationSearchListId,name:expected.destinationSearchName,errorName:'To'},vias:[]},
		services:{bike:false,children:false,wheelChair:false,refreshment:false,carTrain:false,
			silentComp:false,ladiesComp:false,powerSupply:false,wiFi:false,beds:false,serviceClass:'Class2'},
		dateTime:{isReturn:false,date:expected.departureDate,time:expected.departureTime,isDeparture:true},
		params:{onlyDirectConnections:true,onlyConnWithoutRes:false,useBed:'NoLimit',deltaPMax:'-1',
			maxChanges:'0',minChangeTime:'-1',maxChangeTime:'240',onlyCD:false,onlyCDPartners:false,
			cdNonCom:true,trainTypes:[],historyTrain:true,psgOwnTicket:false,addServiceReservation:false,
			addServiceDog:false,addServiceBike:false,addServiceSMS:false,showParams:false},
		passengers:{passengers:[{id:1,typeID:5,count:1,age:-1,ageState:0,cardIDs:null,
			isFavourite:false,isPredefined:true,isSelected:true,nickname:'',phone:null,cardTypeID:0,
			fullname:null,cardNumber:null,birthdate:null,avatar:null,image:null,companyName:null,
			order:1,isDefault:false}]},corporateEdit:{visible:false,discount:-1,ic:'',sap:0,
			company:'',sideBuy:null,specialTrains:null,paymentInternal:false,internalPaymentData:null},
		motoEdit:{visible:false,selectedType:0,czsOnly:false}};
	const response=await fetch('${CD_ENTRY_URL}',{method:'POST',credentials:'include',headers:{
		Accept:'application/json, text/javascript, */*; q=0.01','Content-Type':'application/json; charset=UTF-8',
		'X-Requested-With':'XMLHttpRequest','X-RequestToken-CD':token},body:JSON.stringify(request)});
	if(!response.ok)throw new Error('search');const result=await response.json();
	if(!${GUID.toString()}.test(text(result&&result.guid)))throw new Error('guid');
	location.assign('${CD_ENTRY_URL}spojeni-tam/'+result.guid);
`

const listBody = `
	if(window.__bahnsparerCdSellerStage==='list')return;
	window.__bahnsparerCdSellerStage='list';
	const model=assignedModel('var isBackNavigation');
	if(!${GUID.toString()}.test(text(model.guid))||!location.pathname.endsWith('/'+model.guid))
		throw new Error('guid');
	const connection=exactConnection(model);const started=Date.now();let seenAt=0;
	const wait=setInterval(()=>{
		try{
			const card=document.getElementById('os-simple'+connection.id)?.closest('article');
			const buttons=card?Array.from(card.querySelectorAll('button')).filter(button=>
				(button.getAttribute('data-bind')||'').includes('buyButtonClick')&&
				normalized(button.innerText||button.textContent).startsWith(
					normalized(String(expected.priceHellers/100)+' CZK buy'))):[];
			const resources=performance.getEntriesByType('resource').map(entry=>String(entry.name||''));
			const priceLoaded=resources.some(url=>url.includes('/GetConnListPrice/'));
			const priceStored=resources.some(url=>url.includes('/StoreConnListPrice/'));
			if(buttons.length>0&&buttons.length<=2&&priceLoaded&&priceStored){
				if(!seenAt)seenAt=Date.now();
				if(Date.now()-seenAt>=1200){clearInterval(wait);buttons[0].click();}
			}else if(buttons.length>2||Date.now()-started>20000){
				clearInterval(wait);fail('CD konnte den bestaetigten Verbindungspreis nicht auswaehlen');
			}
		}catch(_){clearInterval(wait);fail('CD konnte die exakte Verbindung nicht auswaehlen');}
	},100);
`

const fareBody = `
	if(window.__bahnsparerCdSellerStage==='fare')return;
	window.__bahnsparerCdSellerStage='fare';
	const model=assignedModel('new PriceSelection(model)');
	if(!${GUID.toString()}.test(text(model.guid))||!location.pathname.endsWith('/'+model.guid)||
		!Array.isArray(model.offers))throw new Error('fare-model');
	const fareId=offer=>'cd-'+offer.offerType+'-'+offer.type+'-'+offer.index;
	const parseName=offer=>{
		if(!Array.isArray(offer.priceDataRows)||offer.priceDataRows.length!==1)return '';
		const match=/^1x (.+) ticket, 2nd class, 1 person$/.exec(text(offer.priceDataRows[0]));
		return match?match[1]:'';
	};
	const offers=model.offers.filter(offer=>object(offer)&&integer(offer.price)===expected.priceHellers&&
		integer(offer.index)!==null&&integer(offer.offerType)!==null&&integer(offer.type)!==null&&
		text(offer.headSimple)==='2nd class ticket'&&parseName(offer));
	if(offers.length!==1)throw new Error('fare');const offer=offers[0];
	const selected={fareId:fareId(offer),fareName:parseName(offer),priceHellers:offer.price};
	if(expected.fare&&(selected.fareId!==expected.fare.fareId||selected.fareName!==expected.fare.fareName))
		throw new Error('fare-changed');
	const conditionResponse=await fetch('${CD_ENTRY_URL}PriceSelectionDocumentConditions/?offerIndex='+
		encodeURIComponent(String(offer.index)),{credentials:'include',headers:{Accept:'application/json'}});
	if(!conditionResponse.ok)throw new Error('conditions');const rows=await conditionResponse.json();
	if(!Array.isArray(rows)||rows.length!==1||!object(rows[0])||integer(rows[0].priceHal)!==expected.priceHellers||
		!text(rows[0].itemTitle).startsWith('1x '+selected.fareName+' ticket, 2nd class, 1 person')||
		!Array.isArray(rows[0].documentConditions))throw new Error('conditions-shape');
	const conditions=rows[0].documentConditions.map(text).filter(Boolean);
	const validity=/^Validity: from 00:00 on ([0-9]{1,2})[.]([0-9]{1,2})[.]([0-9]{4}) until 24:00 on ([0-9]{1,2})[.]([0-9]{1,2})[.]([0-9]{4})$/
		.exec(text(rows[0].itemValidity));
	if(!validity)throw new Error('validity');
	const from=Date.UTC(Number(validity[3]),Number(validity[2])-1,Number(validity[1]));
	const to=Date.UTC(Number(validity[6]),Number(validity[5])-1,Number(validity[4]));
	const validityDays=(to-from)/86400000+1;
	const combined=conditions.join(' | ');
	const bound=conditions.includes('Can only be used on a particular train')&&expected.legs.every(leg=>
		normalized(combined).includes(normalized(leg.trainCategory+leg.trainNumber)));
	const freeReturnAndExchange=conditions.some(value=>
		/returned or exchanged without a service charge/i.test(value));
	const refund=freeReturnAndExchange?'permitted-free':
		conditions.some(value=>/^Can be returned .* for a fee of EUR [0-9]+/i.test(value))
			?'permitted-with-fee':null;
	const exchange=freeReturnAndExchange?'permitted-free':
		conditions.some(value=>/returned or exchanged .* for a fee/i.test(value))
			?'permitted-with-fee':selected.fareName==='First Minute Europe'&&refund?'not-permitted':null;
	const interruption=conditions.includes('It is possible interrupt the journey at any time');
	const trainBinding=bound?'bound':interruption&&freeReturnAndExchange?'unbound':null;
	const firstMinute=selected.fareName==='First Minute Europe'&&trainBinding==='bound'&&
		refund==='permitted-with-fee'&&exchange==='not-permitted';
	const international=selected.fareName==='International'&&trainBinding==='unbound'&&
		refund==='permitted-free'&&exchange==='permitted-free';
	if((!firstMinute&&!international)||!Number.isInteger(validityDays)||validityDays<1||validityDays>7)
		throw new Error('terms');
	const proof={...selected,validityDays,trainBinding,refund,
		exchange,localTransit:'not-included'};
	if(mode==='quote')send('bahnsparer-cd-fare-proof',{proof});
	const cards=Array.from(document.querySelectorAll('.ticket-options__ticket')).filter(card=>{
		const rect=card.getBoundingClientRect();const style=getComputedStyle(card);
		if(card.getClientRects().length===0||rect.width<=0||rect.height<=0||
			style.display==='none'||style.visibility==='hidden')return false;
		const value=normalized(card.innerText||card.textContent);
		return value.includes(normalized('1x '+selected.fareName+' ticket, 2nd class, 1 person'))&&
			value.includes(normalized(String(expected.priceHellers/100)+' CZK'));
	});
	if(cards.length!==1)throw new Error('fare-card');
	const buttons=Array.from(cards[0].querySelectorAll('button')).filter(button=>
		(button.getAttribute('data-bind')||'').includes('selectAction')&&
		normalized(button.innerText||button.textContent)==='select');
	if(buttons.length!==1||buttons[0].disabled)throw new Error('fare-button');
	setTimeout(()=>buttons[0].click(),75);
`

const journeyBody = `
	if(window.__bahnsparerCdSellerStage==='journey')return;
	let model=null;const modelDeadline=Date.now()+15000;
	while(!model){try{model=assignedModel('mainForm = new AddServices.AddServicesForm');}
		catch(error){if(error&&error.message==='model-source'&&Date.now()<modelDeadline){
			await new Promise(resolve=>setTimeout(resolve,100));continue;}throw error;}}
	if(window.__bahnsparerCdSellerStage==='journey')return;
	if(!${GUID.toString()}.test(text(model.guid))||!location.pathname.endsWith('/'+model.guid)||
		model.onlyReservation!==false||!object(model.tickets)||model.tickets.isPartialRoute!==false||
		integer(model.tickets.price)!==expected.priceHellers||!Array.isArray(model.tickets.tickets)||
		model.tickets.tickets.length!==1||!object(model.connList))throw new Error('journey-model');
	const ticket=model.tickets.tickets[0];
	const title=text(ticket.title);const titleMatch=/^1x (.+) ticket, 2nd class, 1 person$/.exec(title);
	if(!titleMatch||expected.fare&&titleMatch[1]!==expected.fare.fareName||
		!Array.isArray(model.connList.list)||model.connList.list.length!==1)throw new Error('ticket');
	const connection=exactConnection(model.connList);
	if(!Array.isArray(ticket.obligatoryTrains))throw new Error('binding');
	const boundFare=expected.fare&&expected.fare.trainBinding==='bound';
	const unboundFare=expected.fare&&expected.fare.trainBinding==='unbound';
	const bindingMatches=boundFare&&ticket.obligatoryTrains.length===expected.legs.length&&
		ticket.obligatoryTrains.every((train,index)=>object(train)&&
			text(train.obligatoryTrainId)===expected.legs[index].trainNumber&&
			normalized(train.obligatoryTrain).startsWith(normalized(
				expected.legs[index].trainCategory+expected.legs[index].trainNumber)))||
		unboundFare&&ticket.obligatoryTrains.length===0;
	if(!bindingMatches)throw new Error('binding');
	const reservations=object(model.serviceReservation)&&Array.isArray(model.serviceReservation.trainsThere)
		?model.serviceReservation.trainsThere:[];
	if(reservations.length!==expected.legs.length||!reservations.every((item,index)=>object(item)&&
		expected.legs[index].originNames.includes(text(item.from))&&
		expected.legs[index].destinationNames.includes(text(item.to))&&
		text(item.departure)===expected.legs[index].departureTime&&
		text(item.arrival)===expected.legs[index].arrivalTime&&
		normalized(item.train).startsWith(normalized(
			expected.legs[index].trainCategory+expected.legs[index].trainNumber))&&
		integer(item.price)===0&&integer(item.passengersCount)===1))throw new Error('reservation');
	const included=reservations.every(item=>item.reservationTypeID===2&&item.hasPriceOffer===true);
	const omitted=reservations.every(item=>item.reservationTypeID===0);
	if(!included&&!omitted)throw new Error('reservation-term');
	const operatorNames=Array.from(new Set((Array.isArray(connection.remarks)?connection.remarks:[])
		.flatMap(value=>text(value).split(/<br[^>]*>/i)).map(value=>{
			const stop=value.indexOf(' (');return (stop>=0?value.slice(0,stop):value).trim();
		}).filter(Boolean)));
		if(operatorNames.length<1||operatorNames.length>8||new Set(operatorNames).size!==operatorNames.length||
			!operatorNames.some(name=>['Deutsche Bahn AG','\u010cesk\u00e9 dr\u00e1hy, a.s.','\u00d6BB Personenverkehr'].includes(name)))
			throw new Error('operators');
		const cartButtons=Array.from(document.querySelectorAll('button')).filter(button=>
			normalized(button.innerText||button.textContent)===
			normalized('Shopping cart for '+String(expected.priceHellers/100)+' CZK'));
		const cartLinks=Array.from(document.querySelectorAll('a[href*="/en/eshop/kosik/"]'));
		const cartCounters=cartLinks.map(link=>String(link.innerText||link.textContent||'').toLowerCase()
			.replace(/[\\s\\u00a0\\u202f]+/g,'')).filter(Boolean);
		const emptyCartCounters=${scriptJson(CD_EMPTY_CART_COUNTERS)};
		const emptyCart=cartLinks.length>=1&&cartLinks.length<=8&&cartCounters.length>=1&&
			cartCounters.every(value=>emptyCartCounters.includes(value));
	if(cartButtons.length!==1||!emptyCart)throw new Error('cart-boundary');
	const fareName=titleMatch[1];
	const fareId=expected.fare?expected.fare.fareId:expected.verifiedFareId;
	const proof={fareId,fareName,priceHellers:expected.priceHellers,
		seatReservation:included?'included':'not-included',operatorNames,legs:expected.legs};
	if(window.__bahnsparerCdSellerStage==='journey')return;
	window.__bahnsparerCdSellerStage='journey';
	if(mode==='quote')send('bahnsparer-cd-selection-ready',{proof});
	else window.mobileApp.postMessage({detail:{kind:'bahnsparer-seller-ready',providerId:'${CD_SELLER_ID}'}});
`

const pageScript = (
	input: CdWebInput,
	page: CdPage,
	mode: 'quote' | 'checkout',
	requestId: string | null,
	fare: CdFareEvidence | CdFareProof | null,
): string => {
	const body = page === 'entry' ? entryBody : page === 'list' ? listBody :
		page === 'fare' ? fareBody : journeyBody
	const normalizedFare = fare ? {
		fareId: fare.fareId,
		fareName: fare.fareName,
		trainBinding: 'terms' in fare ? fare.terms.trainBinding : fare.trainBinding,
	} : null
	const expected = {
		...input,
		...(normalizedFare ? { fare: normalizedFare } : {}),
		...(page === 'journey' && !fare ? { verifiedFareId: null } : {}),
	}
	return `void (async () => {
	const expected=${scriptJson(expected)};const mode=${scriptJson(mode)};
	const expectedPage=${scriptJson(page)};const path=location.pathname;
	const actualPage=path==='${CD_BASE_PATH}'?'entry':path.startsWith('${CD_BASE_PATH}spojeni-tam/')?'list':
		path.startsWith('${CD_BASE_PATH}volba-ceny/')?'fare':path.startsWith('${CD_BASE_PATH}cesta/')?'journey':
		path.startsWith('${CD_BASE_PATH}')&&${GUID.toString()}.test(path.slice('${CD_BASE_PATH}'.length))?
			'transition':null;
	if(actualPage!==expectedPage)return;
	const requestId=${scriptJson(requestId)};
	const send=(kind,detail={})=>window.mobileApp.postMessage({detail:{kind,
		providerId:'${CD_SELLER_ID}',requestId,...detail}});
	const fail=message=>mode==='quote'?send('bahnsparer-cd-quote-error',{message}):
		window.mobileApp.postMessage({detail:{kind:'bahnsparer-seller-error',
			providerId:'${CD_SELLER_ID}',message}});
	try { ${PAGE_HELPERS}${body} } catch (error) {
		const reason=String(error&&error.message||'unknown').replace(/[^a-z0-9-]/gi,'').slice(0,40);
		fail('CD konnte die exakte Buchung nicht vorbereiten ['+reason+']');
	}
})();`
}

const exactCdPage = (rawUrl: string): CdPage | null => {
	let url: URL
	try {
		url = new URL(rawUrl)
	} catch {
		return null
	}
	if (url.protocol !== 'https:' || url.origin !== CD_ORIGIN || url.username || url.password ||
		url.port || url.search || url.hash) return null
	if (url.pathname === CD_BASE_PATH) return 'entry'
	if (url.pathname.startsWith(CD_BASE_PATH) && GUID.test(url.pathname.slice(CD_BASE_PATH.length))) {
		return 'transition'
	}
	for (const [prefix, page] of [
		[`${CD_BASE_PATH}spojeni-tam/`, 'list'],
		[`${CD_BASE_PATH}volba-ceny/`, 'fare'],
		[`${CD_BASE_PATH}cesta/`, 'journey'],
	] as const) {
		if (url.pathname.startsWith(prefix) && GUID.test(url.pathname.slice(prefix.length))) return page
	}
	return null
}

/** Resolve fare identity and conditions in an isolated official CD session, then close it. */
export const createCdWebFareEvidenceResolver = ({
	client,
	timeoutMs = DEFAULT_QUOTE_TIMEOUT_MS,
	randomBytes = defaultRandomBytes,
	onDiagnostic,
}: CdWebFareEvidenceResolverOptions): CdFareEvidenceResolver => async context => {
	const diagnose = (diagnostic: CdFareEvidenceDiagnostic): void => {
		try { onDiagnostic?.(diagnostic) } catch { /* Diagnostics never affect quoting. */ }
	}
	const checked = webInputCheck(context)
	if (!checked.input) {
		diagnose({ phase: 'input-rejected', reason: checked.rejection })
		return null
	}
	const input = checked.input
	diagnose({ phase: 'input-accepted' })
	if (!Number.isFinite(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 120_000) return null
	let requestId: string
	try {
		requestId = hexToken(randomBytes(16))
	} catch {
		diagnose({ phase: 'random-rejected' })
		return null
	}
	if (!/^[a-f0-9]{32}$/.test(requestId)) {
		diagnose({ phase: 'random-rejected' })
		return null
	}

	let activeId: string | null = null
	let lastUrl = CD_ENTRY_URL
	let settled = false
	let timer: ReturnType<typeof setTimeout> | null = null
	let fareProof: CdFareProof | null = null
	const queuedUrls: Array<{ id?: string, url: string }> = []
	const queuedLoads: Array<{ id?: string, url?: string }> = []
	const handles: PluginListenerHandle[] = []
	const cleanup = async (): Promise<void> => {
		if (timer !== null) clearTimeout(timer)
		await Promise.all(handles.map(handle => handle.remove()))
	}
	let resolveResult!: (value: CdFareEvidence | null) => void
	const resultPromise = new Promise<CdFareEvidence | null>(resolve => {
		resolveResult = resolve
	})
	const finish = async (result: CdFareEvidence | null): Promise<void> => {
		if (settled) return
		settled = true
		await cleanup()
		if (activeId) await client.close({ id: activeId }).catch(() => undefined)
		resolveResult(result)
	}
	const inject = async (): Promise<void> => {
		if (!activeId || settled) return
		const page = exactCdPage(lastUrl)
		if (!page) {
			diagnose({ phase: 'page-rejected' })
			await finish(null)
			return
		}
		if (page === 'transition') return
		const code = pageScript(input, page, 'quote', requestId, fareProof)
		await client.executeScript({ id: activeId, code })
	}
	try {
		handles.push(await client.addListener('urlChangeEvent', event => {
				if (activeId === null) { queuedUrls.push(event); return }
				if (activeId !== null && event.id !== undefined && event.id !== activeId) return
				lastUrl = event.url
				if (!exactCdPage(event.url)) void finish(null)
			}))
			handles.push(await client.addListener('browserPageLoaded', event => {
				if (activeId === null) { queuedLoads.push(event); return }
				if (event.id !== undefined && event.id !== activeId) return
				if (event.url) lastUrl = event.url
				void inject().catch(() => {
					diagnose({ phase: 'script-failed' })
					return finish(null)
				})
			}))
			handles.push(await client.addListener('closeEvent', event => {
				if (activeId !== null && event.id !== undefined && event.id !== activeId) return
				diagnose({ phase: 'browser-closed' })
				void finish(null)
			}))
			handles.push(await client.addListener('messageFromWebview', event => {
				if (activeId === null || (event.id !== undefined && event.id !== activeId) || settled) return
				const detail = event.detail
				if (detail?.providerId !== CD_SELLER_ID || detail.requestId !== requestId) return
				if (detail.kind === 'bahnsparer-cd-quote-error') {
					diagnose({ phase: 'quote-error' })
					void finish(null)
					return
				}
				if (detail.kind === 'bahnsparer-cd-fare-proof') {
					fareProof = fareProofFrom(detail.proof, input)
					if (!fareProof) {
						diagnose({ phase: 'fare-proof-rejected' })
						void finish(null)
					}
					return
				}
				if (detail.kind !== 'bahnsparer-cd-selection-ready' || !fareProof) return
				const selection = selectionProofFrom(detail.proof, input, fareProof)
				diagnose({ phase: selection ? 'success' : 'selection-rejected' })
				void finish(selection ? evidenceFrom(fareProof, selection) : null)
			}))

			diagnose({ phase: 'listeners-ready' })
			diagnose({ phase: 'browser-opening' })
			const opened = await client.openWebView({
				url: CD_ENTRY_URL,
				hidden: true,
				persistWebViewData: true,
				openBlankTargetInWebView: true,
			})
			activeId = opened.id
			diagnose({ phase: 'browser-opened' })
			for (const event of queuedUrls.splice(0)) {
				if (event.id !== undefined && event.id !== activeId) continue
				lastUrl = event.url
				if (!exactCdPage(event.url)) await finish(null)
			}
			for (const event of queuedLoads.splice(0)) {
				if (event.id !== undefined && event.id !== activeId) continue
				if (event.url) lastUrl = event.url
				await inject()
			}
			timer = setTimeout(() => {
				diagnose({ phase: 'timeout' })
				void finish(null)
			}, timeoutMs)
	} catch {
		diagnose({ phase: 'setup-failed' })
		await finish(null)
	}
	return resultPromise
}

const stateMatchesHandoff = (
	handoff: CdSellerCheckoutHandoff,
	state: AutomatedSellerCheckoutState,
): boolean => {
	if (state.providerId !== CD_SELLER_ID || !state.handoffToken ||
		state.originId !== handoff.originId || state.destinationId !== handoff.destinationId ||
		state.isoDay !== handoff.isoDay || state.travelClass !== 'second' ||
		state.fareId !== handoff.fare.fareId || state.fareName !== handoff.fare.fareName ||
		state.legs.length !== handoff.legs.length) return false
	return state.legs.every((leg, index) => {
		const expected = handoff.legs[index]
		return Boolean(expected && leg.originId === expected.originId &&
			leg.destinationId === expected.destinationId && leg.departure === expected.departure &&
			leg.arrival === expected.arrival && leg.trainNumber === expected.trainNumber &&
			leg.trainCategory.toLowerCase().replace(/[^a-z0-9]/g, '') ===
				expected.trainCategory.toLowerCase().replace(/[^a-z0-9]/g, ''))
	})
}

/** Trusted CD flow that selects the exact route and fare, then stops before the cart. */
export const createCdSellerCheckoutFlow = (store: CdSellerCheckoutStore): SellerCheckoutFlow => {
	const claimed = new Map<string, CdSellerCheckoutHandoff>()
	const claim = (state: AutomatedSellerCheckoutState): CdSellerCheckoutHandoff | null => {
		const token = state.handoffToken
		if (!token) return null
		const existing = claimed.get(token)
		if (existing) return stateMatchesHandoff(existing, state) ? existing : null
		const handoff = store.take(token)
		if (!handoff || !stateMatchesHandoff(handoff, state)) return null
		claimed.set(token, handoff)
		return handoff
	}
	return {
		providerId: CD_SELLER_ID,
		title: '\u010cD',
		persistWebViewData: true,
		entryUrl: () => CD_ENTRY_URL,
		allowsUrl: url => exactCdPage(url) !== null,
		scriptFor: (url, state) => {
			const page = exactCdPage(url)
			const handoff = claim(state)
			if (!page || !handoff) {
				return sellerCheckoutErrorScript(CD_SELLER_ID, 'CD-Buchungsdaten sind abgelaufen')
			}
			if (page === 'transition') return null
			return pageScript(handoff, page, 'checkout', null, handoff.fare)
		},
		isReadyUrl: url => exactCdPage(url) === 'journey',
		finish: state => {
			if (!state.handoffToken) return
			claimed.delete(state.handoffToken)
			store.discard(state.handoffToken)
		},
	}
}
