import {
	createAutomatedSellerBookingLink, type AutomatedSellerCheckoutState,
} from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import {
	TRENITALIA_SELLER_ID, type TrenitaliaCookieJar, type TrenitaliaExactBookingContext,
	type TrenitaliaExactBookingLink, type TrenitaliaExactBookingResolver,
} from './seller-trenitalia.js'

const TRENITALIA_ORIGIN = 'https://www.lefrecce.it'
const TRENITALIA_WEB_PATH = '/Channels.Website.WEB/'
const TRENITALIA_ENTRY_URL = `${TRENITALIA_ORIGIN}${TRENITALIA_WEB_PATH}?cid=app&lang=en`
const TRENITALIA_BFF_PATH = '/Channels.Website.BFF.WEB/website/'
const DEFAULT_TTL_MS = 5 * 60_000
const DEFAULT_MAX_ENTRIES = 8
const PROVIDER_STATION_ID = /^\d{9,12}$/
const SAFE_LINK_TEXT = /^[A-Za-z0-9._:@+ -]{1,180}$/
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const SEARCH_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000$/
const SOLUTION_ID = /^x[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface TrenitaliaCheckoutLegProof {
	originId: string
	destinationId: string
	originName: string
	destinationName: string
	departure: string
	arrival: string
	trainCategory: string
	trainNumber: string
}

/** Sanitized proof retained only until an exact Trenitalia checkout is opened. */
export interface TrenitaliaCheckoutHandoff {
	originId: string
	destinationId: string
	originName: string
	destinationName: string
	isoDay: string
	departureTime: string
	fareId: string
	linkFareName: string
	fareName: string
	serviceName: string
	totalEur: number
	legs: readonly TrenitaliaCheckoutLegProof[]
}

export interface TrenitaliaCheckoutHandoffStore {
	put (handoff: TrenitaliaCheckoutHandoff): string | null
	take (token: string): TrenitaliaCheckoutHandoff | null
	discard (token: string): void
}

export interface TrenitaliaCheckoutHandoffStoreOptions {
	now?: () => number
	randomBytes?: (length: number) => Uint8Array
	ttlMs?: number
	maxEntries?: number
}

interface StoredHandoff {
	expiresAt: number
	handoff: TrenitaliaCheckoutHandoff
}

const providerId = (identifiers: readonly string[]): string | null => {
	const prefix = `${TRENITALIA_SELLER_ID}:`
	const found = identifiers.find(identifier => identifier.startsWith(prefix))?.slice(prefix.length).trim()
	return found && PROVIDER_STATION_ID.test(found) ? found : null
}

const boundedText = (value: string, maximum = 180): string | null => {
	const trimmed = value.trim()
	return trimmed && trimmed.length <= maximum ? trimmed : null
}

const normalizedTrain = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '')

const normalizedStation = (value: string): string => value.toLowerCase()
	.replace(/\u00e4/g, 'ae').replace(/\u00f6/g, 'oe').replace(/\u00fc/g, 'ue').replace(/\u00df/g, 'ss')
	.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '')

const sameInstant = (left: string, right: string): boolean =>
	left.slice(0, 19) === right.slice(0, 19) && Date.parse(left) === Date.parse(right)

const safeLinkFareName = (value: string): string => {
	const ascii = value.normalize('NFKD').replace(/[^\x20-\x7E]/g, '').replace(/\s+/g, ' ').trim()
	return SAFE_LINK_TEXT.test(ascii) ? ascii : 'Verified Trenitalia fare'
}

const fareFingerprint = (context: TrenitaliaExactBookingContext): string => {
	const value = [
		context.fare.name,
		context.fare.serviceName,
		context.fare.amount.toFixed(2),
		...context.trains.flatMap(train => [train.category, train.number, train.departure, train.arrival]),
	].join('|')
	let hash = 0x811c9dc5
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index)
		hash = Math.imul(hash, 0x01000193) >>> 0
	}
	return `ti-${hash.toString(16).padStart(8, '0')}-${Math.round(context.fare.amount * 100)}`
}

