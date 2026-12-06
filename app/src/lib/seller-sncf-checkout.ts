import type { AutomatedSellerCheckoutState } from './seller-checkout-link.js'
import {
	sellerCheckoutErrorScript, type SellerCheckoutFlow,
} from './seller-checkout-runtime.js'
import {
	createHandoffBookingResolver, createHandoffClaims, createOneUseHandoffStore, scriptJson,
	type OneUseHandoffStore, type OneUseHandoffStoreOptions,
} from './seller-checkout-handoff.js'
import {
	SNCF_CONNECT_ITINERARIES_ENDPOINT, SNCF_CONNECT_PUBLIC_BFF_KEY, SNCF_SELLER_ID,
	sncfTrainCategoriesEquivalent, type SncfExactBookingResolver,
} from './seller-sncf.js'
import { checkoutHandoff, type SncfCheckoutHandoff } from './seller-sncf-checkout-handoff.js'

export type { SncfCheckoutHandoff } from './seller-sncf-checkout-handoff.js'

const SNCF_ORIGIN = 'https://www.sncf-connect.com'
const SNCF_DATADOME_ENDPOINT = 'https://api-js.datadome.co/js/'
const SNCF_DATADOME_PUBLIC_SITE_KEY = '746B7C2640FFCBD6D2BEC599D9FB5F'
const SNCF_DATADOME_TAG_VERSION = '5.9.2'
const SNCF_ENTRY_URL = `${SNCF_ORIGIN}/en-en`
const SNCF_SEARCH_PATH = '/en-en/home/search/od'
const SNCF_RESULTS_PATH = '/en-en/home/shop/results/outward'

export type SncfCheckoutHandoffStore = OneUseHandoffStore<SncfCheckoutHandoff>

export type SncfCheckoutHandoffStoreOptions = OneUseHandoffStoreOptions

/** Bounded one-use store; no SNCF cookie or DataDome value leaves its owning session. */
export const createSncfCheckoutHandoffStore = (
	options: SncfCheckoutHandoffStoreOptions = {},
): SncfCheckoutHandoffStore =>
	createOneUseHandoffStore<SncfCheckoutHandoff>(options, 'Invalid SNCF checkout store bounds')

/** Convert a verified SNCF quote into a one-use automatic official handoff. */
export const createSncfAutomatedBookingResolver = (
	store: SncfCheckoutHandoffStore,
): SncfExactBookingResolver => createHandoffBookingResolver(store, checkoutHandoff, (_context, handoff) => ({
	sellerId: SNCF_SELLER_ID,
	fareId: handoff.fareId,
	fareName: handoff.linkFareName,
}))

const pageScript = (handoff: SncfCheckoutHandoff, token: string, body: string): string =>
	`void (async () => {
	const expected = ${scriptJson({ ...handoff, token })};
	let stage = 'startup';
	const fail = message => window.mobileApp.postMessage({detail:{
		kind:'bahnsparer-seller-error',providerId:'sncf',message
	}});
	try { ${body} } catch (_) {
		fail('SNCF konnte die exakte Buchung nicht vorbereiten (' + stage + ')');
	}
})();`

