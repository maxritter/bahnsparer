import { useEffect, useState } from 'react'
import { WatchCard, WatchLines, type WatchPanel } from './WatchCard.js'
import { WatchOverview } from './ProductOverview.js'
import type { OperatorProvider } from '../lib/operators.js'
import type { Watch, WatchConfig } from '../lib/types.js'
import { watchedDays } from '../lib/watch-check.js'
import { ProductEmptyState } from './ProductEmptyState.js'
import { useWideLayout, WatchArchive, WatchListFooter, type RunReport } from './WatchList-parts.js'

export type { RunReport } from './WatchList-parts.js'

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
	/** What to open, when neither a day nor a clone's filters say it. */
	panel?: WatchPanel
}

/**
 * A clone carries no travel day, so an empty one means "this card was just
 * made - open its filters", while a real day means "an alert fired for this
 * day - open the fares".
 */
const openPanelFor = (mine: WatchFocus | null): WatchPanel | null => {
	if (!mine) {
		return null
	}
	if (mine.panel) {
		return mine.panel
	}
	return mine.isoDay ? 'results' : 'filters'
}

/** The card the wide layout shows: the chosen one, else the first active, else the first. */
const selectedWatch = (watches: Watch[], activeWatches: Watch[], selectedId: string | null): Watch => {
	const chosen = selectedId ? watches.find(watch => watch.id === selectedId) : undefined
	return chosen ?? activeWatches[0] ?? watches[0]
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
		if (focus) {
			setSelectedId(focus.watchId)
		}
	}, [focus])

	if (watches.length === 0) {
		return <ProductEmptyState kind="prices" native={native} onSearch={onSearch} />
	}

	const activeWatches = watches.filter(watch => !watch.paused && watchedDays(watch, today).length > 0)
	const inactiveWatches = watches.filter(watch => !activeWatches.includes(watch))
	const expiredCount = inactiveWatches.filter(watch => watchedDays(watch, today).length === 0).length
	const selected = selectedWatch(watches, activeWatches, selectedId)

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
				openPanel={openPanelFor(mine)}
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

	const renderEntry = (watch: Watch, compact: boolean) => (wide ? renderPick(watch) : renderWatch(watch, compact))

	return (
		<div className={`watch-list-shell${wide ? ' is-wide' : ''}`}>
			<div className="watch-list-main">
				<WatchOverview watches={watches} today={today} />
				{activeWatches.length > 0 && (
					<div className="watch-list">
						{activeWatches.map(watch => renderEntry(watch, false))}
					</div>
				)}
				{inactiveWatches.length > 0 && (
					<WatchArchive count={inactiveWatches.length} expiredCount={expiredCount}>
						{inactiveWatches.map(watch => renderEntry(watch, true))}
					</WatchArchive>
				)}
				<WatchListFooter
					watches={watches}
					now={now}
					native={native}
					busy={busy}
					runReport={runReport}
					onCheckNow={onCheckNow}
					onBackgroundTest={onBackgroundTest}
				/>
			</div>
			{wide && (
				<div className="watch-pane-slot">
					{renderWatch(selected, !activeWatches.includes(selected), 'pane')}
				</div>
			)}
		</div>
	)
}
