import { proposalExpiryMs } from '../src/lib/seller-pkp-fare.js'
import { plainObject } from './provider-benchmark-android-http-client-device.js'

type Fields = Record<string, unknown> | null

const fields = (value: unknown): Fields => plainObject(value) ? value : null

const arrayLength = (value: unknown): number | null => Array.isArray(value) ? value.length : null

const mapFields = <T>(value: unknown, map: (item: Fields) => T): T[] | null =>
	Array.isArray(value) ? value.map(item => map(fields(item))) : null

const summarizeTrain = (train: Fields) => ({
	number: train?.nrPociagu,
	category: train?.kategoriaPociagu,
	from: train?.stacjaWyjazdu,
	to: train?.stacjaPrzyjazdu,
	departure: train?.dataWyjazdu,
	arrival: train?.dataPrzyjazdu,
	remarks: train?.uwagi,
})

const summarizeConnections = (root: Fields) => ({
	connections: arrayLength(root?.polaczenia),
	errors: arrayLength(root?.bledy),
	trains: mapFields(root?.polaczenia, connection => mapFields(connection?.pociagi, summarizeTrain)),
})

const summarizePassenger = (passenger: Fields) => ({
	discount: passenger?.kodZakupowyZnizki,
	ticket: passenger?.cenaBilet,
	reservation: passenger?.cenaRezerwacja,
})

const summarizeDescription = (description: Fields) => ({
	code: description?.kodOferty,
	name: description?.nazwaOferty,
})

/** Seconds until PKP's offer expires, read the way the fare parser reads it (CET or CEST). */
const expiresInSeconds = (value: unknown): number | null => {
	const expiry = proposalExpiryMs(value)
	return expiry === null ? null : Math.round((expiry - Date.now()) / 1000)
}

const noRefund = (value: unknown): boolean => typeof value === 'string' && /niemo\u017cliw/i.test(value)

const summarizeOffer = (offer: Fields) => ({
	class: offer?.klasa,
	placeType: offer?.rodzajMiejscaKod,
	amount: offer?.cena,
	error: offer?.blad,
	messageCode: offer?.komunikatKod,
	returnable: offer?.czyPropozycjaZwrotna,
	exchangeable: offer?.czyPropozycjaWymienialna,
	offer: offer?.oferta,
	flexibility: offer?.elastycznosc,
	codes: offer?.kodyOfert,
	descriptions: mapFields(offer?.opisyOfert, summarizeDescription),
	passengers: mapFields(offer?.podrozni, summarizePassenger),
	expiresInSeconds: expiresInSeconds(offer?.dataWaznosciPropozycji),
	noRefund: noRefund(offer?.zwrotInfo),
})

const summarizeOffers = (root: Fields) => ({
	cache: root?.cache,
	errors: arrayLength(root?.bledy),
	offers: mapFields(root?.ceny, summarizeOffer),
})

/** Print a compact outline of one PKP search or sale response for collector debugging. */
export const tracePkpResponse = (path: string, body: string): void => {
	let decoded: unknown
	try {
		decoded = JSON.parse(body) as unknown
	} catch {
		process.stdout.write(`[pkp-android] ${path} non-json\n`)
		return
	}
	const root = fields(decoded)
	if (path.endsWith('/Pociagi')) {
		process.stdout.write(`[pkp-android] Pociagi ${JSON.stringify(summarizeConnections(root))}\n`)
		return
	}
	process.stdout.write(`[pkp-android] Sprzedaz ${JSON.stringify(summarizeOffers(root))}\n`)
}