const SNCF_ENTRY_BODY = String.raw`
	if (window.__bahnsparerSncfStage === 'entry') return;
	window.__bahnsparerSncfStage = 'entry';
	stage = 'storage';
	sessionStorage.removeItem('bahnsparerSncfCheckout');
	const normalized = value => String(value || '').normalize('NFKD')
		.replace(/[\u0300-\u036f]/g,'').replace(/[\u2018\u2019]/g,"'")
		.replace(/\s+/g,' ').trim().toLowerCase();
	const cleanTrain = value => normalized(value).replace(/[^a-z0-9]/g,'');
	const text = value => typeof value === 'string' ? value.trim() : '';
	const object = value => value && typeof value === 'object' && !Array.isArray(value);
	const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
	const price = value => {
		const raw = text(value).replace(/[\u00a0\u202f]/g,' ').trim();
		const match = /^(\d{1,4}(?:[ .]\d{3})*(?:[,.]\d{1,2})?)\s*(?:\u20ac|EUR)$/.exec(raw);
		if (!match) return null;
		const parsed = Number(match[1].replace(/[ .](?=\d{3}(?:\D|$))/g,'').replace(',','.'));
		return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : null;
	};
	const request = JSON.parse(JSON.stringify(expected.searchRequest));
	request.itineraryId = crypto.randomUUID();
	request.passengers[0].id = crypto.randomUUID();
	stage = 'datadome';
	const telemetry={ua:navigator.userAgent,lg:navigator.language,hc:navigator.hardwareConcurrency||null,
		dvm:navigator.deviceMemory||null,br_ow:outerWidth,br_oh:outerHeight,br_w:screen.width,br_h:screen.height,
		rs_w:screen.availWidth,rs_h:screen.availHeight,rs_cd:screen.colorDepth,pr:devicePixelRatio,
		tz:new Date().getTimezoneOffset(),tzp:Intl.DateTimeFormat().resolvedOptions().timeZone,
		vnd:navigator.vendor,ckwa:String(navigator.cookieEnabled),
		str_ss:String(typeof sessionStorage!=='undefined'),str_ls:String(typeof localStorage!=='undefined'),
		str_idb:String(typeof indexedDB!=='undefined'),jset:Math.floor(Date.now()/1000)};
	const datadomeBody=new URLSearchParams({ddv:${JSON.stringify(SNCF_DATADOME_TAG_VERSION)},
		eventCounters:'[]',jsType:'ch',ddk:${JSON.stringify(SNCF_DATADOME_PUBLIC_SITE_KEY)},request:'/',
		responsePage:'origin',cid:'null',Referer:${JSON.stringify(SNCF_ORIGIN)},jsData:JSON.stringify(telemetry)});
	const datadomeResponse=await fetch(${JSON.stringify(SNCF_DATADOME_ENDPOINT)},{method:'POST',
		credentials:'omit',headers:{Accept:'application/json, text/plain, */*',
		'Content-Type':'application/x-www-form-urlencoded'},body:datadomeBody.toString()});
	if(!datadomeResponse.ok)throw new Error('datadome');
	const datadome=await datadomeResponse.json();const rawCookie=datadome&&datadome.status===200&&
		typeof datadome.cookie==='string'&&datadome.cookie.length<=4096?datadome.cookie:'';
	const cookiePair=rawCookie.split(';')[0].trim();
	if(!/^datadome=[A-Za-z0-9._~-]{20,4090}$/.test(cookiePair))throw new Error('datadome');
	document.cookie=rawCookie;
	const cookieDeadline=Date.now()+15000;
	while(!document.cookie.split(';').some(value=>value.trim().startsWith('datadome='))&&
		Date.now()<cookieDeadline)await new Promise(resolve=>setTimeout(resolve,100));
	if(!document.cookie.split(';').some(value=>value.trim().startsWith('datadome=')))
		throw new Error('datadome');
	stage = 'quote';
	const response = await fetch(${JSON.stringify(SNCF_CONNECT_ITINERARIES_ENDPOINT)}, {
		method:'POST',credentials:'include',headers:{
			Accept:'application/json, text/plain, */*','Accept-Language':'en-GB,en;q=0.9',
			'Content-Type':'application/json','x-api-env':'production',
			'x-bff-key':${JSON.stringify(SNCF_CONNECT_PUBLIC_BFF_KEY)},
			'x-client-app-id':'front-web','x-client-channel':'web','x-market-locale':'en_EN'
		},body:JSON.stringify(request)
	});
	if (!response.ok) throw new Error('api');
	const data = await response.json();
	const proposals = object(data) && object(data.longDistance) && object(data.longDistance.proposals) &&
		Array.isArray(data.longDistance.proposals.proposals) ? data.longDistance.proposals.proposals : [];
	const departureTime = expected.departure.slice(11,16);
	const arrivalTime = expected.arrival.slice(11,16);
	const proposalMatches = proposal => {
		if (!object(proposal) || !text(proposal.travelId).startsWith(expected.isoDay + 'T' + departureTime + '_') ||
			!object(proposal.status) || proposal.status.isBookable !== true || proposal.passengersCount !== 1 ||
			!object(proposal.quantities) || proposal.quantities.TRAVELER !== 1 ||
			!object(proposal.globalTimeline) || !Array.isArray(proposal.globalTimeline.steps)) return false;
		const trains = proposal.globalTimeline.steps.map(step => object(step) && object(step.train) ? step.train : null)
			.filter(Boolean);
		if (trains.length !== 1) return false;
		const train = trains[0];
		return object(train.departure) && object(train.arrival) && object(train.transporter) &&
			text(train.departure.stationLabel) === expected.originResultLabel &&
			text(train.arrival.stationLabel) === expected.destinationResultLabel &&
			text(train.departure.timeLabel) === departureTime && text(train.arrival.timeLabel) === arrivalTime &&
			cleanTrain(train.transporter.description) === cleanTrain(expected.trainCategory) &&
			text(train.transporter.number).replace(/^n\s*[\u00b0o.]?\s*/i,'').trim() === expected.trainNumber;
	};
	const matchingProposals = proposals.filter(proposalMatches);
	if (matchingProposals.length !== 1) throw new Error('proposal');
	stage = 'fare';
	const proposal = matchingProposals[0];
	const classOffers = expected.travelClass === 'first'
		? proposal.firstComfortClassOffers : proposal.secondComfortClassOffers;
	const offers = object(classOffers) && Array.isArray(classOffers.offers) ? classOffers.offers : [];
	const fareMatches = offer => {
		if (!object(offer) || price(offer.priceLabel) !== expected.totalEur ||
			!Array.isArray(offer.travelersFares) || offer.travelersFares.length !== 1 ||
			!object(offer.segmentPlacements) || !Array.isArray(offer.segmentPlacements.segments) ||
			offer.segmentPlacements.segments.length !== 1) return false;
		const traveler = offer.travelersFares[0];
		if (!object(traveler) || price(traveler.priceLabel) !== expected.totalEur ||
			!Array.isArray(traveler.segmentFares) || traveler.segmentFares.length !== 1) return false;
		const segment = traveler.segmentFares[0];
		const placement = offer.segmentPlacements.segments[0];
		const info = object(placement) && object(placement.segmentInfo) ? placement.segmentInfo : null;
		const conditions = object(segment) ? normalized(segment.fareSemanticConditions || segment.fareConditions) : '';
		const flexibility = conditions.includes('ni echangeable ni remboursable') ||
			(conditions.includes('non echangeable') && conditions.includes('non remboursable')) ? 'none' :
			conditions.includes('echange') && conditions.includes('remboursement sans frais') &&
			conditions.includes('30 min apres depart') ? 'free' :
			conditions.includes('echangeable') && conditions.includes('remboursable') &&
			conditions.includes('frais') ? 'conditional' : '';
		return object(segment) && info && text(segment.fareName) === expected.fareName &&
			price(segment.price) === expected.totalEur && flexibility === expected.uiFlexibility &&
			text(info.segmentId) === text(proposal.id) &&
			text(info.originLabel) === expected.originResultLabel &&
			text(info.destinationLabel) === expected.destinationResultLabel;
	};
	const matchingFares = offers.filter(fareMatches);
	if (matchingFares.length !== 1) throw new Error('fare');
	sessionStorage.setItem('bahnsparerSncfCheckout', JSON.stringify({
		token:expected.token,fareId:expected.fareId,totalEur:expected.totalEur,stage:'verified'
	}));
	const waitFor = async (find, timeout=15000) => {
		const started = Date.now();
		while (Date.now() - started < timeout) {
			const value = find(); if (value) return value;
			await new Promise(resolve => setTimeout(resolve,100));
		}
		throw new Error('timeout');
	};
	const buttons = () => Array.from(document.querySelectorAll('button'));
	stage = 'consent';
	const consentOrTrains = await waitFor(() => {
		const matches = Array.from(document.querySelectorAll('button,[role="button"]')).filter(element => {
			const style = getComputedStyle(element); return normalized(element.textContent)
				.startsWith('continue without agreeing') && element.getClientRects().length === 1 &&
				style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
		});
		if (matches.length > 1) throw new Error('consent');
		if (matches[0]) return {kind:'consent',element:matches[0]};
		const trains = Array.from(document.querySelectorAll('[role="tab"]'))
			.find(element => normalized(element.textContent) === 'trains');
		return trains ? {kind:'trains',element:trains} : null;
	});
	if (consentOrTrains.kind === 'consent') consentOrTrains.element.click();
	stage = 'trains-tab';
	const trainsTab = consentOrTrains.kind === 'trains' ? consentOrTrains.element :
		await waitFor(() => Array.from(document.querySelectorAll('[role="tab"]'))
			.find(element => normalized(element.textContent) === 'trains'));
	trainsTab.click();
	stage = 'stations';
	const stationInputs = await waitFor(() => {
		const values = Array.from(document.querySelectorAll('input[placeholder="Station, city, place..."]'));
		return values.length === 2 ? values : null;
	});
	const setValue = (input, value) => {
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
		setter.call(input,value); input.dispatchEvent(new Event('input',{bubbles:true}));
	};
	const chooseStation = async (input, searchLabel) => {
		input.focus(); setValue(input,searchLabel);
		const option = await waitFor(() => {
			const matches = Array.from(document.querySelectorAll('[role="option"]'))
				.filter(value => normalized(value.textContent).includes(normalized(searchLabel)));
			return matches.length === 1 ? matches[0] : null;
		});
		option.click();
	};
	await chooseStation(stationInputs[0],expected.originSearchLabel);
	await chooseStation(stationInputs[1],expected.destinationSearchLabel);
	stage = 'date';
	let dateInput = document.querySelector('#input-date-startDate');
	if (!dateInput) {
		const outward = buttons().find(button => normalized(button.getAttribute('aria-label')).startsWith('outbound'));
		if (!outward) throw new Error('date'); outward.click();
		dateInput = await waitFor(() => document.querySelector('#input-date-startDate'));
	}
	const targetDate = new Intl.DateTimeFormat('en-GB',{
		weekday:'long',day:'2-digit',month:'long',year:'numeric',timeZone:'UTC'
	}).format(new Date(expected.isoDay + 'T00:00:00Z')).replace(/,/g,'');
	let dateButton = null;
	for (let page = 0; page < 14 && !dateButton; page += 1) {
		dateButton = buttons().find(button =>
			normalized(button.getAttribute('aria-label')).startsWith(normalized(targetDate)));
		if (dateButton) break;
		const next = buttons().find(button => normalized(button.getAttribute('aria-label')) === 'show next months');
		if (!next || next.disabled) throw new Error('date');
		next.click(); await new Promise(resolve => setTimeout(resolve,100));
	}
	if (!dateButton) throw new Error('date'); dateButton.click();
	stage = 'time';
	const timeSelect = await waitFor(() => Array.from(document.querySelectorAll('[role="combobox"]'))
		.find(element => normalized(element.getAttribute('aria-label')).startsWith('outbound journey time')));
	timeSelect.click();
	const hour = Number(expected.departure.slice(11,13));
	const bucket = Math.max(4,Math.min(22,Math.floor(hour / 2) * 2));
	const timeLabel = (bucket === 0 ? 12 : bucket > 12 ? bucket - 12 : bucket) + (bucket >= 12 ? ' pm' : ' am');
	const timeOption = await waitFor(() => {
		const matches = Array.from(document.querySelectorAll('[role="option"]'))
			.filter(value => normalized(value.textContent) === timeLabel);
		return matches.length === 1 ? matches[0] : null;
	});
	timeOption.click();
	const confirm = await waitFor(() => buttons().find(button => normalized(button.textContent) === 'confirm'));
	confirm.click();
	stage = 'submit';
	const search = await waitFor(() => buttons().find(button =>
		normalized(button.getAttribute('aria-label')) === 'search trains' ||
		normalized(button.textContent) === 'search'));
	const proof = JSON.parse(sessionStorage.getItem('bahnsparerSncfCheckout'));
	proof.stage = 'form-submitted';
	sessionStorage.setItem('bahnsparerSncfCheckout',JSON.stringify(proof));
	search.click();
`

