// Fare offers inside a Vendo recon answer. Split from db-vendo-fares.ts.

import { bahncardSavingParts } from './db-api-bahncard-saving.js'
import { numberOf, objectOf, objectsOf, textOf, type JsonObject } from './db-vendo-fares-json.js'
import type { FareOffer } from './types.js'

const NEEDS_SECOND_CLASS = /(nur mit einem fahrausweis der 2\.\s*klasse|vorliegen eines 2\.\s*klasse)/i
const UPGRADE_NAME = /(upgrade|\u00fcbergang)/i
const ACCEPTS_DEUTSCHLAND_TICKET = /g\u00fcltig(?:\s+nur)?\s+mit\s+(?:einem\s+)?deutschland-?ticket/i
const REJECTS_DEUTSCHLAND_TICKET = /(?:nicht\s+g\u00fcltig|ausgeschlossen|kein(?:e[msrn]?)?)\s+[^.]{0,40}deutschland-?ticket/i

const savingOf = (texts: string[]): number | null => {
	for (const text of texts) {
		const saving = bahncardSavingParts(text)
		if (saving) {
			return Number(`${saving.euros.replaceAll('.', '')}.${saving.cents}`)
		}
	}
	return null
}

const ticketOffer = (wrapper: JsonObject): FareOffer | null => {
	const raw = objectOf(wrapper.reisePosition)
	const name = textOf(raw?.name)
	const price = numberOf(objectOf(raw?.preis)?.betrag)
	if (!raw || !name || price === null) {
		return null
	}
	const conditions = objectsOf(raw.konditionen)
		.map(condition => textOf(condition.textKurz) ?? textOf(condition.details) ?? '')
		.filter(Boolean)
	const className = textOf(objectOf(wrapper.lupKategorien)?.klasse) ??
		textOf(objectsOf(raw.nutzungsInformationen)[0]?.klasse)
	const searchable = [name, ...conditions].join(' ')
	const requiresSecondClassTicket = NEEDS_SECOND_CLASS.test(searchable) || UPGRADE_NAME.test(name)
	return {
		name,
		firstClass: className === 'KLASSE_1',
		price,
		conditions,
		regionalEvidence: {
			itinerary: null,
			currency: textOf(objectOf(raw.preis)?.waehrung),
			partyKey: '',
			coverageKnown: Array.isArray(wrapper.teilpreisInformationen),
			classKnown: className === 'KLASSE_1' || className === 'KLASSE_2',
			explicitlyUnavailable: raw.angebotAbgelaufen === true ||
				(typeof raw.buchbarkeit === 'string' && raw.buchbarkeit !== 'BUCHBAR'),
			conditions: objectsOf(raw.konditionen).map(condition => ({
				shortText: textOf(condition.textKurz) ?? textOf(condition.bezeichnung) ?? '',
				longText: textOf(condition.details) ?? textOf(condition.textLang) ?? '',
				type: textOf(condition.typ) ?? '',
			})),
		},
		partial: objectsOf(wrapper.teilpreisInformationen).length > 0,
		requiresSecondClassTicket,
		acceptsDeutschlandTicketAsBase: requiresSecondClassTicket &&
			ACCEPTS_DEUTSCHLAND_TICKET.test(searchable) && !REJECTS_DEUTSCHLAND_TICKET.test(searchable),
		bahncardSaving: savingOf([
			...conditions,
			...objectsOf(objectOf(raw.streichpreis)?.konditionen)
				.map(condition => textOf(condition.textKurz) ?? textOf(condition.details) ?? ''),
		]),
		isBahnCardOffer: false,
	}
}

const bahncardOffer = (value: unknown): FareOffer | null => {
	const raw = objectOf(value)
	const name = textOf(raw?.anzeigeName)
	const price = numberOf(objectOf(raw?.preis)?.betrag)
	if (!raw || !name || price === null) {
		return null
	}
	const conditions = objectsOf(raw.anzeigeTexte)
		.map(condition => textOf(condition.textKurz) ?? textOf(condition.textLang) ?? '')
		.filter(Boolean)
	return {
		name,
		firstClass: raw.klasse === 'KLASSE_1',
		price,
		conditions,
		partial: false,
		requiresSecondClassTicket: false,
		bahncardSaving: savingOf(conditions),
		isBahnCardOffer: true,
	}
}

/** The ticket and BahnCard offers one node of the answer carries itself. */
const offersAt = (raw: JsonObject): FareOffer[] => [
	objectOf(raw.reisePosition)?.name ? ticketOffer(raw) : null,
	raw.bahncardInfo ? bahncardOffer(raw.bahncardInfo) : null,
].filter((offer): offer is FareOffer => offer !== null)

const isUnverifiedChain = (node: JsonObject): boolean => {
	const category = textOf(node.klammerTyp) ?? textOf(node.typ)
	const issuer = textOf(node.issuer) ?? textOf(objectOf(node.reisePosition)?.issuer)
	return category === 'REISEKETTE' || issuer?.toUpperCase() === 'FLIXTRAIN'
}

/** Every offer anywhere in the answer, depth first, in document order. */
const collectOffers = (node: unknown, offers: FareOffer[]): void => {
	if (Array.isArray(node)) {
		for (const child of node) {
			collectOffers(child, offers)
		}
		return
	}
	const raw = objectOf(node)
	if (!raw || isUnverifiedChain(raw)) {
		return
	}
	offers.push(...offersAt(raw))
	for (const child of Object.values(raw)) {
		collectOffers(child, offers)
	}
}

const offerKey = (offer: FareOffer): string =>
	`${offer.name}|${offer.firstClass}|${offer.price}|${offer.isBahnCardOffer}|` +
	JSON.stringify([offer.regionalEvidence?.itinerary, offer.regionalEvidence?.explicitlyUnavailable])

export const fareOffersOf = (value: unknown): FareOffer[] => {
	const offers: FareOffer[] = []
	collectOffers(value, offers)
	const seen = new Set<string>()
	return offers.filter(offer => {
		const key = offerKey(offer)
		if (seen.has(key)) {
			return false
		}
		seen.add(key)
		return true
	})
}
