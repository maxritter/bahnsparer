import { useEffect, useState } from 'react'
import { WatchCard, WatchLines } from './WatchCard.js'
import { WatchOverview } from './ProductOverview.js'
import type { OperatorProvider } from '../lib/operators.js'
import type { Watch, WatchConfig } from '../lib/types.js'
import { watchedDays } from '../lib/watch-check.js'
import { ProductEmptyState } from './ProductEmptyState.js'

/**
 * The price-alert list: the shell around the cards (2026-08 design, P2, P7,
 * PD1).
 *
 * The card lives in `WatchCard`, and everything it shows is derived from
 * `watch.observations` - what the background run actually found - so the list
 * has no fare logic of its own to get wrong. Freshness is one footer line for
 * the whole list: the runs check every watch together.
 */

/** Where a tapped alert put the traveller. */
export interface WatchFocus {
	watchId: string
	isoDay: string
	/**
	 * Bumped on every tap and on every clone.
	 *
	 * Without it a second alert about the same day would change nothing the card
	 * can observe, so a panel the traveller had closed in between would stay
	 * closed and the tap would appear to do nothing.
	 */
	nonce: number
}

/** What the last manual background run reported, for the footer. */
export interface RunReport {
	kind: 'ok' | 'warn'
	text: string
}

/** "Vor 12 min geprueft" for the newest run across every watch. */
const freshness = (watches: Watch[], now: number): string => {
	const latest = watches.reduce<number | null>(
		(best, watch) => (watch.lastCheckedAt !== null && (best === null || watch.lastCheckedAt > best)
			? watch.lastCheckedAt
			: best),
		null,
	)
	if (!latest) return 'Noch nicht gepr\u00fcft'
	const minutes = Math.round((now - latest) / 60000)
	if (minutes < 1) return 'Gerade eben gepr\u00fcft'
	if (minutes < 60) return `Vor ${minutes} min gepr\u00fcft`
	if (minutes < 48 * 60) return `Vor ${Math.round(minutes / 60)} h gepr\u00fcft`
	return `Vor ${Math.round(minutes / 1440)} Tagen gepr\u00fcft`
}

/**
 * Whether the list and the open card share the screen (PD1): from 60 rem the
 * list selects on the left and the card fills the right. Below that a card
 * opens in place, as on a phone.
 */
const WIDE_QUERY = '(min-width: 60rem)'
const useWideLayout = (): boolean => {
	const [wide, setWide] = useState(() =>
		typeof matchMedia === 'function' && matchMedia(WIDE_QUERY).matches)
	useEffect(() => {
		if (typeof matchMedia !== 'function') return
		const query = matchMedia(WIDE_QUERY)
		const update = (): void => setWide(query.matches)
		update()
		query.addEventListener('change', update)
		return () => query.removeEventListener('change', update)
	}, [])
	return wide
}