const supportedFareTerms = (context: TrenitaliaExactBookingContext): boolean => {
	const terms = context.fare.terms
	return terms.trainBinding === 'bound' && terms.validity.kind === 'itinerary' &&
		terms.exchange === 'not-permitted' &&
		(terms.refund === 'not-permitted' || terms.refund === 'permitted-free') &&
		terms.seatReservation === 'included' && terms.localTransit === 'not-included'
}

const checkoutHandoff = (context: TrenitaliaExactBookingContext): TrenitaliaCheckoutHandoff | null => {
	const request = context.request
	const originId = providerId(request.origin.identifiers)
	const destinationId = providerId(request.destination.identifiers)
	const originName = boundedText(context.origin.name)
	const destinationName = boundedText(context.destination.name)
	const fareName = boundedText(context.fare.name)
	const serviceName = boundedText(context.fare.serviceName)
	if (!originId || !destinationId || Number(originId) !== context.origin.id ||
		Number(destinationId) !== context.destination.id || !originName || !destinationName ||
		!fareName || !serviceName || !/^2/.test(serviceName) ||
		!Number.isFinite(context.fare.amount) || context.fare.amount <= 0 || context.fare.amount > 10_000 ||
		context.fare.currency !== 'EUR' || context.fare.seatReservationIncluded !== true ||
		!supportedFareTerms(context) || !SEARCH_TIME.test(context.departureTime) ||
		request.travelClass !== 'second' || request.bikeCarriage || request.travellers.length !== 1 ||
		!/^\d{4}-\d{2}-\d{2}$/.test(request.isoDay)) return null
	const traveller = request.travellers[0]
	if (!traveller || traveller.type !== 'ERWACHSENER' || traveller.bahncard !== null ||
		traveller.deutschlandTicket === true ||
		(traveller.age !== undefined && (!Number.isInteger(traveller.age) ||
			traveller.age < 27 || traveller.age > 64))) return null

	const requestLegs = request.itinerary.legs
	if (requestLegs.length === 0 || requestLegs.length > 12 ||
		requestLegs.length !== context.trains.length || requestLegs.some(leg => leg.mode !== 'rail')) return null
	const legs: TrenitaliaCheckoutLegProof[] = []
	for (let index = 0; index < requestLegs.length; index += 1) {
		const leg = requestLegs[index]
		const train = context.trains[index]
		const legOriginId = leg?.origin && providerId(leg.origin.identifiers)
		const legDestinationId = leg?.destination && providerId(leg.destination.identifiers)
		const legOriginName = train && boundedText(train.originName)
		const legDestinationName = train && boundedText(train.destinationName)
		const category = train && boundedText(train.category)
		const number = train && boundedText(train.number)
		if (!leg || !train || !legOriginId || !legDestinationId || !legOriginName ||
			!legDestinationName || !category || !number || !leg.departure || !leg.arrival ||
			!ISO_INSTANT.test(leg.departure) || !ISO_INSTANT.test(leg.arrival) ||
			!sameInstant(train.departure, leg.departure) || !sameInstant(train.arrival, leg.arrival) ||
			normalizedTrain(train.category) !== normalizedTrain(leg.trainCategory ?? '') ||
			train.number !== leg.trainNumber) return null
		legs.push({
			originId: legOriginId,
			destinationId: legDestinationId,
			originName: legOriginName,
			destinationName: legDestinationName,
			departure: leg.departure,
			arrival: leg.arrival,
			trainCategory: category,
			trainNumber: number,
		})
	}
	if (legs[0]?.originId !== originId || legs.at(-1)?.destinationId !== destinationId ||
		normalizedStation(legs[0]?.originName ?? '') !== normalizedStation(originName) ||
		normalizedStation(legs.at(-1)?.destinationName ?? '') !== normalizedStation(destinationName) ||
		legs[0]?.departure.slice(0, 19) + '.000' !== context.departureTime ||
		legs[0]?.departure.slice(0, 10) !== request.isoDay ||
		legs.some((leg, index) => index > 0 &&
			(legs[index - 1]?.destinationId !== leg.originId ||
				normalizedStation(legs[index - 1]?.destinationName ?? '') !==
					normalizedStation(leg.originName)))) return null

	const fareId = fareFingerprint(context)
	return {
		originId,
		destinationId,
		originName,
		destinationName,
		isoDay: request.isoDay,
		departureTime: context.departureTime,
		fareId,
		linkFareName: safeLinkFareName(fareName),
		fareName,
		serviceName,
		totalEur: Number(context.fare.amount.toFixed(2)),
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

/** Bounded one-use memory; no cookie, CSRF value or Trenitalia cart id enters a link. */
export const createTrenitaliaCheckoutHandoffStore = ({
	now = Date.now,
	randomBytes = defaultRandomBytes,
	ttlMs = DEFAULT_TTL_MS,
	maxEntries = DEFAULT_MAX_ENTRIES,
}: TrenitaliaCheckoutHandoffStoreOptions = {}): TrenitaliaCheckoutHandoffStore => {
	if (!Number.isFinite(ttlMs) || ttlMs < 1_000 || ttlMs > 15 * 60_000 ||
		!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 32) {
		throw new Error('Invalid Trenitalia checkout store bounds')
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

/** Serialize Trenitalia quote sessions when the platform transport owns one shared cookie jar. */
export const createSerializedTrenitaliaCookieJar = (): TrenitaliaCookieJar => {
	let tail: Promise<void> = Promise.resolve()
	return {
		async createSession () {
			let releaseLock = (): void => undefined
			const released = new Promise<void>(resolve => { releaseLock = resolve })
			const previous = tail
			tail = previous.then(() => released)
			await previous
			let closed = false
			return {
				async request (transport, request) {
					if (closed) throw new Error('Trenitalia cookie session is closed')
					let url: URL
					try {
						url = new URL(request.url)
					} catch {
						throw new Error('Invalid Trenitalia request URL')
					}
					if (url.origin !== TRENITALIA_ORIGIN || !url.pathname.startsWith(TRENITALIA_BFF_PATH) ||
						!['GET', 'POST', 'PUT', 'DELETE'].includes(request.method)) {
						throw new Error('Request outside the Trenitalia cookie session')
					}
					return transport(request)
				},
				async close () {
					if (closed) return
					closed = true
					releaseLock()
				},
			}
		},
	}
}

/** Convert one verified final quote into an expiring, one-click Trenitalia checkout. */
export const createTrenitaliaAutomatedBookingResolver = (
	store: TrenitaliaCheckoutHandoffStore,
): TrenitaliaExactBookingResolver => async (context): Promise<TrenitaliaExactBookingLink | null> => {
	const handoff = checkoutHandoff(context)
	if (!handoff) return null
	const token = store.put(handoff)
	if (!token) return null
	const link = createAutomatedSellerBookingLink(
		TRENITALIA_SELLER_ID, context.request, handoff.fareId, handoff.linkFareName, token,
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

const PAGE_HELPERS = `
	const object = value => value && typeof value === 'object' && !Array.isArray(value);
	const text = value => typeof value === 'string' ? value.trim() : '';
	const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
	const train = value => text(value).toLowerCase().replace(/[^a-z0-9]/g,'');
	const money = (value, final) => object(value) && (value.currency === '\u20ac' || value.currency === 'EUR') &&
		number(value.amount) !== null && value.amount > 0 && (!final || value.indicative === false)
			? Math.round(value.amount * 100) / 100 : null;
	const closeMoney = (left, right) => typeof left === 'number' && typeof right === 'number' &&
		Math.abs(left - right) <= 0.005;
	const uniqueNames = values => Array.from(new Set(values)).join(' + ');
	const selectedOffer = (grid, nodeId) => {
		if (!object(grid) || text(grid.id) !== nodeId || !Array.isArray(grid.services)) return null;
		const services = grid.services.filter(service => object(service) && service.id === grid.selectedServiceId);
		if (services.length !== 1 || !Array.isArray(services[0].offers)) return null;
		const offers = services[0].offers.filter(offer => object(offer) && offer.offerId === grid.selectedOfferId);
		if (offers.length !== 1) return null;
		const offer = offers[0];
		const serviceName = text(offer.serviceName) || text(services[0].name);
		return offer.status === 'SALEABLE' && offer.selecteable !== false && Number.isInteger(offer.offerId) &&
			Number.isInteger(offer.serviceId) && text(offer.name) && serviceName && /^2/.test(serviceName) &&
			money(offer.price, false) !== null
				? {offer,serviceName,offerId:offer.offerId,serviceId:offer.serviceId} : null;
	};
	const envelopeMatches = envelope => {
		const solution = object(envelope && envelope.solution) ? envelope.solution : null;
		const nodes = solution && Array.isArray(solution.nodes) ? solution.nodes : [];
		const trains = solution && Array.isArray(solution.trains) ? solution.trains : [];
		const grids = envelope && Array.isArray(envelope.grids) ? envelope.grids : [];
		if (!solution || solution.status !== 'SALEABLE' || !text(solution.id) ||
			text(solution.origin) !== expected.originName || text(solution.destination) !== expected.destinationName ||
			text(solution.departureTime) !== expected.legs[0].departure ||
			text(solution.arrivalTime) !== expected.legs[expected.legs.length-1].arrival ||
			nodes.length !== expected.legs.length || trains.length !== expected.legs.length ||
			grids.length !== expected.legs.length) return null;
		const selected = [];
		for (let index = 0; index < expected.legs.length; index += 1) {
			const leg = expected.legs[index];
			const node = nodes[index];
			const vehicle = trains[index];
			if (!leg || !object(node) || !object(vehicle) || text(node.origin) !== leg.originName ||
				text(node.destination) !== leg.destinationName || text(node.departureTime) !== leg.departure ||
				text(node.arrivalTime) !== leg.arrival || train(vehicle.acronym) !== train(leg.trainCategory) ||
				text(vehicle.name) !== leg.trainNumber) return null;
			const gridsForNode = grids.filter(grid => object(grid) && text(grid.id) === text(node.id));
			if (gridsForNode.length !== 1) return null;
			const choice = selectedOffer(gridsForNode[0], text(node.id));
			if (!choice) return null;
			selected.push(choice);
		}
		const total = selected.reduce((sum, choice) => sum + money(choice.offer.price, false), 0);
		if (!closeMoney(total, expected.totalEur) ||
			uniqueNames(selected.map(choice => text(choice.offer.name))) !== expected.fareName ||
			uniqueNames(selected.map(choice => choice.serviceName)) !== expected.serviceName) return null;
		return {envelope,solution,selected};
	};
	const finalCartMatches = (cart, reservation, solutionId, selected) => {
		if (!object(cart) || cart.status !== 'TICKETS_ONLY' || money(cart.totalPrice, true) === null ||
			!closeMoney(money(cart.totalPrice, true), expected.totalEur) || !Array.isArray(cart.solutionContainers)) return false;
		const containers = cart.solutionContainers.filter(item => object(item) && text(item.id) === solutionId);
		if (containers.length !== 1) return false;
		const container = containers[0];
		const summary = object(container.solutionSummary) ? container.solutionSummary : null;
		const nodes = Array.isArray(container.nodeSummaries) ? container.nodeSummaries : [];
		if (!summary || summary.originId !== Number(expected.originId) ||
			summary.destinationId !== Number(expected.destinationId) || summary.adults !== 1 ||
			summary.children !== 0 || text(summary.departureTime) !== expected.legs[0].departure ||
			text(summary.arrivalTime) !== expected.legs[expected.legs.length-1].arrival ||
			!closeMoney(money(summary.totalPrice, true), expected.totalEur) ||
			!closeMoney(money(container.totalPrice, true), expected.totalEur) || nodes.length !== expected.legs.length ||
			(object(container.otherServices) && Array.isArray(container.otherServices.additionalFees) &&
				container.otherServices.additionalFees.length > 0)) return false;
		let nodeTotal = 0;
		const fareNames = [];
		const serviceNames = [];
		for (let index = 0; index < nodes.length; index += 1) {
			const node = nodes[index];
			const leg = expected.legs[index];
			const view = object(node.nodeView) ? node.nodeView : null;
			const vehicle = view && object(view.train) ? view.train : null;
			const offers = Array.isArray(node.offerContainerSummaryViews)
				? node.offerContainerSummaryViews.flatMap(group => object(group) &&
					Array.isArray(group.offerSummaryViews) ? group.offerSummaryViews : []) : [];
			if (!view || !vehicle || !leg || text(view.origin) !== leg.originName ||
				text(view.destination) !== leg.destinationName || text(view.departureTime) !== leg.departure ||
				text(view.arrivalTime) !== leg.arrival || train(vehicle.acronym) !== train(leg.trainCategory) ||
				text(vehicle.name) !== leg.trainNumber || offers.length !== 1 || !object(offers[0])) return false;
			const offer = offers[0];
			const nodePrice = money(node.price, true);
			const offerPrice = money(offer.price, true);
			const expectedOffer = selected[index];
			if (nodePrice === null || offerPrice === null || !closeMoney(nodePrice, offerPrice) ||
				!expectedOffer || offer.serviceId !== expectedOffer.serviceId || offer.offerId !== expectedOffer.offerId ||
				!Array.isArray(offer.seatInfo) || offer.seatInfo.length === 0) return false;
			nodeTotal += nodePrice;
			fareNames.push(text(offer.offerName));
			serviceNames.push(text(offer.serviceName));
		}
		const reserved = object(reservation) && Array.isArray(reservation.solutions)
			? reservation.solutions.filter(item => object(item) && text(item.id) === solutionId) : [];
		return reserved.length === 1 && closeMoney(money(reserved[0].price, true), expected.totalEur) &&
			closeMoney(nodeTotal, expected.totalEur) && uniqueNames(fareNames) === expected.fareName &&
			uniqueNames(serviceNames) === expected.serviceName;
	};
`

const pageScript = (handoff: TrenitaliaCheckoutHandoff, token: string, body: string): string =>
	`void (async () => {
	const expected = ${scriptJson({ ...handoff, token })};
	const solutionIdPattern = ${SOLUTION_ID.toString()};
	const fail = message => window.mobileApp.postMessage({detail:{
		kind:'bahnsparer-seller-error',providerId:'trenitalia',message
	}});
	${PAGE_HELPERS}
	const existingProof = object(window.__bahnsparerTrenitaliaCheckout)
		? window.__bahnsparerTrenitaliaCheckout : null;
	let createdCartId = existingProof && text(existingProof.cartId);
	let csrfToken = text(localStorage.getItem('xsrf'));
	const cleanup = async () => {
		if (createdCartId && csrfToken) {
			await fetch('${TRENITALIA_ORIGIN}${TRENITALIA_BFF_PATH}cart/' + encodeURIComponent(createdCartId), {
				method:'DELETE',credentials:'include',headers:{Accept:'application/json',
					'Content-Type':'application/json','X-CSRF-Token':csrfToken}
			}).catch(() => undefined);
		}
		delete window.__bahnsparerTrenitaliaCheckout;
	};
	try { ${body} } catch (_) {
		await cleanup();
		fail('Trenitalia konnte die exakte Buchung nicht vorbereiten');
	}
})();`

const TRENITALIA_BOOTSTRAP_BODY = `
	if (window.__bahnsparerTrenitaliaStage === 'bootstrap') return;
	window.__bahnsparerTrenitaliaStage = 'bootstrap';
	const base = '${TRENITALIA_ORIGIN}${TRENITALIA_BFF_PATH}';
	const whitelistResponse = await fetch(base + 'whitelist/enabled', {
		method:'POST',credentials:'include',headers:{Accept:'application/json',
			'Content-Type':'application/json','X-Requested-With':'Fetch'},body:'{}'
	});
	if (!whitelistResponse.ok) throw new Error('whitelist');
	const whitelist = await whitelistResponse.json();
	csrfToken = text(whitelist && whitelist.token);
	if (!csrfToken) throw new Error('token');
	localStorage.setItem('xsrf',csrfToken);
	const headers = {Accept:'application/json','Content-Type':'application/json',
		'X-Requested-With':'Fetch','X-CSRF-Token':csrfToken};
	const searchResponse = await fetch(base + 'ticket/solutions', {
		method:'POST',credentials:'include',headers,body:JSON.stringify({
			departureLocationId:Number(expected.originId),arrivalLocationId:Number(expected.destinationId),
			departureTime:expected.departureTime,adults:1,children:0,
			criteria:{frecceOnly:false,regionalOnly:false,noChanges:false,
				order:'DEPARTURE_DATE',limit:10,offset:0},advancedSearchRequest:{bestFare:false}
		})
	});
	if (!searchResponse.ok) throw new Error('search');
	const search = await searchResponse.json();
	createdCartId = text(search && search.cartId);
	if (!createdCartId || !Array.isArray(search.solutions)) throw new Error('cart');
	const matches = search.solutions.map(envelopeMatches).filter(Boolean);
	if (matches.length !== 1) throw new Error('solution');
	const matched = matches[0];
	const solutionId = text(matched.solution.id);
	if (!solutionIdPattern.test(solutionId)) throw new Error('solution-id');
	const addResponse = await fetch(base + 'cart/' + encodeURIComponent(createdCartId) +
		'/add?solutionId=' + encodeURIComponent(solutionId), {
			method:'PUT',credentials:'include',headers,body:''
		});
	if (addResponse.status !== 200 && addResponse.status !== 204) throw new Error('add');
	const reservationResponse = await fetch(base + 'reservation/create?cartId=' +
		encodeURIComponent(createdCartId), {method:'POST',credentials:'include',headers,body:''});
	if (!reservationResponse.ok) throw new Error('reservation');
	const reservation = await reservationResponse.json();
	const cartResponse = await fetch(base + 'cart?cartId=' + encodeURIComponent(createdCartId) +
		'&currentSolutionId=' + encodeURIComponent(solutionId), {credentials:'include',headers});
	if (!cartResponse.ok) throw new Error('cart-final');
	const cart = await cartResponse.json();
	if (!finalCartMatches(cart,reservation,solutionId,matched.selected)) throw new Error('proof');
	const host = document.querySelector('[aurelia-app]');
	const root = host && host.aurelia && host.aurelia.root && host.aurelia.root.viewModel;
	if (!root || !root.store || typeof root.store.pipe !== 'function' || !root.router ||
		typeof root.router.navigateToRoute !== 'function') throw new Error('app');
	window.__bahnsparerTrenitaliaCheckout = {token:expected.token,fareId:expected.fareId,
		totalEur:expected.totalEur,cartId:createdCartId,solutionId,selected:matched.selected,
		stage:'prepared'};
	await root.store.pipe('updateSolutions',[matched.envelope]).pipe('updateCartId',createdCartId)
		.pipe('updateTicketType','biglietti').pipe('updateSearchLanguage','en')
		.pipe('update_getCartResponse',cart).dispatch();
	await root.router.navigateToRoute('travellers',{solutionId});
`

const TRENITALIA_TRAVELLERS_BODY = `
	if (window.__bahnsparerTrenitaliaStage === 'travellers') return;
	window.__bahnsparerTrenitaliaStage = 'travellers';
	const proof = object(window.__bahnsparerTrenitaliaCheckout)
		? window.__bahnsparerTrenitaliaCheckout : null;
	if (!proof || proof.token !== expected.token || proof.fareId !== expected.fareId ||
		!closeMoney(proof.totalEur,expected.totalEur) || proof.stage !== 'prepared' ||
		!solutionIdPattern.test(text(proof.solutionId)) || !Array.isArray(proof.selected)) {
		throw new Error('proof');
	}
	const started = Date.now();
	const wait = setInterval(() => {
		try {
			const host = document.querySelector('[aurelia-app]');
			const root = host && host.aurelia && host.aurelia.root && host.aurelia.root.viewModel;
			const state = root && root.store && root.store._state && root.store._state._value;
			const cart = state && state.getCartResponse;
			const containers = object(cart) && Array.isArray(cart.solutionContainers)
				? cart.solutionContainers.filter(item => object(item) && text(item.id) === proof.solutionId) : [];
			const emptyPassengerFields = ['param-10','param-11','param-20','contact-mail-conf']
				.map(id => document.getElementById(id)).filter(Boolean);
			if (state && object(cart) && state.cartId === proof.cartId && state.ticketType === 'biglietti' &&
				cart.status === 'TICKETS_ONLY' && closeMoney(money(cart.totalPrice,true),expected.totalEur) &&
				containers.length === 1 && emptyPassengerFields.length === 4 &&
				emptyPassengerFields.every(input => input.value === '')) {
				clearInterval(wait);
				window.mobileApp.postMessage({detail:{kind:'bahnsparer-seller-ready',providerId:'trenitalia'}});
			} else if (Date.now() - started > 20000) {
				clearInterval(wait);
				throw new Error('travellers');
			}
		} catch (_) {
			clearInterval(wait);
			void cleanup().finally(() => fail('Trenitalia konnte den vorbereiteten Checkout nicht bestaetigen'));
		}
	},100);
`

const exactTrenitaliaPage = (rawUrl: string): 'entry' | 'travellers' | null => {
	let url: URL
	try {
		url = new URL(rawUrl)
	} catch {
		return null
	}
	if (url.protocol !== 'https:' || url.origin !== TRENITALIA_ORIGIN ||
		url.pathname !== TRENITALIA_WEB_PATH || url.searchParams.size !== 2 ||
		url.searchParams.get('cid') !== 'app' || url.searchParams.get('lang') !== 'en') return null
	if (!url.hash) return 'entry'
	return /^#\/travellers\/x[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
		.test(url.hash) ? 'travellers' : null
}

const handoffMatchesState = (
	handoff: TrenitaliaCheckoutHandoff,
	state: AutomatedSellerCheckoutState,
): boolean =>
	state.providerId === TRENITALIA_SELLER_ID && state.handoffToken !== undefined &&
	state.originId === handoff.originId && state.destinationId === handoff.destinationId &&
	state.isoDay === handoff.isoDay && state.travelClass === 'second' &&
	state.fareId === handoff.fareId && state.fareName === handoff.linkFareName &&
	state.legs.length === handoff.legs.length && state.legs.every((leg, index) => {
		const expected = handoff.legs[index]
		return Boolean(expected && leg.originId === expected.originId &&
			leg.destinationId === expected.destinationId && leg.departure === expected.departure &&
			leg.arrival === expected.arrival &&
			normalizedTrain(leg.trainCategory) === normalizedTrain(expected.trainCategory) &&
			leg.trainNumber === expected.trainNumber)
	})

/** Trusted local flow that reveals Trenitalia only after a fresh exact final-cart proof. */
export const createTrenitaliaSellerCheckoutFlow = (
	store: TrenitaliaCheckoutHandoffStore,
): SellerCheckoutFlow => {
	const claimed = new Map<string, TrenitaliaCheckoutHandoff>()
	const claim = (state: AutomatedSellerCheckoutState): TrenitaliaCheckoutHandoff | null => {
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
		providerId: TRENITALIA_SELLER_ID,
		title: 'Trenitalia',
		entryUrl: () => TRENITALIA_ENTRY_URL,
		allowsUrl: url => exactTrenitaliaPage(url) !== null,
		scriptFor: (url, state) => {
			const page = exactTrenitaliaPage(url)
			const handoff = claim(state)
			if (!page || !handoff || !state.handoffToken) {
				return sellerCheckoutErrorScript(
					TRENITALIA_SELLER_ID, 'Trenitalia-Buchungsdaten sind abgelaufen',
				)
			}
			return pageScript(
				handoff,
				state.handoffToken,
				page === 'entry' ? TRENITALIA_BOOTSTRAP_BODY : TRENITALIA_TRAVELLERS_BODY,
			)
		},
		isReadyUrl: url => exactTrenitaliaPage(url) === 'travellers',
		finish: state => {
			if (!state.handoffToken) return
			claimed.delete(state.handoffToken)
			store.discard(state.handoffToken)
		},
	}
}
