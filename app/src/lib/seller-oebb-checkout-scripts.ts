import type { OebbCheckoutHandoff, OebbWebInput } from './seller-oebb-checkout-store.js'
import { OEBB_API_PROOF_BODY } from './seller-oebb-checkout-proof.js'
import { OEBB_SELLER_ID } from './seller-oebb-values.js'

/** The official OEBB pages the checkout flow runs on. */
export type OebbPage = 'entry' | 'timetable' | 'offer' | 'reservation'

export const scriptJson = (value: unknown): string => JSON.stringify(value)
	.replaceAll('<', String.raw`\u003c`)
	.replaceAll('>', String.raw`\u003e`)
	.replaceAll('&', String.raw`\u0026`)
	.replaceAll('\u2028', String.raw`\u2028`)
	.replaceAll('\u2029', String.raw`\u2029`)

export const quotePageScript = (expected: OebbWebInput, requestId: string): string => `void (async () => {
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
): string => String.raw`void (async () => {
	const expected=${scriptJson(checkoutExpected(handoff, token))};
	const fail=message=>window.mobileApp.postMessage({detail:{
		kind:'bahnsparer-seller-error',providerId:'${OEBB_SELLER_ID}',message}});
	try { ${body} } catch (_) { fail('Die \u00d6BB-Buchung konnte nicht vorbereitet werden. \u00d6ffne sie erneut.'); }
})();`

const OEBB_CHECKOUT_ENTRY_BODY = String.raw`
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
	if(selected.length!==1){fail('Der \u00d6BB-Preis hat sich ge\u00e4ndert. \u00d6ffne die Buchung erneut.');return;}
	const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
	const until=async(check,ms=20000)=>{const end=Date.now()+ms;while(Date.now()<end){
		const value=check();if(value)return value;await sleep(100);}throw new Error('timeout');};
	const normalize=value=>String(value||'').replace(/\s+/g,' ').trim().toLowerCase();
	const setInput=(input,value)=>{const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
		setter.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));
		input.dispatchEvent(new Event('change',{bubbles:true}));};
	const bodyText=normalize(document.body&&document.body.innerText);
	if(!bodyText.includes('1 \u00d7 adult')||!bodyText.includes('without discounts'))throw new Error('party');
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
	const parts=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(expected.departure);
	if(!parts)throw new Error('date');
	setInput(fields.day,String(Number(parts[3])));setInput(fields.month,String(Number(parts[2])));
	setInput(fields.year,parts[1]);setInput(fields.hour,parts[4]);setInput(fields.minute,parts[5]);
	fields.minute.blur();
	const find=await until(()=>Array.from(document.querySelectorAll('button')).filter(button=>
		normalize(button.innerText||button.textContent)==='find'));
	if(find.length!==1||find[0].disabled)throw new Error('find');
	find[0].click();
`

const OEBB_CHECKOUT_TIMETABLE_BODY = String.raw`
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
				/^from\s*\u20ac/i.test(String(button.innerText||button.textContent||'').trim()));
			if(buttons.length!==1){clearInterval(wait);fail('Die \u00d6BB-Verbindung konnte nicht vorbereitet werden. \u00d6ffne die Buchung erneut.');return;}
			clearInterval(wait);buttons[0].click();
		}else if(cards.length>1||Date.now()-started>20000){
			clearInterval(wait);fail('Die \u00d6BB-Verbindung konnte nicht vorbereitet werden. \u00d6ffne die Buchung erneut.');
		}
	},100);