const SNCF_SEARCH_BODY = String.raw`
	if (window.__bahnsparerSncfStage === 'search') return;
	window.__bahnsparerSncfStage = 'search';
	let proof = null;
	try { proof = JSON.parse(sessionStorage.getItem('bahnsparerSncfCheckout')); } catch (_) {}
	if (!proof || proof.token !== expected.token || proof.fareId !== expected.fareId ||
		proof.totalEur !== expected.totalEur || proof.stage !== 'form-submitted') throw new Error('proof');
	const normalized = value => String(value || '').replace(/\s+/g,' ').trim().toLowerCase();
	const started = Date.now();
	const wait = setInterval(() => {
		const body = normalized(document.body && document.body.innerText);
		const buttons = Array.from(document.querySelectorAll('button'));
		const seePrices = buttons.filter(button => normalized(button.innerText || button.textContent) === 'see prices');
		if (body.includes(normalized(expected.originSearchLabel)) &&
			body.includes(normalized(expected.destinationSearchLabel)) && seePrices.length === 1) {
			clearInterval(wait); proof.stage = 'prices-submitted';
			sessionStorage.setItem('bahnsparerSncfCheckout',JSON.stringify(proof));
			seePrices[0].click();
		} else if (Date.now() - started > 15000) {
			clearInterval(wait); fail('SNCF konnte die vorbereitete Suche nicht bestaetigen');
		}
	},100);
`

