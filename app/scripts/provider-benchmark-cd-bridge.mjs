import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { app, BrowserWindow, ipcMain, session } from 'electron'

const CD_ORIGIN = 'https://www.cd.cz'
const CD_ENTRY_URL = `${CD_ORIGIN}/en/spojeni-a-jizdenka/`
const CD_BASE_PATH = '/en/spojeni-a-jizdenka/'
const MESSAGE_CHANNEL = 'bahnsparer:cd-benchmark-message'
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const REQUEST_ID = /^[a-f0-9]{32}$/
const MAX_COMMAND_BYTES = 512 * 1024
const MAX_SCRIPT_BYTES = 256 * 1024
const MAX_MESSAGE_BYTES = 64 * 1024
const FORBIDDEN_PATH = /\/(?:eshop\/kosik|kosik|adds?|cart|basket|checkout|orders?|payments?|pay|purchases?|holds?)(?:\/|$)/i
const preload = fileURLToPath(new URL('./provider-benchmark-cd-preload.cjs', import.meta.url))
const trace = process.argv.includes('--trace')

const active = new Map()
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`)

const exactCdPage = rawUrl => {
	let url
	try {
		url = new URL(rawUrl)
	} catch {
		return false
	}
	if (url.protocol !== 'https:' || url.origin !== CD_ORIGIN || url.username || url.password ||
		url.port || url.search || url.hash || FORBIDDEN_PATH.test(url.pathname)) return false
	if (url.pathname === CD_BASE_PATH) return true
	if (url.pathname.startsWith(CD_BASE_PATH) && GUID.test(url.pathname.slice(CD_BASE_PATH.length))) return true
	for (const prefix of [
		`${CD_BASE_PATH}spojeni-tam/`,
		`${CD_BASE_PATH}volba-ceny/`,
		`${CD_BASE_PATH}cesta/`,
	]) {
		if (url.pathname.startsWith(prefix) && GUID.test(url.pathname.slice(prefix.length))) return true
	}
	return false
}

const allowedRequest = details => {
	let url
	try {
		url = new URL(details.url)
	} catch {
		return false
	}
	if (url.protocol !== 'https:' || url.origin !== CD_ORIGIN || url.username || url.password ||
		url.port || FORBIDDEN_PATH.test(url.pathname)) return false
	if (!['GET', 'HEAD', 'POST'].includes(details.method)) return false
	if (details.resourceType === 'mainFrame') return exactCdPage(details.url)
	return true
}

const clearSession = async browserSession => {
	await Promise.allSettled([
		browserSession.clearStorageData(),
		browserSession.clearCache(),
		browserSession.clearAuthCache(),
		browserSession.closeAllConnections(),
	])
}

const release = async entry => {
	if (entry.releasePromise) return entry.releasePromise
	entry.releasePromise = (async () => {
		active.delete(entry.id)
		if (!entry.window.isDestroyed()) entry.window.destroy()
		await clearSession(entry.browserSession)
	})()
	return entry.releasePromise
}

const emitEvent = (eventName, event) => send({ kind: 'event', eventName, event })

const pageDiagnostic = async entry => {
	if (entry.window.isDestroyed()) return { error: 'window-closed' }
	return entry.window.webContents.executeJavaScript(`(async () => {
		const result={};
		try {
			const journey=location.pathname.includes('/cesta/');
			const marker=journey?'mainForm = new AddServices.AddServicesForm':'new PriceSelection(model)';
			const sources=Array.from(document.scripts).map(script=>script.textContent||'')
				.filter(source=>source.includes('var model = ')&&source.includes(marker));
			result.modelSources=sources.length;
			if(sources.length!==1)return result;
			const source=sources[0];const end=source.indexOf(marker);
			const start=source.lastIndexOf('var model = ',end);const tail=source.slice(start+12,end);
			const jsonStart=tail.search(/[\\[{]/);let depth=0;let inString=false;let escaped=false;let jsonEnd=-1;
			for(let index=jsonStart;index<tail.length;index+=1){const char=tail[index];
				if(inString){if(escaped)escaped=false;else if(char==='\\\\')escaped=true;else if(char==='"')inString=false;continue;}
				if(char==='"'){inString=true;continue;}if(char==='{'||char==='[')depth+=1;
				else if(char==='}'||char===']'){depth-=1;if(depth===0){jsonEnd=index;break;}}
			}
			result.modelOffsets={start,end,jsonStart,jsonEnd};
			if(start<0||end<0||jsonStart<0||jsonEnd<0)return result;
			const model=JSON.parse(tail.slice(jsonStart,jsonEnd+1));
			result.modelKeys=Object.keys(model).sort();
			if(journey){
				result.onlyReservation=model.onlyReservation;
				result.tickets=model.tickets?{isPartialRoute:model.tickets.isPartialRoute,price:model.tickets.price,
					tickets:Array.isArray(model.tickets.tickets)?model.tickets.tickets.map(ticket=>({
						title:ticket&&ticket.title,obligatoryTrains:ticket&&ticket.obligatoryTrains,
					})):null}:null;
				result.connList=model.connList?{list:Array.isArray(model.connList.list)?model.connList.list.map(connection=>({
					id:connection&&connection.id,remarks:connection&&connection.remarks,
					trains:Array.isArray(connection&&connection.trains)?connection.trains.map(train=>({
						fromSR70:train&&train.fromSR70,toSr70:train&&train.toSr70,depDate:train&&train.depDate,
						arrDate:train&&train.arrDate,depTime:train&&train.depTime,arrTime:train&&train.arrTime,
						trainNum:train&&train.trainNum,trainTypeAndNum:train&&train.trainTypeAndNum,
					})):null,
				})):null}:null;
				result.reservations=model.serviceReservation&&Array.isArray(model.serviceReservation.trainsThere)
					?model.serviceReservation.trainsThere.map(item=>({from:item&&item.from,to:item&&item.to,
						departure:item&&item.departure,arrival:item&&item.arrival,train:item&&item.train,
						price:item&&item.price,passengersCount:item&&item.passengersCount,
						reservationTypeID:item&&item.reservationTypeID,hasPriceOffer:item&&item.hasPriceOffer})):null;
				result.buttons=Array.from(document.querySelectorAll('button')).map(button=>(button.innerText||button.textContent||'').trim())
					.filter(Boolean).slice(0,40);
				result.cartLinks=Array.from(document.querySelectorAll('a[href*="/eshop/kosik"]')).map(link=>({
					href:new URL(link.href,location.href).pathname,text:(link.innerText||link.textContent||'').trim(),
				})).slice(0,8);
			}else{
				result.offers=Array.isArray(model.offers)?model.offers.map(offer=>({
					price:offer&&offer.price,index:offer&&offer.index,offerType:offer&&offer.offerType,
					type:offer&&offer.type,headSimple:offer&&offer.headSimple,
					priceDataRows:Array.isArray(offer&&offer.priceDataRows)?offer.priceDataRows:[],
				})):null;
				const selected=Array.isArray(model.offers)?model.offers.find(offer=>
					offer&&offer.headSimple==='2nd class ticket'):null;
				if(selected&&Number.isInteger(selected.index)){
					const response=await fetch('${CD_ENTRY_URL}PriceSelectionDocumentConditions/?offerIndex='+
						encodeURIComponent(String(selected.index)),{credentials:'include',headers:{Accept:'application/json'}});
					result.conditionStatus=response.status;
					const rows=await response.json();
					result.conditionRows=Array.isArray(rows)?rows.map(row=>({
						priceHal:row&&row.priceHal,itemTitle:row&&row.itemTitle,itemValidity:row&&row.itemValidity,
						documentConditions:Array.isArray(row&&row.documentConditions)?row.documentConditions:[],
					})):null;
				}
				const cards=Array.from(document.querySelectorAll('.ticket-options__ticket'));
				result.cards=cards.length;
				result.cardTexts=cards.map(card=>(card.innerText||card.textContent||'').trim().slice(0,500));
				result.cardButtons=cards.map(card=>Array.from(card.querySelectorAll('button')).map(button=>({
					text:(button.innerText||button.textContent||'').trim(),bind:button.getAttribute('data-bind'),
					disabled:button.disabled,
				})));
			}
		} catch(error) { result.error=String(error&&error.message||error).slice(0,160); }
		return result;
	})()`, true)
}

const open = command => {
	const options = command.options
	if (!options || options.url !== CD_ENTRY_URL || options.hidden !== true ||
		options.persistWebViewData !== true || options.openBlankTargetInWebView !== true) {
		throw new Error('invalid CD benchmark browser options')
	}
	const id = randomBytes(16).toString('hex')
	const partition = `bahnsparer-cd-benchmark-${process.pid}-${id}`
	const browserSession = session.fromPartition(partition, { cache: false })
	browserSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
	browserSession.setPermissionCheckHandler(() => false)
	browserSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
		callback({ cancel: !allowedRequest(details) })
	})
	const window = new BrowserWindow({
		show: false,
		width: 1_440,
		height: 900,
		webPreferences: {
			partition,
			preload,
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			webSecurity: true,
			allowRunningInsecureContent: false,
			backgroundThrottling: false,
			spellcheck: false,
		},
	})
	const entry = { id, window, browserSession, releasePromise: null }
	active.set(id, entry)
	window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
	window.webContents.on('will-navigate', (event, url) => {
		if (exactCdPage(url)) return
		event.preventDefault()
		emitEvent('urlChangeEvent', { id, url })
	})
	window.webContents.on('will-redirect', (event, url) => {
		if (exactCdPage(url)) return
		event.preventDefault()
		emitEvent('urlChangeEvent', { id, url })
	})
	for (const eventName of ['did-navigate', 'did-navigate-in-page']) {
		window.webContents.on(eventName, (_event, url) => {
			emitEvent('urlChangeEvent', { id, url })
		})
	}
	window.webContents.on('did-finish-load', () => {
		emitEvent('browserPageLoaded', { id, url: window.webContents.getURL() })
	})
	window.webContents.on('did-fail-load', (_event, _code, _description, url, isMainFrame) => {
		if (isMainFrame) emitEvent('closeEvent', { id, url })
	})
	window.webContents.on('render-process-gone', () => {
		emitEvent('closeEvent', { id, url: window.webContents.getURL() })
		void release(entry)
	})
	window.on('closed', () => {
		emitEvent('closeEvent', { id, url: '' })
		void release(entry)
	})
	void window.loadURL(CD_ENTRY_URL).catch(() => {
		emitEvent('closeEvent', { id, url: CD_ENTRY_URL })
		void release(entry)
	})
	return { id }
}

const executeScript = async command => {
	const entry = active.get(command.browserId)
	if (!entry || entry.window.isDestroyed()) throw new Error('CD benchmark browser is closed')
	if (typeof command.code !== 'string' || Buffer.byteLength(command.code, 'utf8') > MAX_SCRIPT_BYTES ||
		!command.code.startsWith('void (async () => {') ||
		!command.code.includes("providerId:'cd'")) throw new Error('invalid CD benchmark script')
	const currentUrl = entry.window.webContents.getURL()
	if (!exactCdPage(currentUrl)) throw new Error('CD benchmark page is not allowed')
	await entry.window.webContents.executeJavaScript(command.code, true)
}

const close = async command => {
	const entry = active.get(command.browserId)
	if (entry) await release(entry)
}

const handle = async command => {
	if (!command || typeof command !== 'object' || Array.isArray(command) ||
		typeof command.id !== 'string' || !REQUEST_ID.test(command.id)) {
		throw new Error('invalid benchmark command')
	}
	if (command.kind === 'open') return open(command)
	if (command.kind === 'executeScript') {
		await executeScript(command)
		return null
	}
	if (command.kind === 'close') {
		await close(command)
		return null
	}
	if (command.kind === 'shutdown') {
		await Promise.all([...active.values()].map(release))
		return { shutdown: true }
	}
	throw new Error('unsupported benchmark command')
}

const main = async () => {
	await app.whenReady()
	app.on('window-all-closed', () => {
		// The long-lived bridge owns the process; every quote intentionally closes its only window.
	})
	app.on('certificate-error', (event, _webContents, _url, _error, _certificate, callback) => {
		event.preventDefault()
		callback(false)
	})
	ipcMain.on(MESSAGE_CHANNEL, (event, value) => {
		const entry = [...active.values()].find(candidate => candidate.window.webContents === event.sender)
		if (!entry) return
		let encoded
		try {
			encoded = JSON.stringify(value)
		} catch {
			return
		}
		if (Buffer.byteLength(encoded, 'utf8') > MAX_MESSAGE_BYTES) return
		const message = JSON.parse(encoded)
		void (async () => {
			if (trace && message?.detail?.kind === 'bahnsparer-cd-quote-error') {
				let diagnostic
				try { diagnostic = await pageDiagnostic(entry) } catch (error) {
					diagnostic = { error: error instanceof Error ? error.message.slice(0, 160) : 'diagnostic failed' }
				}
				send({ kind: 'diagnostic', diagnostic })
			}
			emitEvent('messageFromWebview', { id: entry.id, ...message })
		})()
	})
	send({ kind: 'ready' })
	const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
	for await (const line of input) {
		let command
		let id = ''
		try {
			if (Buffer.byteLength(line, 'utf8') > MAX_COMMAND_BYTES) throw new Error('benchmark command is too large')
			command = JSON.parse(line)
			id = typeof command?.id === 'string' ? command.id : ''
			const result = await handle(command)
			send({ kind: 'response', id, result })
			if (result?.shutdown === true) break
		} catch (error) {
			send({
				kind: 'response', id,
				error: error instanceof Error ? error.message.slice(0, 240) : 'benchmark command failed',
			})
		}
	}
	await Promise.all([...active.values()].map(release))
	app.quit()
}

void main().catch(error => {
	process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
	app.exit(1)
})
