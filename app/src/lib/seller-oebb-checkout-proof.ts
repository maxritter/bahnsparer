export const OEBB_ORIGIN = 'https://shop.oebbtickets.at'

/** The in-page OEBB API proof shared by the hidden quote page and the checkout entry page. */
export const OEBB_API_PROOF_BODY = `
	const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
	const until=async(check,ms=20000)=>{const end=Date.now()+ms;while(Date.now()<end){
		const value=check();if(value)return value;await sleep(100);}throw {code:'network'};};
	await until(()=>location.origin==='${OEBB_ORIGIN}'&&location.pathname==='/en/ticket'&&
		window.config&&document.querySelector('app-root'));
	const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
	const text=value=>typeof value==='string'?value.trim():'';
	const number=value=>typeof value==='number'&&Number.isFinite(value)?value:null;
	const integer=value=>Number.isSafeInteger(value)?value:null;
	const normalized=value=>text(value).toLowerCase().replace(/[^a-z0-9]/g,'');
	const moneyEqual=(left,right)=>number(left)!==null&&number(right)!==null&&Math.abs(left-right)<=0.005;
	const randomPart=()=>{const bytes=crypto.getRandomValues(new Uint8Array(8));
		return Array.from(bytes,byte=>(byte%36).toString(36)).join('');};
	const supportId='WEB_OEBB_'+randomPart()+'_'+randomPart();
	const classify=async response=>{const body=await response.text();
		if(response.status===429)throw {code:'rate-limited'};
		if(response.status===401||response.status===403){
			if(/captcha|challenge|just a moment|temporarily restricted/i.test(body))throw {code:'challenge'};
			throw {code:'blocked'};}
		if(response.status>=500||response.status===408)throw {code:'network'};
		if(!response.ok)throw {code:'invalid-response'};
		try{return JSON.parse(body);}catch(_){throw {code:'invalid-response'};}};
	const tokenResponse=await fetch('/api/domain/v1/anonymousToken',{credentials:'include',headers:{
		Accept:'application/json, text/plain, */*',Channel:'inet',Lang:'en',ClientId:'8'}});
	const tokenData=await classify(tokenResponse);
	const accessToken=text(tokenData&&tokenData.access_token);
	if(accessToken.length<100||accessToken.length>4096)throw {code:'invalid-response'};
	const version=text(window.version);
	if(!/^[A-Za-z0-9._-]{1,80}$/.test(version))throw {code:'invalid-response'};
	const headers={Accept:'application/json, text/plain, */*',Channel:'inet',Lang:'en',ClientId:'8',
		AccessToken:accessToken,clientversion:version,'x-ts-supportid':supportId,
		'Content-Type':'application/json'};
	const request=async(path,method='GET',body)=>classify(await fetch(path,{method,credentials:'include',
		headers,body:body===undefined?undefined:JSON.stringify(body)}));
	await request('/api/domain/v1/initUserData','POST',{});
	const from={number:expected.origin.searchNumber,longitude:expected.origin.longitude,
		latitude:expected.origin.latitude,name:expected.origin.name,meta:expected.origin.meta};
	const to={number:expected.destination.searchNumber,longitude:expected.destination.longitude,
		latitude:expected.destination.latitude,name:expected.destination.name,meta:expected.destination.meta};
	const travelActions=await request('/api/offer/v2/travelActions','POST',{
		departureTime:true,from,to,datetime:expected.departure,customerVias:[],travelActionTypes:['timetable'],
		filter:{productTypes:[],history:true,maxEntries:5,channel:'inet'}});
	const actions=Array.isArray(travelActions&&travelActions.travelActions)?travelActions.travelActions.filter(action=>
		object(action)&&text(action.type)==='timetable'&&object(action.entrypoint)&&
		text(action.entrypoint.id)==='timetable'&&object(action.from)&&object(action.to)&&
		integer(action.from.number)===expected.origin.searchNumber&&
		integer(action.to.number)===expected.destination.searchNumber&&/^[a-f0-9]{32}$/i.test(text(action.id))):[];
	if(actions.length!==1)throw {code:'incomplete-response'};
	const passengerId=100000000+crypto.getRandomValues(new Uint32Array(1))[0]%1900000000;
	const passenger={me:false,remembered:false,markedForDeath:false,challengedFlags:{
		hasHandicappedPass:false,hasAssistanceDog:false,hasWheelchair:false,hasAttendant:false},
		cards:[],relations:[],id:passengerId,type:'ADULT',birthdateChangeable:true,birthdateDeletable:true,
		nameChangeable:true,passengerDeletable:true};
	const debugFilter={noAggregationFilter:false,noEqclassFilter:false,noNrtpathFilter:false,
		noPaymentFilter:false,useTripartFilter:false,noVbxFilter:false,noCategoriesFilter:false};
	const timetable=await request('/api/hafas/v4/timetable','POST',{
		travelActionId:actions[0].id,datetimeDeparture:expected.departure,filter:{regionaltrains:false,
		direct:false,wheelchair:false,bikes:false,trains:false,motorail:false,connections:[]},
		passengers:[passenger],entryPointId:'timetable',count:5,debugFilter,sortType:'DEPARTURE',from,to});
	const legMatches=leg=>object(leg)&&object(leg.from)&&object(leg.to)&&object(leg.category)&&
		text(leg.type)==='journey'&&leg.category.train===true&&
		integer(leg.from.esn)===expected.origin.eva&&integer(leg.to.esn)===expected.destination.eva&&
		text(leg.from.departure)===expected.departure&&text(leg.to.arrival)===expected.arrival&&
		normalized(leg.category.name)===normalized(expected.trainCategory)&&
		text(leg.category.number)===expected.trainNumber;
	const connectionMatches=connection=>object(connection)&&/^[a-f0-9]{64}$/i.test(text(connection.id))&&
		object(connection.from)&&object(connection.to)&&connection.switches===0&&
		integer(connection.from.esn)===expected.origin.eva&&integer(connection.to.esn)===expected.destination.eva&&
		text(connection.from.departure)===expected.departure&&text(connection.to.arrival)===expected.arrival&&
		Array.isArray(connection.sections)&&connection.sections.length===1&&legMatches(connection.sections[0]);
	const connections=Array.isArray(timetable&&timetable.connections)?
		timetable.connections.filter(connectionMatches):[];
	if(connections.length===0)return [];
	if(connections.length!==1)throw {code:'incomplete-response'};
	const connection=connections[0];
	const prices=await request('/api/offer/v1/prices?connectionIds%5B%5D='+
		encodeURIComponent(connection.id)+'&sortType=DEPARTURE&bestPriceId=undefined');
	const priceRows=Array.isArray(prices&&prices.offers)?prices.offers.filter(offer=>object(offer)&&
		text(offer.connectionId)===connection.id&&offer.firstClass===false&&offer.offerError===false&&
		number(offer.price)!==null&&offer.price>0):[];
	if(priceRows.length!==1)throw {code:'incomplete-response'};
	const offers=await request('/api/offer/v6/offers','POST',{
		selection:{connectionId:connection.id,offerSections:[]},ignoreSelectionOnOfferChange:false,
		passengers:[passenger],debugFilter,datetime:expected.departure.slice(0,19)});
	if(!object(offers)||offers.offerError!==false||!object(offers.connection)||
		!Array.isArray(offers.connection.sections)||offers.connection.sections.length!==1||
		!legMatches(offers.connection.sections[0])||!Array.isArray(offers.offerSections)||
		offers.offerSections.length!==1)throw {code:'incomplete-response'};
	const section=offers.offerSections[0];
	if(!object(section)||text(section.id)!=='0'||!object(section.from)||!object(section.to)||
		text(section.from.departure)!==expected.departure||text(section.to.arrival)!==expected.arrival||
		normalized(section.rideNames)!==normalized(expected.trainCategory+expected.trainNumber)||
		!Array.isArray(section.travelClasses))throw {code:'incomplete-response'};
	const classes=section.travelClasses.filter(item=>object(item)&&text(item.class)==='2'&&item.isSelected===true);
	if(classes.length!==1||!Array.isArray(classes[0].offers))throw {code:'incomplete-response'};
	const property=(properties,type)=>Array.isArray(properties)?properties.filter(item=>
		object(item)&&text(item.type)===type):[];
	const reservationRoot=section.reservationOnly;
	const reservationOffers=object(reservationRoot)&&Array.isArray(reservationRoot.offers)?
		reservationRoot.offers.filter(item=>object(item)&&text(item.class)==='2'):[];
	if(!object(reservationRoot)||reservationRoot.isSelected!==false||reservationOffers.length!==1)
		throw {code:'incomplete-response'};
	const reservationOffer=reservationOffers[0];
	const reservationValidity=property(reservationOffer.properties,'VALIDITY');
	const reservationRides=property(reservationOffer.properties,'RIDES');
	const reservationNote=property(reservationOffer.properties,'NOTE');
	if(!/^[a-f0-9]{32}$/i.test(text(reservationOffer.id))||reservationOffer.isSelected!==false||
		number(reservationOffer.price)===null||reservationOffer.price<=0||
		!Array.isArray(reservationOffer.relevantReductions)||reservationOffer.relevantReductions.length!==0||
		!Array.isArray(reservationOffer.vehicleSpaces)||reservationOffer.vehicleSpaces.length!==0||
		reservationValidity.length!==1||reservationRides.length!==1||reservationNote.length!==1||
		!text(reservationValidity[0].text&&reservationValidity[0].text.en).includes(expected.departure.slice(11,16))||
		!text(reservationValidity[0].text&&reservationValidity[0].text.en).includes(expected.arrival.slice(11,16))||
		!normalized(reservationRides[0].text&&reservationRides[0].text.en).includes(
			normalized(expected.trainCategory+expected.trainNumber))||
		!/^valid only in combination with a ticket/i.test(
			text(reservationNote[0].text&&reservationNote[0].text.en)))throw {code:'incomplete-response'};
	const exactFare=offer=>{
		if(!object(offer)||text(offer.flexibility&&offer.flexibility.en)!=='NON-FLEX'||
			!/^[a-f0-9]{32}$/i.test(text(offer.id))||number(offer.price)===null||offer.price<=0||
			offer.registrationRequired!==false||!Array.isArray(offer.relevantReductions)||
			offer.relevantReductions.length!==0||!Array.isArray(offer.products)||offer.products.length!==1||
			!object(offer.reservation)||offer.reservation.isSelected!==false||
			offer.reservation.isChangeable!==true||number(offer.reservation.price)===null||
			offer.reservation.price<0)return null;
		const product=offer.products[0];
		if(!object(product)||text(product.class)!=='2'||text(product.trafficType)!=='ONEWAY'||
			!moneyEqual(product.price,offer.price)||!Array.isArray(product.passengerIds)||
			product.passengerIds.length!==1||product.passengerIds[0]!==passengerId||
			!Array.isArray(product.relevantReductions)||product.relevantReductions.length!==0||
			!Array.isArray(product.scopes)||product.scopes.length!==1||
			text(product.scopes[0].stationFrom)!==text(offers.connection.from.name)||
			text(product.scopes[0].stationTo)!==text(offers.connection.to.name)||
			!Array.isArray(product.passengerPriceDetails)||product.passengerPriceDetails.length!==1||
			!moneyEqual(product.passengerPriceDetails[0].price,offer.price)||
			product.passengerPriceDetails[0].passengerId!==passengerId||
			text(product.passengerPriceDetails[0].ticketState)!=='NONE'||
			!Array.isArray(product.owners)||product.owners.length!==1||
			text(product.owners[0].nameShort)!=='\u00d6BB')return null;
		const name=text(product.name&&product.name.de)||text(product.name&&product.name.en);
		if(!name||name.length>180)return null;
		const cancellations=property(product.properties,'CANCELABILITY');
		const validity=property(product.properties,'VALIDITY');
		const rides=property(product.properties,'RIDES');
		if(cancellations.length!==1||validity.length!==1||rides.length!==1||
			normalized(cancellations[0].title&&cancellations[0].title.en)!=='cancellationnotpossible'||
			normalized(validity[0].title&&validity[0].title.en)!=='depdateandtimecannotbechanged'||
			!text(validity[0].text&&validity[0].text.en).includes(expected.departure.slice(11,16))||
			!text(validity[0].text&&validity[0].text.en).includes(expected.arrival.slice(11,16))||
			normalized(rides[0].text&&rides[0].text.en)!==normalized(expected.trainCategory+expected.trainNumber))return null;
		const reservations=Array.isArray(offer.reservation.details)?offer.reservation.details:[];
			if(reservations.length!==1||text(reservations[0].class)!=='2'||
				!moneyEqual(reservations[0].price,offer.reservation.price)||
				!Array.isArray(reservations[0].passengerIds)||reservations[0].passengerIds.length!==1||
				reservations[0].passengerIds[0]!==passengerId||
				!moneyEqual(offer.reservation.price,reservationOffer.price))return null;
			return {connectionId:connection.id,fareId:offer.id,fareName:name,flexibility:'NON-FLEX',
				total:{amount:offer.price,currency:'EUR'},optionalSeatPriceEur:offer.reservation.price,
				reservationOnly:{offerId:reservationOffer.id,travelClass:'second',
					amountEur:reservationOffer.price},
			legs:[{originEva:expected.origin.eva,destinationEva:expected.destination.eva,
				departure:expected.departure,arrival:expected.arrival,trainCategory:expected.trainCategory,
				trainNumber:expected.trainNumber}]};
	};
	const fares=classes[0].offers.map(exactFare).filter(Boolean);
	if(fares.some(fare=>!moneyEqual(fare.total.amount,priceRows[0].price)))throw {code:'incomplete-response'};
	return fares;
`