const SNCF_RESULTS_BODY = String.raw`
	if (window.__bahnsparerSncfStage === 'results') return;
	window.__bahnsparerSncfStage = 'results';
	let proof = null;
	try { proof = JSON.parse(sessionStorage.getItem('bahnsparerSncfCheckout')); } catch (_) {}
	if (!proof || proof.token !== expected.token || proof.fareId !== expected.fareId ||
		proof.totalEur !== expected.totalEur || proof.stage !== 'prices-submitted') throw new Error('proof');
	const normalized = value => String(value || '').normalize('NFKD')
		.replace(/[\u0300-\u036f]/g,'').replace(/\s+/g,' ').trim().toLowerCase();
	const time12 = value => {
		const parts = value.split(':').map(Number); const hour = parts[0]; const minute = parts[1];
		return (hour % 12 || 12) + ':' + String(minute).padStart(2,'0') + (hour >= 12 ? ' pm' : ' am');
	};
	const priceText = '\u20ac' + (Number.isInteger(expected.totalEur)
		? String(expected.totalEur) : expected.totalEur.toFixed(2));
	const classMarker = expected.travelClass === 'first' ? 'our 1st class services' : 'our 2nd class services';
	const flexibility = expected.uiFlexibility === 'free' ? 'modifiable free of charge' :
		expected.uiFlexibility === 'conditional' ? 'modifiable subject to conditions' : 'non-refundable';
	const started = Date.now();
	let expanded = false;
	const wait = setInterval(() => {
		const buttons = Array.from(document.querySelectorAll('button'));
		if (!expanded) {
			const selectors = buttons.filter(button => {
				const label = normalized(button.getAttribute('aria-label'));
				return label.startsWith('select your fare') &&
					label.includes(normalized(expected.originResultLabel)) &&
					label.includes(normalized(expected.destinationResultLabel)) &&
					label.includes(time12(expected.departure.slice(11,16))) &&
					label.includes(time12(expected.arrival.slice(11,16)));
			});
			if (selectors.length === 1) { selectors[0].click(); expanded = true; return; }
		} else {
			const expandedButtons = buttons.filter(button => button.getAttribute('aria-expanded') === 'true' &&
				normalized(button.getAttribute('aria-label')).startsWith('select your fare'));
			if (expandedButtons.length !== 1) return;
			const accordion = expandedButtons[0].parentElement && expandedButtons[0].parentElement.parentElement &&
				expandedButtons[0].parentElement.parentElement.parentElement;
			if (!accordion) return;
			const cards = Array.from(accordion.querySelectorAll('li')).filter(card => {
				const content = normalized(card.textContent);
				return content.includes(normalized(priceText)) && content.includes(classMarker) &&
					content.includes(flexibility) &&
					Array.from(card.querySelectorAll('button')).filter(button =>
						normalized(button.textContent) === 'choose this fare').length === 1;
			});
			if (cards.length === 1) {
				const choose = Array.from(cards[0].querySelectorAll('button')).find(button =>
					normalized(button.textContent) === 'choose this fare');
				if (!choose) return;
				clearInterval(wait); choose.scrollIntoView({block:'center'}); choose.focus();
				proof.stage = 'ready';
				sessionStorage.setItem('bahnsparerSncfCheckout',JSON.stringify(proof));
				window.mobileApp.postMessage({detail:{kind:'bahnsparer-seller-ready',providerId:'sncf'}});
			}
		}
		if (Date.now() - started > 20000) {
			clearInterval(wait); fail('SNCF konnte den bestaetigten Tarif nicht automatisch oeffnen');
		}
	},100);
`

