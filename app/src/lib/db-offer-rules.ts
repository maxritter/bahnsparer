// Shared classification rules for DB fare offers across int.bahn.de (Web) and
// DB Navigator (Vendo). Keeping these in one module ensures both backends
// apply the exact same upgrade and non-passenger add-on filters.

/**
 * DB's own words for "this first-class fare is an upgrade, not a ticket".
 *
 * Measured against int.bahn.de on 2026-08-18, one day, four tariff areas. Each
 * upgrade fare states the requirement in `konditionsAnzeigen[].textKurz`, and
 * none of the full fares on the same connections did:
 *
 *   NRW      NRWupgrade1.KlasseFahrt       "Gueltig nur mit einem Fahrausweis der 2. Klasse"
 *   Bayern   1.Klasse-Uebergang Nahverkehr "Vorliegen eines 2.Klasse Tickets noetig"
 *   BW       bwEINFACH, Uebergang 1. Kl.   "Vorliegen eines 2.Klasse Tickets noetig"
 *   Nds/HB   Einfache Fahrt Uebergang      "Vorliegen eines 2.Klasse Tickets noetig"
 */
const NEEDS_SECOND_CLASS = /(nur mit einem fahrausweis der 2\.\s*klasse|vorliegen eines 2\.\s*klasse|zuschlagfahrkarten?\b|erg\u00e4nzend\s+als\s+einzelzuschlag)/i

/**
 * The same four fares carry it in their NAME as well, and no full fare in the
 * measured set did - "Super Sparpreis", "Sparpreis", "Flexpreis", "Normalpreis",
 * "bwEINFACH", "Einfache Fahrt", "Baden-Wuerttemberg-Ticket", "Bayern-Ticket
 * Nacht". Kept beside the condition rather than instead of it: a tariff area
 * that words its condition differently would otherwise be priced as a full
 * first-class ticket, which is the failure this exists to stop.
 */
const UPGRADE_NAME = /(upgrade|\u00fcbergang|zuschlag)/i
const ACCEPTS_DEUTSCHLAND_TICKET = /g\u00fcltig(?:\s+nur)?\s+mit\s+(?:einem\s+)?deutschland-?ticket/i
const REJECTS_DEUTSCHLAND_TICKET = /(?:nicht\s+g\u00fcltig|ausgeschlossen|kein(?:e[msrn]?)?)\s+[^.]{0,40}deutschland-?ticket/i

/**
 * Non-passenger add-on fares (bicycle tickets, dog tickets, regional
 * supplementary cards) that DB or Verbund recon answers can return beside
 * ordinary passenger tickets. None of these is a valid passenger ticket.
 */
const INCLUDED_CARRIAGE_NOTE = /\b(?:mit|inkl\.?|inklusive)\s+(?:fahrrad|hunde?)[- ]?mitnahme\b/i
const BIKE_ADDON_NAME =
	/\bfahrrad(?:[- ]?(?:tages|einzel(?:fahr)?|kurzstrecken|zusatz)?(?:[- ]?(?:karte|ticket|fahrt))|[- ]?mitnahme)|\bbwfahrrad\b|\bbasti\s*(?:\(r\))?[- ]?ticket\b|(?:tages|einzel(?:fahr)?|fahr|zusatz)?(?:karte|ticket|fahrt)\s+fahrrad\b/i
const SUPPLEMENT_ADDON_NAME = /zusatz[- ]?(?:fahr)?(?:karte|ticket)/i
const DOG_ADDON_NAME =
	/\bhunde?(?:[- ]?(?:tages|einzel(?:fahr)?|fahr)?(?:[- ]?(?:karte|ticket))|[- ]?mitnahme)|(?:(?:tages|einzel(?:fahr)?|fahr)?(?:karte|ticket)|mitnahme)\s+(?:f\u00fcr\s+(?:einen\s+)?)?hund\b/i
const BARE_NON_PASSENGER_NAME = /^(?:fahrrad|hund)(?:\s*\([^)]*\))?$/i

export const isNonPassengerAddonOffer = (name: string): boolean => {
	const trimmed = name.trim()
	if (INCLUDED_CARRIAGE_NOTE.test(trimmed)) {
		return false
	}
	return BIKE_ADDON_NAME.test(trimmed) ||
		SUPPLEMENT_ADDON_NAME.test(trimmed) ||
		DOG_ADDON_NAME.test(trimmed) ||
		BARE_NON_PASSENGER_NAME.test(trimmed)
}

const CHILD_ONLY_NAME = /\b(?:einzel|tages|wochen|monats)(?:fahr)?(?:karte|fahrt|ticket)\s+kind\b|\bkinder(?:fahrkarte|ticket)\b/i
const CHILD_ONLY_CONDITION = /\bnur\s+f\u00fcr\s+kinder\b/i

/** True when a Verbund or DB offer is restricted to child travellers (e.g. RMV "Einzelfahrt Kind"). */
export const isChildOnlyOffer = (name: string, conditions: readonly string[]): boolean =>
	CHILD_ONLY_NAME.test(name) || conditions.some(text => CHILD_ONLY_CONDITION.test(text))

/**
 * Only ever true for a first-class fare: second class has nothing to upgrade
 * from, and "Uebergang" in a second-class name means a tariff boundary rather
 * than a class change.
 */
export const requiresSecondClassTicket = (
	firstClass: boolean,
	name: string,
	conditions: readonly string[],
): boolean => firstClass && (
	NEEDS_SECOND_CLASS.test(name) ||
	conditions.some(text => NEEDS_SECOND_CLASS.test(text)) ||
	UPGRADE_NAME.test(name)
)

export const acceptsDeutschlandTicketText = (text: string): boolean =>
	ACCEPTS_DEUTSCHLAND_TICKET.test(text) && !REJECTS_DEUTSCHLAND_TICKET.test(text)
