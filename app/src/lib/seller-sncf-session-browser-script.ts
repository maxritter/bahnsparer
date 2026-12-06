import { SNCF_CONNECT_ITINERARIES_ENDPOINT } from './seller-sncf.js'
import { MAX_BFF_RESPONSE_BYTES, SNCF_ORIGIN } from './seller-sncf-session-bff.js'
import {
	MAX_COOKIE_BYTES, SNCF_DATADOME_ENDPOINT, SNCF_DATADOME_PUBLIC_SITE_KEY, SNCF_DATADOME_TAG_VERSION,
} from './seller-sncf-session-datadome.js'
import { scriptJson } from './seller-checkout-handoff.js'

/** Same-origin page script: refresh DataDome like the official tag, then run the exact BFF fetch. */
export const browserFetchScript = (
	request: { body: string, headers: Record<string, string> },
	channel: string,
	requestId: string,
): string => `void(async()=>{\n` +
	`const send=detail=>window.mobileApp.postMessage({detail:{channel:${scriptJson(channel)},` +
	`providerId:'sncf',requestId:${scriptJson(requestId)},...detail}});\n` +
	`let stage='warmup';try{const pageDeadline=Date.now()+15000;while(document.readyState!=='complete'&&` +
	`Date.now()<pageDeadline)await new Promise(resolve=>setTimeout(resolve,100));` +
	`if(document.readyState!=='complete')throw new Error('warmup');` +
	`await new Promise(resolve=>setTimeout(resolve,2000));` +
	`const telemetry={ua:navigator.userAgent,lg:navigator.language,hc:navigator.hardwareConcurrency||null,` +
	`dvm:navigator.deviceMemory||null,br_ow:outerWidth,br_oh:outerHeight,br_w:screen.width,br_h:screen.height,` +
	`rs_w:screen.availWidth,rs_h:screen.availHeight,rs_cd:screen.colorDepth,pr:devicePixelRatio,` +
	`tz:new Date().getTimezoneOffset(),tzp:Intl.DateTimeFormat().resolvedOptions().timeZone,vnd:navigator.vendor,` +
	`ckwa:String(navigator.cookieEnabled),str_ss:String(typeof sessionStorage!=='undefined'),` +
	`str_ls:String(typeof localStorage!=='undefined'),str_idb:String(typeof indexedDB!=='undefined'),` +
	`jset:Math.floor(Date.now()/1000)};` +
	`stage='datadome';const ddBody=new URLSearchParams({ddv:${scriptJson(SNCF_DATADOME_TAG_VERSION)},eventCounters:'[]',` +
	`jsType:'ch',ddk:${scriptJson(SNCF_DATADOME_PUBLIC_SITE_KEY)},request:'/',responsePage:'origin',cid:'null',` +
	`Referer:${scriptJson(SNCF_ORIGIN)},jsData:JSON.stringify(telemetry)});` +
	`const ddResponse=await fetch(${scriptJson(SNCF_DATADOME_ENDPOINT)},{method:'POST',credentials:'omit',headers:{` +
	`Accept:'application/json, text/plain, */*','Content-Type':'application/x-www-form-urlencoded'},` +
	`body:ddBody.toString()});if(!ddResponse.ok)throw new Error('datadome');const dd=await ddResponse.json();` +
	`const rawCookie=dd&&dd.status===200&&typeof dd.cookie==='string'&&dd.cookie.length<=${MAX_COOKIE_BYTES}` +
	`?dd.cookie:'';const pair=rawCookie.split(';')[0].trim();` +
	`if(!/^datadome=[A-Za-z0-9._~-]{20,4090}$/.test(pair))throw new Error('datadome');` +
	`document.cookie=rawCookie;const cookieDeadline=Date.now()+15000;` +
	`while(!document.cookie.split(';').some(value=>value.trim().startsWith('datadome='))&&` +
	`Date.now()<cookieDeadline)await new Promise(resolve=>setTimeout(resolve,100));` +
	`if(!document.cookie.split(';').some(value=>value.trim().startsWith('datadome=')))` +
	`throw new Error('datadome');stage='bff';` +
	`const response=await fetch(${scriptJson(SNCF_CONNECT_ITINERARIES_ENDPOINT)},{` +
	`method:'POST',credentials:'include',headers:${scriptJson(request.headers)},body:${scriptJson(request.body)}});` +
	`const body=await response.text();if(new TextEncoder().encode(body).byteLength>` +
	`${MAX_BFF_RESPONSE_BYTES})throw new Error('response');` +
	`send({kind:'bahnsparer-sncf-session-response',status:response.status,body});` +
	`}catch(_){send({kind:'bahnsparer-sncf-session-error',stage});}})();`
