import type { MavCheckoutHandoff } from './seller-mav-checkout.js'
import { scriptJson } from './seller-checkout-handoff.js'

/** The trusted local script for one MAV page, bound to this exact handoff. */
export const pageScript = (handoff: MavCheckoutHandoff, token: string, body: string): string => `void (async () => {
	const expected = ${scriptJson({ ...handoff, token })};
	const fail = message => window.mobileApp.postMessage({detail:{
		kind:'bahnsparer-seller-error',providerId:'mav',message
	}});
	try { ${body} } catch (_) { fail('MAV konnte die exakte Buchung nicht vorbereiten'); }
})();`

export const MAV_BOOTSTRAP_BODY = `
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

export const MAV_RESERVATION_BODY = String.raw`
	if (window.__bahnsparerMavStage === 'reservation') return;
	window.__bahnsparerMavStage = 'reservation';
	const readProof = () => { try { return JSON.parse(sessionStorage.getItem('bahnsparerMavCheckout')); }
		catch (_) { return null; } };
	const proof = readProof();
	if (!proof || proof.token !== expected.token || proof.fareId !== expected.fareId ||
		proof.checkoutHuf !== expected.checkoutHuf || proof.stage !== 'seeded') throw new Error('proof');
	const normalized = value => String(value || '').replace(/\s+/g,' ').trim().toLowerCase();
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

export const MAV_OFFERS_BODY = String.raw`
	if (window.__bahnsparerMavStage === 'offers') return;
	window.__bahnsparerMavStage = 'offers';
	const readProof = () => { try { return JSON.parse(sessionStorage.getItem('bahnsparerMavCheckout')); }
		catch (_) { return null; } };
	const proof = readProof();
	if (!proof || proof.token !== expected.token || proof.fareId !== expected.fareId ||
		proof.checkoutHuf !== expected.checkoutHuf || proof.stage !== 'reservation-selected') throw new Error('proof');
	const normalized = value => String(value || '').replace(/\s+/g,' ').trim().toLowerCase();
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

export const MAV_LOGIN_BODY = String.raw`
	if (window.__bahnsparerMavStage === 'login') return;
	window.__bahnsparerMavStage = 'login';
	let proof = null;
	try { proof = JSON.parse(sessionStorage.getItem('bahnsparerMavCheckout')); } catch (_) {}
	if (!proof || proof.token !== expected.token || proof.fareId !== expected.fareId ||
		proof.checkoutHuf !== expected.checkoutHuf || proof.stage !== 'fare-selected') throw new Error('proof');
	const normalized = value => String(value || '').replace(/\s+/g,' ').trim().toLowerCase();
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
