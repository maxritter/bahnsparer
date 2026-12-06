import { CD_SELLER_ID } from './seller-cd-values.js'
import type { CdFareEvidence } from './seller-cd-types.js'
import {
	CD_BASE_PATH, CD_EMPTY_CART_COUNTERS, CD_ENTRY_URL, CD_ORIGIN, GUID, type CdFareProof, type CdWebInput,
} from './seller-cd-checkout-input.js'

/** A CD booking page the trusted script acts on; 'transition' pages only wait. */
export type CdScriptPage = 'entry' | 'list' | 'fare' | 'journey'

const scriptJson = (value: unknown): string => JSON.stringify(value)
	.replaceAll('<', String.raw`\u003c`)
	.replaceAll('>', String.raw`\u003e`)
	.replaceAll('&', String.raw`\u0026`)
	.replaceAll('\u2028', String.raw`\u2028`)
	.replaceAll('\u2029', String.raw`\u2029`)

// PAGE_HELPERS is String.raw so the emitted `/\s/` is a real whitespace class. journeyBody stays
// a plain template literal because its escaped names cook to their characters.
const PAGE_HELPERS = String.raw`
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
				if(quoted){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char==='"')quoted=false;continue;}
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

const PAGE_BODIES: Readonly<Record<CdScriptPage, string>> = {
	entry: entryBody,
	list: listBody,
	fare: fareBody,
	journey: journeyBody,
}

const fareTrainBinding = (fare: CdFareEvidence | CdFareProof): CdFareEvidence['terms']['trainBinding'] =>
	'terms' in fare ? fare.terms.trainBinding : fare.trainBinding

const fareSummary = (fare: CdFareEvidence | CdFareProof | null) => {
	if (!fare) {
		return null
	}
	return { fareId: fare.fareId, fareName: fare.fareName, trainBinding: fareTrainBinding(fare) }
}

/** The trusted script for one exact CD page; it does nothing on any other page. */
export const cdPageScript = (
	input: CdWebInput,
	page: CdScriptPage,
	mode: 'quote' | 'checkout',
	requestId: string | null,
	fare: CdFareEvidence | CdFareProof | null,
): string => {
	const body = PAGE_BODIES[page]
	const normalizedFare = fareSummary(fare)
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

/** Any CD booking page the flow may be on; 'transition' pages only wait. */
export type CdPage = CdScriptPage | 'transition'

/** The GUID-addressed CD pages, checked in order after the entry page. */
const GUID_PAGES: ReadonlyArray<readonly [string, CdPage]> = [
	[CD_BASE_PATH, 'transition'],
	[`${CD_BASE_PATH}spojeni-tam/`, 'list'],
	[`${CD_BASE_PATH}volba-ceny/`, 'fare'],
	[`${CD_BASE_PATH}cesta/`, 'journey'],
]

const parsedUrl = (rawUrl: string): URL | null => {
	try {
		return new URL(rawUrl)
	} catch {
		return null
	}
}

const secureCdOrigin = (url: URL): boolean =>
	url.protocol === 'https:' && url.origin === CD_ORIGIN && !url.username && !url.password

const bareCdUrl = (url: URL): boolean => secureCdOrigin(url) && !url.port && !url.search && !url.hash

/** The exact CD booking page of this URL, or null for anything else. */
export const exactCdPage = (rawUrl: string): CdPage | null => {
	const url = parsedUrl(rawUrl)
	if (!url || !bareCdUrl(url)) {
		return null
	}
	if (url.pathname === CD_BASE_PATH) {
		return 'entry'
	}
	const page = GUID_PAGES.find(([prefix]) =>
		url.pathname.startsWith(prefix) && GUID.test(url.pathname.slice(prefix.length)))
	return page?.[1] ?? null
}
