import type { ReactNode } from 'react'
import type { TransferTier } from '../lib/journey-track.js'

export type Async<T> = { kind: 'idle' } | { kind: 'loading' } | { kind: 'done', value: T }

export const hhmm = (iso: string): string => (iso ? iso.slice(11, 16) : '')

/**
 * The wall-clock time `min` minutes after `iso`, in the ISO's OWN offset - not
 * UTC. Adding to `new Date(iso)` and reading toISOString() would render the
 * delayed time in UTC (~2h off in Berlin summer); instead add to the wall HH:MM.
 */
export const shift = (iso: string, min: number): string => {
	if (!min) {
		return hhmm(iso)
	}
	const [hours, minutes] = iso.slice(11, 16).split(':').map(Number)
	const total = (((hours * 60 + minutes + min) % 1440) + 1440) % 1440
	return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

/** A live time as the tile rows write it: "12:34 (+8)". */
export const clockWithDelay = (iso: string, delayMin: number): ReactNode => (
	<>
		<span className="num">{shift(iso, delayMin)}</span>
		{delayMin > 0 && <> (+{delayMin})</>}
	</>
)

/**
 * What each tier is called, and the one phrase that reads it.
 *
 * The phrase names the finding in the register of `bahnsparer-voice.md`: the
 * app reports, it does not exclaim. The chip carries the tier word; the
 * detail line carries the phrase after the times.
 */
export const TIER_TEXT: Record<TransferTier, { label: string | null, phrase: string }> = {
	comfortable: { label: null, phrase: 'viel Zeit zum Umsteigen' },
	good: { label: null, phrase: 'klappt meistens entspannt' },
	fine: { label: null, phrase: 'sollte klappen' },
	tight: { label: 'Knapp', phrase: 'wird oft knapp' },
	risky: { label: 'Riskant', phrase: 'klappt selten' },
	missed: { label: 'Anschluss gef\u00e4hrdet', phrase: 'nach aktuellem Stand nicht erreichbar' },
}
