import type { ReactElement, ReactNode } from 'react'
import { formatClock } from '../lib/filters.js'
import type { RescueOption } from '../lib/rescue.js'
import { ChevronIcon } from './Icons.js'

const verdictClass = (hit: boolean, applied: boolean): string => {
	if (!hit) {
		return 'caption check-result'
	}
	return applied ? 'check-saving num' : 'check-saving is-plain num'
}

/**
 * One savings check as one row (2026-09 design, 2b): what was checked and its
 * one line of evidence on the left, the verdict on the right. A row with a
 * panel behind it opens in place; a hit starts open, every other answer stays
 * one tap away, so the facts stay and only the chrome goes.
 */
export const CheckRow = ({ label, note, result, hit = false, applied = true, autoOpen = true, action, children }: {
	label: ReactNode
	/** One caption under the label: the price evidence behind the verdict. */
	note?: ReactNode
	/** The one-line answer, or the control that asks for it. */
	result: ReactNode
	/** This check found money. */
	hit?: boolean
	/**
	 * The found money is in the price the footer books at (4b, 2026-09-18).
	 * Only such a saving turns green; an alternative or a separate purchase
	 * keeps its amount in ink, so one green figure explains the total.
	 */
	applied?: boolean
	/** Keep a concise summary visible until the traveller opens the details. */
	autoOpen?: boolean
	/** A small action under the row - retry, or the manual check. */
	action?: ReactNode
	/** The full panel behind the row. Open on a hit, otherwise behind the row. */
	children?: ReactNode
}) => {
	const row = (
		<>
			<span className="check-copy">
				<strong className="check-label">{label}</strong>
				{note && <span className="caption check-note">{note}</span>}
			</span>
			<span className="check-verdict">
				<span className={verdictClass(hit, applied)}>{result}</span>
				{children && <ChevronIcon />}
			</span>
		</>
	)
	return (
		<div className={hit ? 'check-line is-hit' : 'check-line'}>
			{children
				? (
					<details className="check-more" open={hit && autoOpen}>
						<summary className="check-row">{row}</summary>
						<div className="check-panel">{children}</div>
					</details>
				)
				: <div className="check-row">{row}</div>}
			{action}
		</div>
	)
}

/**
 * One direction's checks behind one row (15a, 2026-09-18). A round trip used
 * to list eight rows of which seven said "kein Vorteil"; each direction now
 * answers in one line and opens by itself once it holds a hit. The checks keep
 * their order inside. A single journey has no group and renders as before.
 */
export const CheckGroup = ({ grouped, label, caption, open, children }: {
	grouped: boolean
	label: string
	caption: ReactNode
	open: boolean
	children: ReactNode
}) => {
	if (!grouped) {
		return <>{children}</>
	}
	return (
		<details className="check-group" open={open}>
			<summary className="check-row">
				<span className="check-copy">
					<strong className="check-label">{label}</strong>
					<span className="caption check-note">{caption}</span>
				</span>
				<span className="check-verdict"><ChevronIcon /></span>
			</summary>
			<div className="check-group-rows">{children}</div>
		</details>
	)
}

/** The answer of a check that is still running. */
export const RUNNING = <><span className="sparcheck-provider-spinner" aria-hidden="true" />{'wird gepr\u00fcft \u2026'}</>

/** A plain answer as an element, so every answer helper returns one type. */
export const textAnswer = (value: string): ReactElement => <>{value}</>

/** The small retry action under a row. */
export const retryAction = (label: string, onRetry: () => void): ReactNode => (
	<button type="button" className="link-button caption" onClick={onRetry}>{label}</button>
)

/** The soonest onward option after a missed change, as one readable line. */
export const MissedNext = ({ option, transfer }: { option: RescueOption, transfer: string }) => {
	const later = -option.gainMinutes
	return (
		<div className="missed-next">
			<p className="hint">
				<strong>{option.line}</strong> ab {transfer} um {formatClock(option.departure)} Uhr,
				{' '}Ankunft {formatClock(option.arrival)} Uhr
				{later > 0 && <> {'\u00b7'} +{later} min sp&auml;ter</>}
			</p>
			{/* No promise about rebooking: which trains DB accepts on a delay is
			    DB's call, and this line exists so the preview cannot imply one. */}
			<p className="caption">Ob dein Ticket in diesem Zug gilt, entscheidet die DB.</p>
		</div>
	)
}
