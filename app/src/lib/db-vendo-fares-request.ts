// Request shapes for the Vendo fare endpoints. Split from db-vendo-fares.ts,
// which sends them.

import type { FareRequestExtras } from './db-api.js'
import type { JsonObject } from './db-vendo-fares-json.js'
import type { BahnCard, FareOptions, ProductKey, Traveller } from './types.js'

const VENDO_VERSION = '26.9.0'

const uuid = (): string => {
	const hex = (): string => Math.floor(Math.random() * 16).toString(16)
	return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replaceAll(/[xy]/g, token => {
		const value = token === 'x' ? Number.parseInt(hex(), 16) : (Number.parseInt(hex(), 16) & 0x3) | 0x8
		return value.toString(16)
	})
}

export const headersFor = (media: string): Record<string, string> => ({
	Accept: media,
	'Accept-Language': 'de',
	'Content-Type': media,
	'User-Agent': 'Bahnsparer',
	'X-App-Version': VENDO_VERSION,
	'X-Correlation-ID': `${uuid()}_${uuid()}`,
})

const BAHNCARDS: Record<BahnCard, string> = {
	BC25_2: 'BAHNCARD25 KLASSE_2',
	BC25_1: 'BAHNCARD25 KLASSE_1',
	BC50_2: 'BAHNCARD50 KLASSE_2',
	BC50_1: 'BAHNCARD50 KLASSE_1',
	BCB25_2: 'BAHNCARDBUSINESS25 KLASSE_2',
	BCB25_1: 'BAHNCARDBUSINESS25 KLASSE_1',
	BCB50_2: 'BAHNCARDBUSINESS50 KLASSE_2',
	BCB50_1: 'BAHNCARDBUSINESS50 KLASSE_1',
	VC_AT: 'A-VORTEILSCARD KLASSENLOS',
	KTO_AT: 'KLIMATICKET_OE KLASSE_2',
	HT_CH: 'CH-HALBTAXABO_OHNE_RAILPLUS KLASSENLOS',
	GA_CH_2: 'CH-GENERAL-ABONNEMENT KLASSE_2',
	GA_CH_1: 'CH-GENERAL-ABONNEMENT KLASSE_1',
	NS40_NL: 'NL-40_OHNE_RAILPLUS KLASSENLOS',
	NS100_NL: 'NL-100 KLASSENLOS',
}

const travellerType = (traveller: Traveller): string => (
	traveller.type === 'KIND' ? 'FAMILIENKIND' : traveller.type
)

const discountsOf = (traveller: Traveller, isPerson: boolean): string[] => {
	if (traveller.bahncard) {
		return [BAHNCARDS[traveller.bahncard]]
	}
	return isPerson ? ['KEINE_ERMAESSIGUNG KLASSENLOS'] : []
}

const vendoTraveller = (traveller: Traveller): JsonObject => {
	const isPerson = traveller.type !== 'HUND'
	return {
		reisendenTyp: travellerType(traveller),
		ermaessigungen: discountsOf(traveller, isPerson),
		...(typeof traveller.age === 'number' ? { alter: traveller.age } : {}),
	}
}

const PRODUCT_CODES: Record<ProductKey, string> = {
	ICE: 'HOCHGESCHWINDIGKEITSZUEGE',
	EC_IC: 'INTERCITYUNDEUROCITYZUEGE',
	IR: 'INTERREGIOUNDSCHNELLZUEGE',
	REGIONAL: 'NAHVERKEHRSONSTIGEZUEGE',
	SBAHN: 'SBAHNEN',
	BUS: 'BUSSE',
	SCHIFF: 'SCHIFFE',
	UBAHN: 'UBAHN',
	TRAM: 'STRASSENBAHN',
	ANRUFPFLICHTIG: 'ANRUFPFLICHTIGEVERKEHRE',
}

const productsFor = (products: ProductKey[]): string[] => {
	const selected: ProductKey[] = products.length > 0 ? products : ['ICE']
	return selected.length === Object.keys(PRODUCT_CODES).length
		? ['ALL']
		: selected.map(product => PRODUCT_CODES[product])
}

export const requestBody = (
	from: string,
	to: string,
	isoDateTime: string,
	options: FareOptions,
	extras: FareRequestExtras = {},
): string => {
	const travellers: JsonObject[] = options.travellers.map(vendoTraveller)
	const wish: JsonObject = {
		abgangsLocationId: from,
		alternativeHalteBerechnung: true,
		verkehrsmittel: productsFor(options.products),
		zeitWunsch: {
			reiseDatum: isoDateTime,
			zeitPunktArt: options.arriveBy ? 'ANKUNFT' : 'ABFAHRT',
		},
		zielLocationId: to,
	}
	if (options.bikeCarriage) {
		wish.fahrradmitnahme = true
	}
	if (options.minTransferMinutes !== null) {
		wish.minUmstiegsdauer = options.minTransferMinutes
	}
	if (options.maxTransfers !== null) {
		wish.maxUmstiege = options.maxTransfers
	}
	if (options.via.length > 0) {
		wish.viaLocations = options.via.map(stop => ({
			locationId: stop.id,
			...(stop.dwellMinutes === null ? {} : { minUmstiegsdauer: stop.dwellMinutes }),
		}))
	}
	return JSON.stringify({
		autonomeReservierung: false,
		einstiegsTypList: ['STANDARD'],
		fahrverguenstigungen: {
			deutschlandTicketVorhanden: extras.deutschlandTicketOwned === true,
			nurDeutschlandTicketVerbindungen: options.deutschlandTicketOnly,
		},
		klasse: options.firstClass ? 'KLASSE_1' : 'KLASSE_2',
		reiseHin: { wunsch: wish },
		reisendenProfil: { reisende: travellers },
		reservierungsKontingenteVorhanden: false,
	})
}

export const reconBody = (refreshToken: string, options: FareOptions): string => JSON.stringify({
	autonomeReservierung: false,
	einstiegsTypList: ['STANDARD'],
	fahrverguenstigungen: {
		deutschlandTicketVorhanden: false,
		nurDeutschlandTicketVerbindungen: false,
	},
	klasse: options.firstClass ? 'KLASSE_1' : 'KLASSE_2',
	verbindungHin: { kontext: refreshToken },
	reisendenProfil: { reisende: options.travellers.map(vendoTraveller) },
	reservierungsKontingenteVorhanden: false,
})
