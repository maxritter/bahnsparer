// Notification text for announced delays; see `journey-delay.ts`.

import type { TrackedLeg } from './journeys.js'
import type { RescueOption } from './rescue.js'

/** A transfer with less than this left is treated as endangered. */
export const MIN_TRANSFER_MIN = 5

export const ms = (iso: string): number => Date.parse(iso)
const hhmm = (iso: string): string => (iso ? iso.slice(11, 16) : '')

/**
 * The wall-clock time `min` minutes after `iso`, in the ISO's OWN offset - the
 * same arithmetic the companion uses, because `Date#toISOString` would render
 * Berlin times in UTC.
 */
const shift = (iso: string, min: number): string => {
	if (!min) {
		return hhmm(iso)
	}
	const [hours, minutes] = iso.slice(11, 16).split(':').map(Number)
	const total = ((hours * 60 + minutes + min) % 1440 + 1440) % 1440
	return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

export interface DelayAlert {
	id: number
	title: string
	body: string
}

export interface LiveDeparture {
	delayMinutes: number
	cancelled: boolean
}

export type Alternative = { option: RescueOption, station: string }

/** The leg being checked, the one after it and the journey's last leg. */
export interface LegContext {
	leg: TrackedLeg
	next: TrackedLeg | undefined
	finalLeg: TrackedLeg
}

export const legContext = (legs: TrackedLeg[], legIndex: number): LegContext | null => {
	const leg = legs[legIndex]
	const finalLeg = legs.at(-1)
	if (!leg || !finalLeg) {
		return null
	}
	return { leg, next: legs[legIndex + 1], finalLeg }
}

const transferMinutes = (leg: TrackedLeg, next: TrackedLeg): number =>
	Math.round((ms(next.departure) - ms(leg.arrival)) / 60_000)

/** Minutes left for the transfer after the announced delay, or null without one. */
export const remainingTransfer = ({ leg, next }: LegContext, live: LiveDeparture): number | null =>
	next ? transferMinutes(leg, next) - live.delayMinutes : null

const alternativeSentenceFor = (alternative: Alternative | null): string =>
	alternative
		? `N\u00e4chste erreichbare Verbindung: ${alternative.option.line}, ` +
			`Ankunft ${hhmm(alternative.option.arrival)}. Ob dein Ticket gilt, entscheidet die DB.`
		: '\u00d6ffne die Fahrt f\u00fcr erreichbare Alternativen.'

const delayBody = (
	{ leg, finalLeg }: LegContext, live: LiveDeparture, remaining: number | null, alternativeSentence: string | null,
): string => {
	const tight = remaining !== null && remaining >= 0 && remaining < MIN_TRANSFER_MIN
	const parts = [`Neue Ankunft ${finalLeg.to} ${shift(finalLeg.arrival, live.delayMinutes)}.`]
	if (tight) {
		parts.push(`Dein Umstieg in ${leg.to} wird knapp (${remaining} min).`)
		if (alternativeSentence) {
			parts.push(alternativeSentence)
		}
	}
	return parts.join(' ')
}

/**
 * The notification text (N1, 2026-08 design). One notification per journey,
 * its title reading the worst thing DB announced: a cancellation, a transfer
 * that is gone, or plainly the delay. Every time in it is DB's own announced
 * time; the model window never reaches an alarm.
 */
export const alertFor = (
	id: number, context: LegContext, live: LiveDeparture, alternative: Alternative | null,
): DelayAlert => {
	const { leg, next } = context
	const alternativeSentence = alternativeSentenceFor(alternative)
	if (live.cancelled) {
		return {
			id,
			title: `${leg.line} f\u00e4llt aus`,
			body: `Zwischen ${leg.from} und ${leg.to}. ${alternativeSentence}`,
		}
	}
	const remaining = remainingTransfer(context, live)
	if (next && remaining !== null && remaining < 0) {
		return {
			id,
			title: `Anschluss in ${leg.to} gef\u00e4hrdet`,
			body: `${next.line} ist nach aktuellem Stand nicht erreichbar. ${alternativeSentence}`,
		}
	}
	const body = delayBody(context, live, remaining, alternative ? alternativeSentence : null)
	return { id, title: `${leg.line}: +${live.delayMinutes} min`, body }
}
