// Parsing for int.bahn.de journeys: legs, notices, occupancy and realtime.
// Split from db-api.ts, whose endpoints all answer in this shape.

import { lastOf, occupancyOf, parseLeg, realtimeOf } from './db-api-leg.js'
import { withoutUnconfirmedFlixPrice } from './flix-db-fares.js'
import type { RawHalt, RawJourney, RawMessage, RawNote } from './db-api-raw.js'
import type { Connection, Notice, Stopover } from './types.js'

const STOP_CANCELLED_TEXT = /f\u00e4llt aus/i
const STOP_EXIT_DISABLED_TEXT = /(?:nur zum einsteigen|ausstieg nicht m\u00f6glich)/i

const stopoverOf = (halt: RawHalt): Stopover => {
	const notes = halt.risNotizen ?? []
	const cancelled = halt.cancelled === true || notes.some(note =>
		note.key === 'text.realtime.stop.cancelled' || STOP_CANCELLED_TEXT.test(note.value ?? ''))
	const alightingDisabled = notes.some(note =>
		note.key === 'text.realtime.stop.exit.disabled' || STOP_EXIT_DISABLED_TEXT.test(note.value ?? ''))
	return {
		id: halt.id ?? '',
		extId: halt.extId ?? '',
		name: halt.name ?? '',
		departure: halt.abfahrt?.sollzeit ?? null,
		arrival: halt.ankunft?.sollzeit ?? null,
		...(cancelled ? { cancelled: true } : {}),
		...(alightingDisabled ? { alightingDisabled: true } : {}),
	}
}

export const PRIORITIES: Record<string, Notice['priority']> = {
	HOCH: 'HOCH',
	MITTEL: 'MITTEL',
	NIEDRIG: 'NIEDRIG',
}

const collectNotices = (...groups: Array<RawMessage[] | undefined>): Notice[] => {
	const seen: Record<string, true> = {}
	const notices: Notice[] = []
	for (const group of groups) {
		for (const message of group ?? []) {
			const text = (message.text ?? message.textLang ?? '').trim()
			if (!text || seen[text]) {
				continue
			}
			seen[text] = true
			notices.push({ text, priority: PRIORITIES[message.prioritaet ?? ''] ?? 'NIEDRIG' })
		}
	}
	const rank = { HOCH: 0, MITTEL: 1, NIEDRIG: 2 }
	return notices.sort((a, b) => rank[a.priority] - rank[b.priority])
}

/** DB's realtime sentences, reshaped so they join the ordinary notice list. */
const notesAsMessages = (notes: RawNote[] | undefined): RawMessage[] =>
	(notes ?? []).map(note => ({ text: note.value }))

export const parseJourney = (
	journey: RawJourney | undefined,
	price: number | null,
	firstClass: boolean,
	/** The caller's own evidence that `price` covers only part of the route. */
	partial = false,
	quotedClass?: Connection['quotedClass'],
): Connection | null => {
	const sections = journey?.verbindungsAbschnitte
	if (!sections?.length) {
		return null
	}
	const first = sections[0]
	const last = lastOf(sections)
	const departure = first.startHalt?.abfahrt?.sollzeit
	const arrival = last?.zielHalt?.ankunft?.sollzeit
	if (!last || !departure || !arrival) {
		return null
	}

	const durationSeconds = journey?.verbindungsDauerInSeconds
	const durationMs = typeof durationSeconds === 'number'
		? durationSeconds * 1000
		: new Date(arrival).getTime() - new Date(departure).getTime()

	const legs = sections.map(parseLeg)

	return withoutUnconfirmedFlixPrice({
		departure,
		arrival,
		durationMs,
		// umstiegsAnzahl is authoritative; leg count includes walking sections.
		changes: journey?.umstiegsAnzahl ?? Math.max(0, sections.length - 1),
		price,
		firstClass,
		...(quotedClass !== undefined ? { quotedClass } : {}),
		refreshToken: journey?.ctxRecon,
		occupancy: occupancyOf(journey?.auslastungsmeldungen),
		departureRealtime: realtimeOf(first.startHalt?.abfahrt),
		arrivalRealtime: realtimeOf(last.zielHalt?.ankunft),
		disruption: PRIORITIES[journey?.ereignisZusammenfassung?.prioritaet ?? ''] ?? null,
		notices: collectNotices(
			journey?.himMeldungen,
			journey?.priorisierteMeldungen,
			// Realtime notes at journey and leg level only. The same list exists
			// per stop, where it carries boarding rules like "Haelt nur zum
			// Einsteigen" - true, but one line per stop drowns the disruption.
			notesAsMessages(journey?.risNotizen),
			...sections.map(section => section.himMeldungen),
			...sections.map(section => section.priorisierteMeldungen),
			...sections.map(section => notesAsMessages(section.risNotizen)),
		),
		hasPartialPrice: partial || journey?.hasTeilpreis === true,
		cancelled: legs.some(leg => leg.cancelled),
		...(journey?.isReservierungAusserhalbVorverkaufszeitraum === true
			? { reservationOutsidePresale: true }
			: {}),
		lastBookableDay: journey?.serviceDays?.[0]?.planningPeriodEnd,
		// `irregular` names the exact days; `regular` only ever said "nicht
		// taeglich", which tells a traveller nothing they can act on.
		runsOn: journey?.serviceDays?.[0]?.irregular ?? journey?.serviceDays?.[0]?.regular ?? null,
		stopovers: sections.flatMap(section => (section.halte ?? []).map(stopoverOf)),
		legs,
	})
}

export const messagesOf = (raw: RawMessage[] | undefined): string[] => {
	const texts: string[] = []
	for (const message of raw ?? []) {
		const text = (message.textLang ?? message.text ?? '').trim()
		if (text && !texts.includes(text)) {
			texts.push(text)
		}
	}
	return texts
}