export const WatchList = ({ operators = [],
	watches, busy, native, today, ownsDeutschlandTicket, focus, runReport, now = Date.now(),
	onRemove, onPatch, onClone, onCheckNow, onBackgroundTest, onSearch,
}: {
	watches: Watch[]
	/** Competing operators, passed through to each card's filters. */
	operators?: OperatorProvider[]
	busy: boolean
	native: boolean
	today: string
	ownsDeutschlandTicket: boolean
	focus: WatchFocus | null
	runReport: RunReport | null
	now?: number
	onRemove: (id: string) => void
	onPatch: (id: string, part: Partial<WatchConfig>) => void
	onClone: (id: string) => void
	onCheckNow: () => void
	onBackgroundTest: () => void
	/** Takes the traveller to the search, which is the only way to fill this list. */
	onSearch: () => void
}) => {
	const wide = useWideLayout()
	const [selectedId, setSelectedId] = useState<string | null>(null)

	// A tapped alert or a fresh clone selects its card on the wide layout, the
	// same instruction that opens the row on a phone.
	useEffect(() => {
		if (focus) setSelectedId(focus.watchId)
	}, [focus])

	if (watches.length === 0) {
		return <ProductEmptyState kind="prices" native={native} onSearch={onSearch} />
	}

	const activeWatches = watches.filter(watch => !watch.paused && watchedDays(watch, today).length > 0)
	const inactiveWatches = watches.filter(watch => !activeWatches.includes(watch))
	const expiredCount = inactiveWatches.filter(watch => watchedDays(watch, today).length === 0).length
	const selected = (selectedId && watches.find(watch => watch.id === selectedId)) ||
		activeWatches[0] || watches[0]

	const renderWatch = (watch: Watch, compact: boolean, layout: 'row' | 'pane' = 'row') => {
		const mine = focus?.watchId === watch.id ? focus : null
		return (
			<WatchCard
				operators={operators}
				key={watch.id}
				watch={watch}
				today={today}
				now={now}
				native={native}
				ownsDeutschlandTicket={ownsDeutschlandTicket}
				compact={compact}
				layout={layout}
				markedDay={mine?.isoDay ?? null}
				// A clone carries no travel day, so an empty one means "this card
				// was just made - open its filters", while a real day means "an
				// alert fired for this day - open the fares".
				openPanel={mine ? (mine.isoDay ? 'results' : 'filters') : null}
				openNonce={mine?.nonce}
				onRemove={onRemove}
				onPatch={onPatch}
				onClone={onClone}
			/>
		)
	}

	/** On the wide layout a row is a selector, not a disclosure (PD1). */
	const renderPick = (watch: Watch) => (
		<button
			key={watch.id}
			type="button"
			className="watch-pick"
			aria-pressed={watch.id === selected.id}
			onClick={() => setSelectedId(watch.id)}
		>
			<WatchLines watch={watch} today={today} now={now} compact={!activeWatches.includes(watch)} />
		</button>
	)

	const footer = (
		<>
			<div className="watch-check">
				<span className="caption">
					{freshness(watches, now)}
					{!native && <> {'\u00b7'} Hintergrund-Checks gibt es auf Android und iOS</>}
				</span>
				<button type="button" className="chip-button" onClick={onCheckNow} disabled={busy}>
					{busy ? 'Pr\u00fcfung l\u00e4uft ...' : 'Jetzt pr\u00fcfen'}
				</button>
			</div>
			{native && (
				<div className="watch-run">
					<button type="button" className="is-quiet" onClick={onBackgroundTest} disabled={busy}>
						{busy ? 'Pr\u00fcfung l\u00e4uft ...' : 'Preispr\u00fcfung im Hintergrund testen'}
					</button>
					{/*
					  * The button used to say "gestartet" and stop there, which is not an
					  * answer: the run happens in another JS engine, and the cards it
					  * updates are the ones on screen. It now reports what the run found,
					  * and those cards have already been reloaded from it.
					  */}
					{runReport && (
						<p
							className={`caption watch-run-report${runReport.kind === 'warn' ? ' is-warn' : ''}`}
							aria-live="polite"
						>
							{runReport.text}
						</p>
					)}
				</div>
			)}
		</>
	)

	const archive = inactiveWatches.length > 0 && (
		<details className="disclosure watch-archive">
			<summary>
				<strong>Pausiert und beendet</strong>
				<span className="caption">
					{inactiveWatches.length} {inactiveWatches.length === 1 ? 'Preisalarm' : 'Preisalarme'}
				</span>
			</summary>
			<div className="watch-list">
				{inactiveWatches.map(watch => (wide ? renderPick(watch) : renderWatch(watch, true)))}
			</div>
			{expiredCount > 0 && (
				<p className="caption watch-archive-note">
						Abgelaufene Alarme pr&uuml;fen nichts mehr; Duplizieren &uuml;bernimmt sie f&uuml;r neue Termine.
				</p>
			)}
		</details>
	)

	return (
		<div className={`watch-list-shell${wide ? ' is-wide' : ''}`}>
			<div className="watch-list-main">
				<WatchOverview watches={watches} today={today} />
				{activeWatches.length > 0 && (
					<div className="watch-list">
						{activeWatches.map(watch => (wide ? renderPick(watch) : renderWatch(watch, false)))}
					</div>
				)}
				{archive}
				{footer}
			</div>
			{wide && (
				<div className="watch-pane-slot">
					{renderWatch(selected, !activeWatches.includes(selected), 'pane')}
				</div>
			)}
		</div>
	)
}