`

const OEBB_CHECKOUT_OFFER_BODY = String.raw`
	if(window.__bahnsparerOebbCheckout==='offer')return;
	window.__bahnsparerOebbCheckout='offer';
	const normalize=value=>String(value||'').replace(/\s+/g,' ').trim().toLowerCase();
	const money=value=>{const match=String(value||'').replace(/\s/g,'').replace(',','.').match(/\u20ac(\d+(?:\.\d{1,2})?)/);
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
			if(buttons.length!==1){clearInterval(wait);fail('Der \u00d6BB-Tarif konnte nicht vorbereitet werden. \u00d6ffne die Buchung erneut.');return;}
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
					clearInterval(confirm);fail('Der \u00d6BB-Tarif konnte nicht best\u00e4tigt werden. \u00d6ffne die Buchung erneut.');
				}
			},100);
		}else if(cards.length>1||Date.now()-started>20000){
			clearInterval(wait);fail('Der \u00d6BB-Tarif konnte nicht vorbereitet werden. \u00d6ffne die Buchung erneut.');
		}
	},100);
`

const OEBB_CHECKOUT_RESERVATION_OFFER_BODY = String.raw`
	if(window.__bahnsparerOebbCheckout==='reservation-offer')return;
	window.__bahnsparerOebbCheckout='reservation-offer';
	const normalize=value=>String(value||'').replace(/\s+/g,' ').trim().toLowerCase();
	const money=value=>{const match=String(value||'').replace(/\s/g,'').replace(',','.').match(/\u20ac(\d+(?:\.\d{1,2})?)/);
		return match?Number(match[1]):null;};
	const started=Date.now();
	const wait=setInterval(()=>{
		const tabs=Array.from(document.querySelectorAll('[role="tab"]')).filter(tab=>
			normalize(tab.innerText||tab.textContent).startsWith('seat reservation only'));
		if(tabs.length!==1){if(Date.now()-started>20000){clearInterval(wait);
			fail('Die \u00d6BB-Reservierung konnte nicht ge\u00f6ffnet werden. \u00d6ffne die Buchung erneut.');}return;}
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
			if(buttons.length!==1){clearInterval(wait);fail('Die \u00d6BB-Reservierung konnte nicht vorbereitet werden. \u00d6ffne die Buchung erneut.');return;}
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
					fail('Die \u00d6BB-Reservierung konnte nicht best\u00e4tigt werden. \u00d6ffne die Buchung erneut.');}
			},100);
		}else if(cards.length>1||Date.now()-started>20000){clearInterval(wait);
			fail('Die \u00d6BB-Reservierung konnte nicht vorbereitet werden. \u00d6ffne die Buchung erneut.');}
	},100);
`

const OEBB_CHECKOUT_RESERVATION_BODY = String.raw`
	if(window.__bahnsparerOebbCheckout==='reservation-ready')return;
	window.__bahnsparerOebbCheckout='reservation-ready';
	const normalize=value=>String(value||'').replace(/\s+/g,' ').trim().toLowerCase();
	const money=value=>{const match=String(value||'').replace(/\s/g,'').replace(',','.').match(/\u20ac(\d+(?:\.\d{1,2})?)/);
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
			fail('Der \u00d6BB-Reservierungsdialog konnte nicht best\u00e4tigt werden. \u00d6ffne die Buchung erneut.');}
	},100);
`

/** The page script for each page and handoff kind; null where that kind never runs. */
const PAGE_BODIES: Readonly<Record<OebbPage, Readonly<Record<OebbCheckoutHandoff['kind'], string | null>>>> = {
	entry: { ticket: OEBB_CHECKOUT_ENTRY_BODY, reservation: OEBB_CHECKOUT_ENTRY_BODY },
	timetable: { ticket: OEBB_CHECKOUT_TIMETABLE_BODY, reservation: OEBB_CHECKOUT_TIMETABLE_BODY },
	offer: { ticket: OEBB_CHECKOUT_OFFER_BODY, reservation: OEBB_CHECKOUT_RESERVATION_OFFER_BODY },
	reservation: { ticket: null, reservation: OEBB_CHECKOUT_RESERVATION_BODY },
}

/** The trusted script for one checkout page, or null when this handoff kind never reaches it. */
export const checkoutScriptFor = (
	page: OebbPage,
	handoff: OebbCheckoutHandoff,
	token: string,
): string | null => {
	const body = PAGE_BODIES[page][handoff.kind]
	return body === null ? null : checkoutPageScript(handoff, token, body)
}
