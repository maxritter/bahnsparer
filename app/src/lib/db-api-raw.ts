// Raw response shapes of int.bahn.de's fare API, as measured. Split from
// db-api.ts so the parsers and the client share one definition.

/** A class mix is not a second-class quote. Keep the requested class for recon. */
export const bookingFirstClass = (quotedClass: unknown, requested: boolean): boolean => {
	if (quotedClass === 'KLASSE_1' || quotedClass === 'KLASSE_2') {
		return quotedClass === 'KLASSE_1'
	}
	return requested
}

/** Preserves the raw quoted DB class so strict comparisons can reject KLASSENMIX or unknown values. */
export const quotedClassOf = (quotedClass: unknown): 'KLASSE_1' | 'KLASSE_2' | 'KLASSENMIX' | null =>
	quotedClass === 'KLASSE_1' || quotedClass === 'KLASSE_2' || quotedClass === 'KLASSENMIX'
		? quotedClass
		: null

export interface RawLocation {
	id: string
	extId: string
	name: string
	lat?: number
	lon?: number
	products?: string[]
}

export interface RawMessage {
	text?: string
	textLang?: string
	ueberschrift?: string
	prioritaet?: string
}

export interface RawInterval {
	ab: string
	bis: string
	preis?: { betrag?: number } | null
	bestpreis?: boolean
	teilpreis?: boolean
	verbindungen?: RawConnection[]
}

export interface RawCondition {
	anzeigeUeberschrift?: string
	textKurz?: string
	textLang?: string
}

export interface RawMoney {
	betrag?: number
	waehrung?: string
}

export interface RawReservationFee {
	angebotsTyp?: string
	buchbarkeit?: string
	angebotAbgelaufen?: boolean
	preis?: RawMoney | null
}

export interface RawSeatOffer {
	reservierungVerfuegbar?: boolean
	reservierungspflicht?: boolean
	reservierungInklusive?: boolean
	verbindungAusreserviert?: boolean
	angebot?: RawReservationFee | null
}

/**
 * One ticket inside an offer. A carrier chain (`klammerTyp: REISEKETTE`) lists
 * one per carrier: measured 2026-12-06, Berlin Hbf -> Stuttgart Hbf, a
 * FlixTrain "Standard-Ticket" (`issuer: FLIXTRAIN`) to Heidelberg Hbf and a DB
 * Super Sparpreis from there. DB names only foreign issuers.
 */
export interface RawTicketPart {
	name?: string
	klasse?: string
	preis?: RawMoney | null
	konditionsAnzeigen?: RawCondition[]
	angebotsTyp?: string
	buchbarkeit?: string
	angebotAbgelaufen?: boolean
	issuer?: string
	haltIntervall?: { abfahrtHalt?: string, ankunftHalt?: string } | null
}

export interface RawReservationDirection {
	sitzplatzAngebote?: RawSeatOffer[]
	fahrtAngebote?: RawTicketPart[]
}

export interface RawOffer {
	name?: string
	klasse?: string
	preis?: RawMoney | null
	teilpreis?: boolean
	konditionsAnzeigen?: RawCondition[]
	hinfahrt?: RawReservationDirection
	buchbarkeit?: string
	angebotAbgelaufen?: boolean
	/** `REISEKETTE` when the offer bundles separate tickets of several carriers. */
	klammerTyp?: string
	typ?: string
}

export interface RawLoad {
	klasse?: string
	stufe?: number
}

/** A planned time and, once the train is running, DB's prognosis for it. */
export interface RawTime {
	sollzeit?: string
	echtzeit?: string
}

/**
 * A typed realtime note. `value` is DB's own German sentence, which is better
 * than anything reconstructed from the key - "NJ 40490 faehrt abweichend von
 * Nuernberg Hbf ab Gleis 6." reads better than a platform pair.
 */
export interface RawNote {
	key?: string
	value?: string
}

export interface RawHalt {
	id?: string
	extId?: string
	name?: string
	gleis?: string
	ezGleis?: string
	abfahrt?: RawTime
	ankunft?: RawTime
	cancelled?: boolean
	risNotizen?: RawNote[]
}

export interface RawAttribute {
	kategorie?: string
	key?: string
	value?: string
}

export interface RawSection {
	journeyId?: string
	startHalt?: { name?: string, extId?: string, gleis?: string, abfahrt?: RawTime }
	zielHalt?: { name?: string, extId?: string, gleis?: string, ankunft?: RawTime }
	verkehrsmittel?: { name?: string, nummer?: string, produktGattung?: string, kategorie?: string, richtung?: string, zugattribute?: RawAttribute[] }
	halte?: RawHalt[]
	auslastungsmeldungen?: RawLoad[]
	himMeldungen?: RawMessage[]
	priorisierteMeldungen?: RawMessage[]
	/** Realtime notes for this leg - the delay reason lives here. */
	risNotizen?: RawNote[]
	/** DB's verdict on whether the change AFTER this section stays on one platform. */
	samePlatform?: boolean
	originCancelled?: boolean
	destinationCancelled?: boolean
}

export interface RawJourney {
	ctxRecon?: string
	umstiegsAnzahl?: number
	verbindungsDauerInSeconds?: number
	verbindungsAbschnitte?: RawSection[]
	auslastungsmeldungen?: RawLoad[]
	himMeldungen?: RawMessage[]
	priorisierteMeldungen?: RawMessage[]
	/** Journey-wide realtime notes, e.g. a platform change. */
	risNotizen?: RawNote[]
	/** DB's own severity for the whole journey, present only when something is up. */
	ereignisZusammenfassung?: { prioritaet?: string } | null
	hasTeilpreis?: boolean
	isReservierungAusserhalbVorverkaufszeitraum?: boolean
	serviceDays?: Array<{ planningPeriodEnd?: string, regular?: string, irregular?: string }>
	reiseAngebote?: RawOffer[]
	/** Present on the fahrplan endpoint, absent on tagesbestpreis. */
	angebotsPreis?: { betrag?: number } | null
	angebotsPreisKlasse?: string
}

export interface RawConnection {
	abPreis?: { betrag?: number } | null
	/** The class this price was quoted for, DB's own answer to what we asked. */
	klasse?: string
	/**
	 * The day endpoint's partial-fare flag lives HERE, beside the price, and
	 * the journey inside carries no `hasTeilpreis` at all (measured 2026-09-02,
	 * Coburg -> Berlin Suedkreuz: an ICE plus FlixTrain leg at "ab 30,99").
	 */
	teilpreis?: boolean
	verbindung?: RawJourney
}
