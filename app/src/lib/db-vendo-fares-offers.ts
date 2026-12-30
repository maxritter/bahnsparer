// Fare offers inside a Vendo recon answer. Split from db-vendo-fares.ts.

import { bahncardSavingParts } from './db-api-bahncard-saving.js'
import {
	acceptsDeutschlandTicketText, isNonPassengerAddonOffer, requiresSecondClassTicket,
} from './db-offer-rules.js'
import { numberOf, objectOf, objectsOf, textOf, type JsonObject } from './db-vendo-fares-json.js'
import { isFlixLeg } from './flix-db-fares.js'
import type { FlixTicketQuote } from './flix-ticket-quote.js'
import { fareQuoteItinerary, type Connection, type FareOffer, type FareOptions, type Leg } from './types.js'

const savingOf = (texts: string[]): number | null => {
	for (const text of texts) {
		const saving = bahncardSavingParts(text)
		if (saving) {
			return Number(`${saving.euros.replaceAll('.', '')}.${saving.cents}`)
		}
	}
	return null
}

const ticketOffer = (wrapper: JsonObject, extraConditions: readonly string[] = []): FareOffer | null => {
	const raw = objectOf(wrapper.reisePosition)
	const name = textOf(raw?.name)
	const price = numberOf(objectOf(raw?.preis)?.betrag)
	if (!raw || !name || price === null || isNonPassengerAddonOffer(name)) {
		return null
	}
	const conditions = [
		...objectsOf(raw.konditionen)
			.map(condition => textOf(condition.textKurz) ?? textOf(condition.details) ?? '')
			.filter(Boolean),
		...extraConditions,
	]
	const className = textOf(objectOf(wrapper.lupKategorien)?.klasse) ??
		textOf(objectsOf(raw.nutzungsInformationen)[0]?.klasse)
	const firstClass = className === 'KLASSE_1'
	const searchable = [name, ...conditions].join(' ')
	const upgradeOnly = requiresSecondClassTicket(firstClass, name, conditions)
	return {
		name,
		firstClass,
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
		requiresSecondClassTicket: upgradeOnly,
		acceptsDeutschlandTicketAsBase: upgradeOnly && acceptsDeutschlandTicketText(searchable),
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
const offersAt = (raw: JsonObject, inheritedConditions: readonly string[] = []): FareOffer[] => [
	objectOf(raw.reisePosition)?.name ? ticketOffer(raw, inheritedConditions) : null,
	raw.bahncardInfo ? bahncardOffer(raw.bahncardInfo) : null,
].filter((offer): offer is FareOffer => offer !== null)

const verbundConditionTexts = (raw: JsonObject): string[] =>
	objectsOf(raw.verbundKonditionen)
		.map(condition => (textOf(condition.bezeichnung) ?? textOf(condition.textKurz) ?? textOf(condition.textLang) ?? '').trim())
		.filter(Boolean)

const isUnverifiedChain = (node: JsonObject): boolean => {
	const category = textOf(node.klammerTyp) ?? textOf(node.typ)
	const nested = objectOf(node.reisePosition)
	const issuer = textOf(node.ausgebendeBahnCode) ?? textOf(node.issuer) ??
		textOf(nested?.ausgebendeBahnCode) ?? textOf(nested?.issuer)
	return category === 'REISEKETTE' || issuer?.toUpperCase() === 'FLIXTRAIN' ||
		objectOf(node.reisekettenAngebot) !== null
}

/** Every offer anywhere in the answer, depth first, in document order. */
const collectOffers = (node: unknown, offers: FareOffer[], inheritedConditions: readonly string[] = []): void => {
	if (Array.isArray(node)) {
		for (const child of node) {
			collectOffers(child, offers, inheritedConditions)
		}
		return
	}
	const raw = objectOf(node)
	if (!raw || isUnverifiedChain(raw)) {
		return
	}
	const ownVerbund = verbundConditionTexts(raw)
	const nextConditions = ownVerbund.length > 0 ? [...inheritedConditions, ...ownVerbund] : inheritedConditions
	offers.push(...offersAt(raw, nextConditions))
	for (const child of Object.values(raw)) {
		collectOffers(child, offers, nextConditions)
	}
}

const offerKey = (offer: FareOffer): string =>
	`${offer.name}|${offer.firstClass}|${offer.price}|${offer.isBahnCardOffer}|` +
	JSON.stringify([offer.regionalEvidence?.itinerary, offer.regionalEvidence?.explicitlyUnavailable])

const deduplicateOffers = (offers: FareOffer[]): FareOffer[] => {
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

export const fareOffersOf = (value: unknown): FareOffer[] => {
	const offers: FareOffer[] = []
	collectOffers(value, offers)
	return deduplicateOffers(offers)
}

const euroAmount = (value: unknown): number | null => {
	const money = objectOf(value)
	const price = numberOf(money?.betrag)
	return money?.waehrung === 'EUR' && price !== null && Number.isFinite(price) && price >= 0 ? price : null
}

const hasPaymentMethods = (raw: JsonObject): boolean =>
	Array.isArray(raw.zulaessigeZahlungsarten) &&
	raw.zulaessigeZahlungsarten.some(method => typeof method === 'string' && method.trim().length > 0)

const vendoUnavailable = (raw: JsonObject): boolean =>
	raw.angebotAbgelaufen === true ||
	raw.preisunterdrueckung === true ||
	raw.nurMitAGBuchbar === true ||
	raw.nurMitAgBuchbar === true ||
	(typeof raw.buchbarkeit === 'string' && raw.buchbarkeit !== 'BUCHBAR')

const rawConditionTexts = (value: unknown): string[] => [...new Set(
	objectsOf(value)
		.map(condition => (textOf(condition.textKurz) ?? textOf(condition.bezeichnung) ?? textOf(condition.details) ?? textOf(condition.textLang) ?? '').trim())
		.filter(Boolean),
)]

const evidenceConditionsOf = (value: unknown): Array<{ shortText: string, longText: string, type: string }> =>
	objectsOf(value).map(condition => ({
		shortText: textOf(condition.textKurz) ?? textOf(condition.bezeichnung) ?? '',
		longText: textOf(condition.details) ?? textOf(condition.textLang) ?? '',
		type: textOf(condition.typ) ?? '',
	}))

const issuerOf = (raw: JsonObject): string => {
	const code = (textOf(raw.ausgebendeBahnCode) ?? textOf(raw.issuer) ?? '').trim()
	if (code.toUpperCase() === 'FLIXTRAIN') {
		return 'FlixTrain'
	}
	return code || 'DB'
}

const isFlixIssuer = (issuer: string): boolean => issuer === 'FlixTrain'

const sameTransferStop = (before: Leg, after: Leg): boolean =>
	before.to === after.from && (!before.toExtId || !after.fromExtId || before.toExtId === after.fromExtId)

const coversLeg = (leg: Leg, issuer: string): boolean =>
	isFlixLeg(leg) ? isFlixIssuer(issuer) : !isFlixIssuer(issuer)

const coversJourney = (legs: Leg[], parts: FlixTicketQuote['parts']): boolean => {
	if (legs.length === 0 || parts.length === 0) {
		return false
	}
	let next = 0
	for (const part of parts) {
		if (!part.from || !part.to || legs[next]?.from !== part.from) {
			return false
		}
		const end = legs.findIndex((leg, index) => index >= next && leg.to === part.to)
		if (end < next || !legs.slice(next, end + 1).every((leg, index) =>
			coversLeg(leg, part.issuer) && (next + index === 0 || sameTransferStop(legs[next + index - 1], leg)))) {
			return false
		}
		next = end + 1
	}
	return next === legs.length
}

interface VendoFlixCandidate {
	quote: FlixTicketQuote
	name: string
	firstClass: boolean
	conditions: string[]
	evidenceConditions: Array<{ shortText: string, longText: string, type: string }>
	coverageKnown: boolean
	unavailable: boolean
}

const parseDirectFlixCandidate = (
	wrapper: JsonObject,
	connection: Connection,
	trainLegs: Leg[],
	istTeilpreis: boolean,
	overallClass: string | null,
): VendoFlixCandidate | null => {
	const raw = objectOf(wrapper.reisePosition)
	if (!raw || !isFlixIssuer(issuerOf(raw))) {
		return null
	}
	const name = textOf(raw.name)
	const price = euroAmount(raw.preis)
	const typ = textOf(raw.typ)
	const className = textOf(objectOf(wrapper.lupKategorien)?.klasse) ??
		textOf(objectsOf(raw.nutzungsInformationen)[0]?.klasse)
	if (!name || price === null || (typ && typ !== 'REISEANGEBOT') ||
		(className !== 'KLASSE_1' && className !== 'KLASSE_2')) {
		return null
	}
	const bounds = objectsOf(raw.raeumlicheGueltigkeiten)[0]
	const direct = connection.legs.length === 1 && trainLegs.length === 1 && isFlixLeg(trainLegs[0])
		? trainLegs[0] : undefined
	const from = textOf(bounds?.abgangsOrt) ?? direct?.from
	const to = textOf(bounds?.ankunftsOrt) ?? direct?.to
	if (!from || !to) {
		return null
	}
	const conditions = rawConditionTexts(raw.konditionen)
	const firstClass = className === 'KLASSE_1'
	const part: FlixTicketQuote['parts'][number] = {
		issuer: 'FlixTrain', name, price, firstClass, from, to, conditions,
	}
	const hasPartialInfo = objectsOf(wrapper.teilpreisInformationen).length > 0
	const covered = bounds ? coversJourney(trainLegs, [part]) : Boolean(direct)
	const complete = !istTeilpreis && !hasPartialInfo && covered
	const mixedClass = overallClass === 'KLASSENMIX'
	const unavailable = vendoUnavailable(raw)
	const confirmedBookable = hasPaymentMethods(raw) || raw.anonymBuchbar === true
	const bookable = complete && !mixedClass && !unavailable && !trainLegs.some(leg => leg.cancelled) && confirmedBookable
	return {
		quote: { price, partial: !complete, mixedClass, bookable, parts: [part] },
		name,
		firstClass,
		conditions,
		evidenceConditions: evidenceConditionsOf(raw.konditionen),
		coverageKnown: Array.isArray(wrapper.teilpreisInformationen) || bounds !== undefined,
		unavailable,
	}
}

const parseChainPart = (entry: JsonObject): { part: FlixTicketQuote['parts'][number], raw: JsonObject } | null => {
	const raw = objectOf(objectOf(entry.standard)?.reisekettenReisePosition)
	if (!raw) {
		return null
	}
	const name = textOf(raw.name)
	const price = euroAmount(raw.preis)
	const typ = textOf(raw.typ)
	const bounds = objectsOf(raw.raeumlicheGueltigkeiten)[0]
	const from = textOf(bounds?.abgangsOrt)
	const to = textOf(bounds?.ankunftsOrt)
	const className = textOf(objectsOf(raw.nutzungsInformationen)[0]?.klasse)
	if (!name || price === null || !from || !to || (typ && typ !== 'REISEANGEBOT') ||
		(className !== 'KLASSE_1' && className !== 'KLASSE_2')) {
		return null
	}
	return {
		raw,
		part: {
			issuer: issuerOf(raw),
			name,
			price,
			firstClass: className === 'KLASSE_1',
			from,
			to,
			conditions: rawConditionTexts(raw.konditionen),
		},
	}
}

const parseChainCandidate = (
	chain: JsonObject,
	trainLegs: Leg[],
	istTeilpreis: boolean,
	overallClass: string | null,
): VendoFlixCandidate | null => {
	const info = objectOf(chain.reisekettenInformationen)
	const totalPrice = euroAmount(info?.preis)
	const entries = objectsOf(objectOf(chain.hinfahrt)?.reisekette)
	if (!info || totalPrice === null || entries.length === 0) {
		return null
	}
	const parsed = entries.map(parseChainPart)
	if (!parsed.every((item): item is NonNullable<typeof item> => item !== null)) {
		return null
	}
	const parts = parsed.map(item => item.part)
	if (!parts.some(part => isFlixIssuer(part.issuer))) {
		return null
	}
	const rawParts = parsed.map(item => item.raw)
	const complete = !istTeilpreis && coversJourney(trainLegs, parts)
	const mixedClass = overallClass === 'KLASSENMIX' || new Set(parts.map(part => part.firstClass)).size > 1
	const totalsMatch = Math.round(totalPrice * 100) ===
		parts.reduce((sum, part) => sum + Math.round(part.price * 100), 0)
	const unavailable = vendoUnavailable(info) || rawParts.some(vendoUnavailable)
	const confirmedBookable = info.anonymBuchbar === true || hasPaymentMethods(info) ||
		rawParts.every(raw => raw.anonymBuchbar === true || hasPaymentMethods(raw))
	const bookable = complete && !mixedClass && totalsMatch && !unavailable &&
		!trainLegs.some(leg => leg.cancelled) && confirmedBookable
	const name = textOf(info.name) ?? parts[0].name
	const ticketSummary = parts.map((part, index) =>
		index === 0 ? `${part.issuer} bis ${part.to}` : `${part.issuer} ab ${part.from}`)
	const infoConditions = rawConditionTexts(info.konditionen)
	const conditions = parts.length > 1
		? [`${parts.length} Fahrkarten: ${ticketSummary.join(', ')}`, ...infoConditions]
		: infoConditions
	return {
		quote: { price: totalPrice, partial: !complete, mixedClass, bookable, parts },
		name,
		firstClass: parts[0].firstClass,
		conditions: [...new Set(conditions)],
		evidenceConditions: evidenceConditionsOf(info.konditionen),
		coverageKnown: true,
		unavailable,
	}
}

const collectFlixCandidates = (
	node: unknown,
	connection: Connection,
	trainLegs: Leg[],
	istTeilpreis: boolean,
	overallClass: string | null,
	candidates: VendoFlixCandidate[],
): void => {
	if (Array.isArray(node)) {
		for (const child of node) {
			collectFlixCandidates(child, connection, trainLegs, istTeilpreis, overallClass, candidates)
		}
		return
	}
	const raw = objectOf(node)
	if (!raw) {
		return
	}
	const chain = objectOf(raw.reisekettenAngebot)
	if (chain) {
		const candidate = parseChainCandidate(chain, trainLegs, istTeilpreis, overallClass)
		if (candidate) {
			candidates.push(candidate)
		}
		return
	}
	const direct = parseDirectFlixCandidate(raw, connection, trainLegs, istTeilpreis, overallClass)
	if (direct) {
		candidates.push(direct)
		return
	}
	for (const child of Object.values(raw)) {
		collectFlixCandidates(child, connection, trainLegs, istTeilpreis, overallClass, candidates)
	}
}

const vendoFlixCandidatesOf = (data: unknown, connection: Connection): VendoFlixCandidate[] => {
	const root = objectOf(data)
	const offers = objectOf(root?.angebote)
	if (!offers) {
		return []
	}
	const prices = objectOf(offers.preise)
	const istTeilpreis = prices?.istTeilpreis === true
	const overallClass = textOf(objectOf(prices?.gesamt)?.klasse)
	const trainLegs = connection.legs.filter(leg => leg.product !== 'WALK')
	const candidates: VendoFlixCandidate[] = []
	collectFlixCandidates(offers, connection, trainLegs, istTeilpreis, overallClass, candidates)
	return candidates
}

/** DB x FlixTrain quotes carried in a Vendo `/mob/angebote/recon` response. */
export const vendoFlixTicketQuotesOf = (data: unknown, connection: Connection): FlixTicketQuote[] =>
	vendoFlixCandidatesOf(data, connection).map(candidate => candidate.quote)

/** Confirmed, bookable DB x FlixTrain offers for Vendo's fare ladder. */
export const vendoFlixFareOffersOf = (
	data: unknown,
	connection: Connection,
	options: FareOptions,
): FareOffer[] => {
	const itinerary = fareQuoteItinerary(connection)
	const partyKey = JSON.stringify(options.travellers)
	const offers: FareOffer[] = []
	for (const candidate of vendoFlixCandidatesOf(data, connection)) {
		if (!candidate.quote.bookable) {
			continue
		}
		offers.push({
			name: candidate.name,
			firstClass: candidate.firstClass,
			price: candidate.quote.price,
			conditions: candidate.conditions,
			regionalEvidence: {
				itinerary,
				currency: 'EUR',
				partyKey,
				coverageKnown: candidate.coverageKnown,
				classKnown: true,
				explicitlyUnavailable: candidate.unavailable,
				conditions: candidate.evidenceConditions,
			},
			partial: false,
			requiresSecondClassTicket: false,
			acceptsDeutschlandTicketAsBase: false,
			bahncardSaving: null,
			isBahnCardOffer: false,
		})
	}
	return deduplicateOffers(offers)
}