type SncfPage = 'entry' | 'search' | 'results'

const SNCF_PAGES: ReadonlyMap<string, SncfPage> = new Map([
	['/en-en', 'entry'],
	['/en-en/', 'entry'],
	[SNCF_SEARCH_PATH, 'search'],
	[SNCF_RESULTS_PATH, 'results'],
])

const PAGE_BODIES: Readonly<Record<SncfPage, string>> = {
	entry: SNCF_ENTRY_BODY,
	search: SNCF_SEARCH_BODY,
	results: SNCF_RESULTS_BODY,
}

const parsedUrl = (rawUrl: string): URL | null => {
	try {
		return new URL(rawUrl)
	} catch {
		return null
	}
}

const isPlainSncfUrl = (url: URL): boolean =>
	url.protocol === 'https:' && url.origin === SNCF_ORIGIN && !url.search && !url.hash

const exactSncfPage = (rawUrl: string): SncfPage | null => {
	const url = parsedUrl(rawUrl)
	if (!url || !isPlainSncfUrl(url)) {
		return null
	}
	return SNCF_PAGES.get(url.pathname) ?? null
}

type HandoffStateCheck = (handoff: SncfCheckoutHandoff, state: AutomatedSellerCheckoutState) => boolean

const stateRouteMatches: HandoffStateCheck = (handoff, state) =>
	state.providerId === SNCF_SELLER_ID && Boolean(state.handoffToken) &&
	state.originId === handoff.originId && state.destinationId === handoff.destinationId

