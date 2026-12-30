// The trusted local scripts that prepare an exact Trenitalia checkout inside
// the official LeFrecce page, and the only page URLs they may run on.

import type { TrenitaliaCheckoutHandoff } from './seller-trenitalia-checkout.js'

export const TRENITALIA_ORIGIN = 'https://www.lefrecce.it'
export const TRENITALIA_WEB_PATH = '/Channels.Website.WEB/'
export const TRENITALIA_BFF_PATH = '/Channels.Website.BFF.WEB/website/'
const SOLUTION_ID = /^x[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const scriptJson = (value: unknown): string => JSON.stringify(value)
	.replaceAll('<', String.raw`\u003c`)
	.replaceAll('>', String.raw`\u003e`)
	.replaceAll('&', String.raw`\u0026`)
	.replaceAll('\u2028', String.raw`\u2028`)
	.replaceAll('\u2029', String.raw`\u2029`)

const PAGE_HELPERS = `
	const object = value => value && typeof value === 'object' && !Array.isArray(value);
	const text = value => typeof value === 'string' ? value.trim() : '';
	const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
	const train = value => text(value).toLowerCase().replace(/[^a-z0-9]/g,'');
	const normStation = value => text(value).toLowerCase()
		.replace(/\u00e4/g,'ae').replace(/\u00f6/g,'oe').replace(/\u00fc/g,'ue').replace(/\u00df/g,'ss')
		.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]/g,'');
	const sameStation = (left, right) => { const a = normStation(left); return a.length > 0 && a === normStation(right); };
	const sameInstant = (left, right) => {
		const a = text(left), b = text(right);
		return a.length >= 19 && a.slice(0,19) === b.slice(0,19) && Date.parse(a) === Date.parse(b);
	};
	const money = (value, final) => object(value) && (value.currency === '\u20ac' || value.currency === 'EUR') &&
		number(value.amount) !== null && value.amount > 0 && (!final || value.indicative === false)
			? Math.round(value.amount * 100) / 100 : null;
	const closeMoney = (left, right) => typeof left === 'number' && typeof right === 'number' &&
		Math.abs(left - right) <= 0.005;
	const uniqueNames = values => Array.from(new Set(values)).join(' + ');
	const matchingOffer = (grid, nodeId, expectedOffer) => {
		if (!object(grid) || text(grid.id) !== nodeId || !Array.isArray(grid.services) || !object(expectedOffer)) return null;
		const services = grid.services.filter(service => object(service) && service.id === expectedOffer.serviceId);
		if (services.length !== 1 || !Array.isArray(services[0].offers)) return null;
		const offers = services[0].offers.filter(offer => object(offer) && offer.offerId === expectedOffer.offerId);
		if (offers.length !== 1) return null;
		const offer = offers[0];
		const serviceName = text(offer.serviceName) || text(services[0].name);
		const offerPrice = money(offer.price, false);
		const defaultSelected = grid.selectedServiceId === expectedOffer.serviceId &&
			grid.selectedOfferId === expectedOffer.offerId;
		const offerKey = Array.isArray(offer.offerKeys) ? text(offer.offerKeys[0]) : '';
		if (offer.status !== 'SALEABLE' || offer.selecteable === false || !Number.isInteger(offer.offerId) ||
			!Number.isInteger(offer.serviceId) || text(offer.name) !== expectedOffer.offerName ||
			serviceName !== expectedOffer.serviceName || !closeMoney(offerPrice, expectedOffer.amountEur)) return null;
		if (!defaultSelected && !offerKey) return null;
		return {
			offer, serviceName, offerId: offer.offerId, serviceId: offer.serviceId,
			offerKey, defaultSelected, seatReservationIncluded: expectedOffer.seatReservationIncluded === true
		};
	};
	const envelopeMatches = envelope => {
		const solution = object(envelope && envelope.solution) ? envelope.solution : null;
		const nodes = solution && Array.isArray(solution.nodes) ? solution.nodes : [];
		const trains = solution && Array.isArray(solution.trains) ? solution.trains : [];
		const grids = envelope && Array.isArray(envelope.grids) ? envelope.grids : [];
		if (!solution || solution.status !== 'SALEABLE' || !text(solution.id) ||
			!sameStation(solution.origin, expected.originName) || !sameStation(solution.destination, expected.destinationName) ||
			!sameInstant(solution.departureTime, expected.legs[0].departure) ||
			!sameInstant(solution.arrivalTime, expected.legs[expected.legs.length-1].arrival) ||
			nodes.length !== expected.legs.length || trains.length !== expected.legs.length ||
			grids.length !== expected.legs.length || expected.selectedOffers.length !== expected.legs.length) return null;
		const selected = [];
		for (let index = 0; index < expected.legs.length; index += 1) {
			const leg = expected.legs[index];
			const node = nodes[index];
			const vehicle = trains[index];
			const expectedOffer = expected.selectedOffers[index];
			if (!leg || !object(node) || !object(vehicle) || !sameStation(node.origin, leg.originName) ||
				!sameStation(node.destination, leg.destinationName) || !sameInstant(node.departureTime, leg.departure) ||
				!sameInstant(node.arrivalTime, leg.arrival) || train(vehicle.acronym) !== train(leg.trainCategory) ||
				text(vehicle.name) !== leg.trainNumber) return null;
			const gridsForNode = grids.filter(grid => object(grid) && text(grid.id) === text(node.id));
			if (gridsForNode.length !== 1) return null;
			const choice = matchingOffer(gridsForNode[0], text(node.id), expectedOffer);
			if (!choice) return null;
			selected.push(choice);
		}
		if (selected.length > 1 && selected.some(choice => !choice.defaultSelected)) return null;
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
			summary.children !== 0 || !sameInstant(summary.departureTime, expected.legs[0].departure) ||
			!sameInstant(summary.arrivalTime, expected.legs[expected.legs.length-1].arrival) ||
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
			if (!view || !vehicle || !leg || !sameStation(view.origin, leg.originName) ||
				!sameStation(view.destination, leg.destinationName) || !sameInstant(view.departureTime, leg.departure) ||
				!sameInstant(view.arrivalTime, leg.arrival) || train(vehicle.acronym) !== train(leg.trainCategory) ||
				text(vehicle.name) !== leg.trainNumber || offers.length !== 1 || !object(offers[0])) return false;
			const offer = offers[0];
			const nodePrice = money(node.price, true);
			const offerPrice = money(offer.price, true);
			const expectedOffer = selected[index];
			if (nodePrice === null || offerPrice === null || !closeMoney(nodePrice, offerPrice) ||
				!expectedOffer || offer.serviceId !== expectedOffer.serviceId || offer.offerId !== expectedOffer.offerId) return false;
			if (expectedOffer.seatReservationIncluded && (!Array.isArray(offer.seatInfo) || offer.seatInfo.length === 0)) return false;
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

export const pageScript = (handoff: TrenitaliaCheckoutHandoff, token: string, body: string): string =>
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
	const csrfToken = text(localStorage.getItem('xsrf'));
	const baseHeaders = Object.assign(
		{Accept:'application/json','Content-Type':'application/json','X-Requested-With':'Fetch'},
		csrfToken ? {'X-CSRF-Token':csrfToken} : {}
	);
	const cleanup = async () => {
		if (createdCartId) {
			await fetch('${TRENITALIA_ORIGIN}${TRENITALIA_BFF_PATH}cart/' + encodeURIComponent(createdCartId), {
				method:'DELETE',credentials:'include',headers:baseHeaders
			}).catch(() => undefined);
		}
		window.__bahnsparerTrenitaliaCheckout = null;
	};
	try { ${body} } catch (_) {
		await cleanup();
		fail('Trenitalia konnte die exakte Buchung nicht vorbereiten');
	}
})();`

export const TRENITALIA_BOOTSTRAP_BODY = `
	if (window.__bahnsparerTrenitaliaStage === 'bootstrap') return;
	window.__bahnsparerTrenitaliaStage = 'bootstrap';
	const base = '${TRENITALIA_ORIGIN}${TRENITALIA_BFF_PATH}';
	const headers = baseHeaders;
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
	const singleChoice = matched.selected.length === 1 ? matched.selected[0] : null;
	const offerParam = singleChoice && !singleChoice.defaultSelected && singleChoice.offerKey
		? '&offerId=' + encodeURIComponent(singleChoice.offerKey) : '';
	const addResponse = await fetch(base + 'cart/' + encodeURIComponent(createdCartId) +
		'/add?solutionId=' + encodeURIComponent(solutionId) + offerParam, {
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

export const TRENITALIA_TRAVELLERS_BODY = `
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

const isExactEntryUrl = (url: URL): boolean => {
	if (url.protocol !== 'https:' || url.origin !== TRENITALIA_ORIGIN || url.pathname !== TRENITALIA_WEB_PATH) {
		return false
	}
	return url.searchParams.size === 2 && url.searchParams.get('cid') === 'app' && url.searchParams.get('lang') === 'en'
}

export const exactTrenitaliaPage = (rawUrl: string): 'entry' | 'travellers' | null => {
	let url: URL
	try {
		url = new URL(rawUrl)
	} catch {
		return null
	}
	if (!isExactEntryUrl(url)) {
		return null
	}
	if (!url.hash) {
		return 'entry'
	}
	return /^#\/travellers\/x[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
		.test(url.hash) ? 'travellers' : null
}
