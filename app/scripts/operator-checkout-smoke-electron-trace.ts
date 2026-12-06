// Trace-only diagnostics of the Electron checkout smoke: URLs without query
// values, failure details spliced into provider scripts, and a page summary.
// Nothing here changes what a run checks; it only explains a failure.

import type { ElectronApplication } from 'playwright'

export const TRACE = process.argv.includes('--trace') || process.env.CHECKOUT_SMOKE_TRACE === '1'

export const safeUrl = (value: string | undefined): string => {
	if (!value) {
		return ''
	}
	try {
		const url = new URL(value)
		const keys = [...url.searchParams.keys()].sort().join('&')
		const query = url.search ? '?' + keys : ''
		return `${url.origin}${url.pathname}${query}`
	} catch {
		return 'invalid-url'
	}
}

export const diagnosticCode = (code: string): string => {
	if (!TRACE) {
		return code
	}
	return code.replaceAll(
		/} catch \(_\) \{ fail\('([^']+)'\); \}/g,
		"} catch (error) { fail('$1 [' + String(error && error.message || error).slice(0,180) + ']'); }",
	).replaceAll(
		/catch\(_\)\{fail\('([^']+)'\);\}/g,
		"catch(error){fail('$1 ['+String(error&&error.message||error).slice(0,180)+']');}",
	).replace(
		"fail('European Sleeper hat den exakten Tarif nicht angezeigt');return;",
		"fail('European Sleeper hat den exakten Tarif nicht angezeigt ['+normalized.slice(0,120)+']');return;",
	).replace(
		"if(!card||!routeMatches(card)){if(Date.now()>=deadline)throw new Error('connection');",
		`if(!card||!routeMatches(card)){if(Date.now()>=deadline){const cardText=card?normalized(card.textContent):'';` +
			`throw new Error('connection:'+[` +
			`Boolean(card),cardText.includes(normalized(expected.originName)),` +
			`cardText.includes(normalized(expected.destinationName)),` +
			`expected.legs.every(leg=>cardText.includes(normalized(String(leg.trainNumber)))),` +
			`expected.legs.every(leg=>cardText.includes(normalized(leg.departureLocal.slice(11,16)))),` +
			`expected.legs.every(leg=>cardText.includes(normalized(leg.arrivalLocal.slice(11,16))))` +
			`].map(value=>value?'1':'0').join(''));}`,
	).replace(
		"if(candidates.length!==1)throw new Error('trip');",
		`if(candidates.length!==1){const nearby=groups.flatMap(group=>object(group)&&` +
			`Array.isArray(group.searchResultOutward)?group.searchResultOutward:[])` +
			`.find(result=>object(result)&&object(result.trip)&&text(result.trip.travelDate)===expected.travelDate);` +
			`const trip=object(nearby)&&object(nearby.trip);const detour=object(trip&&trip.detourInfo);` +
			`throw new Error('trip:'+[` +
			`object(nearby),text(nearby&&nearby.routeId)===expected.routeId,` +
			`text(trip&&trip.trainNumber)===expected.trainNumber,text(trip&&trip.travelDate)===expected.travelDate,` +
			`text(nearby&&nearby.departureDateTime)===expected.departureTime,` +
			`text(trip&&trip.arrivalTime)===expected.arrivalTime,` +
			`text(trip&&trip.fromLocationId)===expected.searchRequest.fromLocationId,` +
			`text(trip&&trip.toLocationId)===expected.searchRequest.toLocationId,trip&&trip.bookable===true,` +
			`Array.isArray(trip&&trip.passengerTypes)&&trip.passengerTypes.length===1&&trip.passengerTypes[0]===72,` +
			`number(trip&&trip.bicycleCount)===0,` +
			`(text(detour&&detour.alternativeFromId)||text(trip&&trip.fromLocationId))===expected.actualFromLocationId,` +
			`(text(detour&&detour.alternativeToId)||text(trip&&trip.toLocationId))===expected.actualToLocationId` +
			`].map(value=>value?'1':'0').join('')+':'+text(trip&&trip.trainNumber)+'/'+expected.trainNumber+` +
			`':'+text(trip&&trip.travelDate)+'/'+expected.travelDate+':'+typeof(nearby&&nearby.trip)+` +
			`':'+String(nearby&&nearby.trip===null));}`,
	).replace(
		"if(cartButtons.length!==1||!emptyCart)throw new Error('cart-boundary');",
		"if(cartButtons.length!==1||!emptyCart)throw new Error('cart-boundary:'+cartButtons.length+':' +" +
			"cartLinks.length+':'+cartCounters.join(',')+':'+String(emptyCart)+':'+cartCounters.map(value=>" +
			"Array.from(value).map(char=>char.codePointAt(0).toString(16)).join('.')).join('|'));",
	)
}

export const checkoutPageDiagnostic = (desktop: ElectronApplication): Promise<string> =>
	desktop.evaluate(async ({ BrowserWindow }) => {
		const checkout = BrowserWindow.getAllWindows().find(window =>
			window.webContents.getURL().startsWith('https://'))
		if (!checkout) {
			return 'no-checkout-window'
		}
		return checkout.webContents.executeJavaScript(String.raw`(()=>{const text=String(document.body&&document.body.innerText||'')
			.replace(/\s+/g,' ').trim();const prices=text.match(/(?:€\s*\d+(?:[.,]\d{1,2})?|` +
			String.raw`\d+(?:[.,]\d{1,2})?\s*€)/g)||[];const consent=Array.from(document.querySelectorAll('*'))` +
			String.raw`.filter(node=>String(node.textContent||'').replace(/\s+/g,' ').trim()==='Necessary cookies only')` +
			`.map(node=>({tag:node.tagName,role:node.getAttribute&&node.getAttribute('role'),` +
			`cls:String(node.className||'').slice(0,80)})).slice(0,8);return JSON.stringify({` +
			`text:text.slice(0,180),length:text.length,prices:prices.slice(0,12),consent,` +
			`iframes:document.querySelectorAll('iframe').length,tail:text.slice(-320),` +
			`cdStage:String(globalThis.__bahnsparerCdSellerStage||''),` +
			`datedIds:Array.from(document.querySelectorAll('[id]')).map(node=>node.id)` +
			`.filter(id=>/^2026-/.test(id)).slice(0,12),datedCards:Array.from(document.querySelectorAll('[id]'))` +
			`.filter(node=>/^2026-/.test(node.id)).slice(0,3).map(node=>String(node.textContent||'')` +
			String.raw`.replace(/\s+/g,' ').trim().slice(0,220)),buttons:Array.from(document.querySelectorAll('button'))` +
			String.raw`.map(button=>String(button.innerText||button.textContent||'').replace(/\s+/g,' ').trim())` +
			`.filter(Boolean).slice(-24),procure:Array.from(document.querySelectorAll('*')).filter(node=>` +
			`/procure for/i.test(String(node.innerText||node.textContent||'')))` +
			`.slice(-12).map(node=>({tag:node.tagName,role:node.getAttribute&&node.getAttribute('role'),` +
			`type:node.getAttribute&&node.getAttribute('type'),cls:String(node.className||'').slice(0,80),` +
			String.raw`text:String(node.innerText||node.textContent||'').replace(/\s+/g,' ').trim().slice(0,100)}))});})()`, true)
	})