const stateFareMatches: HandoffStateCheck = (handoff, state) =>
	state.isoDay === handoff.isoDay && state.travelClass === handoff.travelClass &&
	state.fareId === handoff.fareId && state.fareName === handoff.linkFareName

const stateLegMatches: HandoffStateCheck = (handoff, state) => {
	const leg = state.legs[0]
	if (state.legs.length !== 1 || leg === undefined) {
		return false
	}
	const stationsMatch = leg.originId === handoff.originId && leg.destinationId === handoff.destinationId
	const timesMatch = leg.departure === handoff.departure && leg.arrival === handoff.arrival
	return stationsMatch && timesMatch &&
		sncfTrainCategoriesEquivalent(leg.trainCategory, handoff.trainCategory) &&
		leg.trainNumber === handoff.trainNumber
}

const HANDOFF_STATE_CHECKS: readonly HandoffStateCheck[] = [stateRouteMatches, stateFareMatches, stateLegMatches]

const handoffMatchesState: HandoffStateCheck = (handoff, state) =>
	HANDOFF_STATE_CHECKS.every(check => check(handoff, state))

/** Trusted SNCF flow: revalidate JSON, fill official search, reveal the exact fare CTA. */
export const createSncfSellerCheckoutFlow = (store: SncfCheckoutHandoffStore): SellerCheckoutFlow => {
	const { claim, release } = createHandoffClaims(store, handoffMatchesState)
	return {
		providerId: SNCF_SELLER_ID,
		title: 'SNCF Connect',
		persistWebViewData: true,
		entryUrl: () => SNCF_ENTRY_URL,
		allowsUrl: url => exactSncfPage(url) !== null,
		scriptFor: (url, state) => {
			const page = exactSncfPage(url)
			const handoff = claim(state)
			if (!page || !handoff || !state.handoffToken) {
				return sellerCheckoutErrorScript(SNCF_SELLER_ID, 'SNCF-Buchungsdaten sind abgelaufen')
			}
			return pageScript(handoff, state.handoffToken, PAGE_BODIES[page])
		},
		isReadyUrl: url => exactSncfPage(url) === 'results',
		finish: release,
	}
}
