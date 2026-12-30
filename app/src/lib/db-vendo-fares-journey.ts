// Parsing for the Vendo journey answers: legs, connections, notices and
// stations. Split from db-vendo-fares.ts, which calls these per endpoint.

import { lastOf, legOf, locationOf, noticesOf, occupancyOf, realtimeOf } from './db-vendo-fares-leg.js'
import { numberOf, objectOf, objectsOf, textOf } from './db-vendo-fares-json.js'
import { bookingFirstClass, quotedClassOf } from './db-api-raw.js'
import { withoutUnconfirmedFlixPrice } from './flix-db-fares.js'
import type { Connection, Stopover } from './types.js'

export { lastOf, locationOf } from './db-vendo-fares-leg.js'

const STOP_CANCELLED_TEXT = /f\u00e4llt aus/i
const STOP_EXIT_DISABLED_TEXT = /(?:nur zum einsteigen|ausstieg nicht m\u00f6glich)/i

const stopoverOf = (value: unknown): Stopover | null => {
	const halt = objectOf(value)
	if (!halt) {
		return null
	}
	const station = locationOf(halt.ort)
	const realtimeNotices = noticesOf(halt.echtzeitNotizen)
	const attrNotices = noticesOf(halt.attributNotizen)
	const cancelled = objectOf(halt.ersatzhaltNotiz)?.typ === 'GECANCELT' ||
		realtimeNotices.some(note => STOP_CANCELLED_TEXT.test(note.text))
	const alightingDisabled = [...realtimeNotices, ...attrNotices].some(note =>
		STOP_EXIT_DISABLED_TEXT.test(note.text))
	return {
		id: station.id,
		extId: station.extId,
		name: station.name,
		departure: textOf(halt.abgangsDatum),
		arrival: textOf(halt.ankunftsDatum),
		...(cancelled ? { cancelled: true } : {}),
		...(alightingDisabled ? { alightingDisabled: true } : {}),
	}
}

export const connectionOf = (
	value: unknown,
	requestedFirstClass: boolean,
	{ forcedPartial = false, deutschlandTicketOnly = false } = {},
): Connection | null => {
	const wrapper = objectOf(value)
	if (!wrapper) {
		return null
	}
	const journey = objectOf(wrapper.verbindung) ?? wrapper
	const sections = objectsOf(journey.verbindungsAbschnitte)
	if (sections.length === 0) {
		return null
	}
	const departure = textOf(sections[0].abgangsDatum)
	const arrival = textOf(lastOf(sections)?.ankunftsDatum)
	if (!departure || !arrival) {
		return null
	}
	const offers = objectOf(wrapper.angebote)
	const prices = objectOf(offers?.preise)
	const total = objectOf(prices?.gesamt)
	if (deutschlandTicketOnly && total?.klasse === 'KLASSENMIX') {
		return null
	}
	const fromPrice = objectOf(total?.ab)
	const price = numberOf(fromPrice?.betrag)
	const legs = sections.map(legOf)
	const notices = noticesOf(
		journey.himNotizen,
		journey.echtzeitNotizen,
		...sections.flatMap(section => [section.himNotizen, section.echtzeitNotizen]),
	)
	const serviceDay = objectsOf(journey.serviceDays)[0]
	const duration = numberOf(journey.reiseDauer)
	return withoutUnconfirmedFlixPrice({
		departure,
		arrival,
		durationMs: duration === null
			? new Date(arrival).getTime() - new Date(departure).getTime()
			: duration * 1000,
		changes: numberOf(journey.umstiegeAnzahl) ?? Math.max(0, legs.filter(leg => leg.product !== 'WALK').length - 1),
		price,
		firstClass: bookingFirstClass(total?.klasse, requestedFirstClass),
		quotedClass: quotedClassOf(total?.klasse),
		legs,
		stopovers: sections.flatMap(section => objectsOf(section.halte)
			.map(stopoverOf).filter((stop): stop is Stopover => stop !== null)),
		refreshToken: textOf(journey.kontext) ?? textOf(journey.checksum) ?? undefined,
		occupancy: occupancyOf(journey.auslastungsInfos),
		departureRealtime: realtimeOf(departure, textOf(sections[0].ezAbgangsDatum)),
		arrivalRealtime: realtimeOf(arrival, textOf(lastOf(sections)?.ezAnkunftsDatum)),
		disruption: notices[0]?.priority ?? null,
		notices,
		hasPartialPrice: forcedPartial || prices?.istTeilpreis === true,
		cancelled: legs.some(leg => leg.cancelled),
		lastBookableDay: textOf(serviceDay?.planungsZeitraumEnde) ??
			textOf(serviceDay?.letztesDatumInZeitraum) ?? undefined,
		runsOn: textOf(serviceDay?.irregular) ?? textOf(serviceDay?.regular),
	})
}

export const messageTexts = (value: unknown): string[] => {
	const root = objectOf(value)
	if (!root) {
		return []
	}
	const messages = [
		...objectsOf(root.angebotsMeldungen),
		...objectsOf(root.nachrichten),
	]
	return [...new Set(messages
		.map(message => textOf(message.anzeigeText) ?? textOf(message.textLang) ?? textOf(message.text))
		.filter((text): text is string => Boolean(text?.trim())))]
}
