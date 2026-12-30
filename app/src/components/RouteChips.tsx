import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react'
import { formatEuro } from '../lib/filters.js'
import { ageLabel } from '../lib/labels.js'
import { matchesRoutePair, routeId, type RouteEntry } from '../lib/history.js'
import type { Station } from '../lib/types.js'
import { StarIcon } from './Icons.js'
import { Sheet } from './Sheet.js'
import { ConfirmationDialog } from './ConfirmationDialog.js'

/**
 * Saved favourites and recent routes: "Favoriten" first, "Zuletzt gesucht"
 * underneath.
 *
 * Re-typing two station names on a phone is the friction that stops someone
 * checking a price at all, and this app is meant to be opened for fifteen
 * seconds.
 *
 * Users who had not starred a route yet used to see only bare outline stars
 * under "Zuletzt" with no mention of favourites, and no way to save the route
 * currently entered in the search form. Clear "Favoriten" / "Zuletzt gesucht"
 * headings, a quiet hint until the first favourite is saved, a tactile 48 px
 * star target on every row and a one-tap save action for the entered route make
 * favourites unmistakable without disturbing the search card's hierarchy.
 *
 * The stored fare carries its age for the same reason. "ab 27,99 EUR" with no
 * date is not a fare, it is a number - and after a week it is a number that
 * will disappoint somebody.
 */
const Chip = ({ route, now, onPick, onTogglePin }: {
	route: RouteEntry
	now: number
	onPick: (route: RouteEntry) => void
	onTogglePin: (id: string) => void
}) => (
	<span className={`route-chip${route.pinned ? ' is-pinned' : ''}`} data-route-id={route.id}>
		<button type="button" className="route-chip-main" onClick={() => onPick(route)}>
			<span className="route-chip-names">
				{route.origin.name} {'\u2192'} {route.destination.name}
			</span>
			{typeof route.lastCheapest === 'number' && (
				<span className="route-chip-sub caption">
					{/* The price in Bernstein, like every fare in the app - the age
					    stays muted beside it (2026-08 design). */}
					<span className="route-chip-price num">
						ab {formatEuro(route.lastCheapest)}{'\u00a0\u20ac'}
					</span>
					{' \u00b7 '}{ageLabel(route.lastUsedAt, now)}
				</span>
			)}
		</button>
		<button
			type="button"
			className="icon-button route-chip-pin"
			aria-label={route.pinned
				? `${route.origin.name} nach ${route.destination.name} aus Favoriten entfernen`
				: `${route.origin.name} nach ${route.destination.name} als Favorit speichern`}
			title={route.pinned ? 'Aus Favoriten entfernen' : 'Als Favorit speichern'}
			aria-pressed={route.pinned}
			onClick={() => onTogglePin(route.id)}
		>
			<StarIcon filled={route.pinned} />
		</button>
	</span>
)

/** Recents shown before "+N weitere" expands the list. */
const VISIBLE_RECENTS = 3

type ChipActions = Pick<Parameters<typeof Chip>[0], 'onPick' | 'onTogglePin'>

const PinnedGroup = ({ pinned, now, onPick, onTogglePin }: ChipActions & { pinned: RouteEntry[], now: number }) => (
	<div className="route-group">
		<p className="caption">Favoriten</p>
		<fieldset className="route-chips" aria-label="Favorisierte Strecken">
			{pinned.map(route => (
				<Chip key={route.id} route={route} now={now} onPick={onPick} onTogglePin={onTogglePin} />
			))}
		</fieldset>
	</div>
)

const RecentGroup = ({ recent, now, showAll, showFavoriteHint, editRef, onToggleShowAll, onEdit, onPick, onTogglePin }: ChipActions & {
	recent: RouteEntry[]
	now: number
	showAll: boolean
	showFavoriteHint: boolean
	editRef: RefObject<HTMLButtonElement | null>
	onToggleShowAll: () => void
	onEdit: () => void
}) => {
	// Pinned routes are never truncated: a person who starred nine routes meant
	// all nine. Recents collapse to three, with the rest one tap away - eight
	// visible rows of history pushed the date fields around on every search.
	const shownRecent = showAll ? recent : recent.slice(0, VISIBLE_RECENTS)
	const hiddenCount = recent.length - VISIBLE_RECENTS
	return (
		<div className="route-group">
			<div className="route-group-head">
				<p className="caption">Zuletzt gesucht</p>
				<button ref={editRef} type="button" className="is-quiet" onClick={onEdit}>Bearbeiten</button>
			</div>
			{showFavoriteHint && (
				<p className="caption route-favorite-hint">
					Tippe den Stern, um Strecken als Favoriten zu speichern.
				</p>
			)}
			<fieldset className="route-chips" aria-label="Zuletzt gesuchte Strecken">
				{shownRecent.map(route => (
					<Chip key={route.id} route={route} now={now} onPick={onPick} onTogglePin={onTogglePin} />
				))}
				{hiddenCount > 0 && (
					<button
						type="button"
						className="chip-button"
						onClick={onToggleShowAll}
					>
						{showAll ? 'weniger anzeigen' : `+${hiddenCount} weitere`}
					</button>
				)}
			</fieldset>
		</div>
	)
}

const HistoryList = ({ recent, onRemove }: { recent: RouteEntry[], onRemove: (entries: RouteEntry[]) => void }) => {
	if (recent.length === 0) {
		return <p>Keine letzten Suchen.</p>
	}
	return (
		<ul className="history-list">
			{recent.map(route => (
				<li className="history-row" key={route.id}>
					<strong>{route.origin.name}{' \u2192 '}{route.destination.name}</strong>
					<button type="button" className="is-quiet" aria-label={`${route.origin.name} nach ${route.destination.name} entfernen`} onClick={() => onRemove([route])}>Entfernen</button>
				</li>
			))}
		</ul>
	)
}

const HistoryFeedback = ({ status, canUndo, undoRef, onUndo }: {
	status: string
	canUndo: boolean
	undoRef?: RefObject<HTMLButtonElement | null>
	onUndo: () => void
}) => (
	<div className="history-feedback" role="status">
		<span>{status}</span>
		{canUndo ? <button ref={undoRef} type="button" onClick={onUndo}>{'R\u00fcckg\u00e4ngig'}</button> : null}
	</div>
)

/** The "Letzte Suchen" sheet, with the confirmation before everything is cleared. */
const HistorySheet = ({ open, recent, feedback, onClose, onRemove }: {
	open: boolean
	recent: RouteEntry[]
	feedback: ReactNode
	onClose: () => void
	onRemove: (entries: RouteEntry[]) => void
}) => {
	const [confirmClear, setConfirmClear] = useState(false)
	const clearAll = (): void => {
		onRemove(recent)
		setConfirmClear(false)
	}
	return (
		<>
			<Sheet open={open} title="Letzte Suchen" close="done" onClose={onClose} className="route-history-sheet"
				footer={<button type="button" className="is-quiet" disabled={!recent.length} onClick={() => setConfirmClear(true)}>{'Alle letzten Suchen l\u00f6schen'}</button>}>
				<p className="caption">Favoriten bleiben erhalten.</p>
				<HistoryList recent={recent} onRemove={onRemove} />
				{feedback}
			</Sheet>
			<ConfirmationDialog open={confirmClear} title={'Letzte Suchen l\u00f6schen?'}
				description={'Alle zuletzt gesuchten Strecken werden entfernt. Favoriten bleiben erhalten.'}
				confirmLabel={'Letzte Suchen l\u00f6schen'} danger
				onClose={() => setConfirmClear(false)}
				onConfirm={clearAll} />
		</>
	)
}

/** Hand focus back to the station field once no recent route is left to edit. */
const focusStationField = (root: HTMLElement | null): void => {
	root?.parentElement?.parentElement
		?.querySelector<HTMLInputElement>('input[role="combobox"]')?.focus()
}

/** Focus the star button of a moved route, falling back gracefully if collapsed or removed. */
const focusRouteStar = (root: HTMLElement | null, id: string): void => {
	if (!root) {
		return
	}
	const chip = [...root.querySelectorAll<HTMLElement>('.route-chip')]
		.find(element => element.dataset.routeId === id)
	const star = chip?.querySelector<HTMLButtonElement>('.route-chip-pin')
	if (star) {
		star.focus()
		return
	}
	const fallback = root.querySelector<HTMLButtonElement>('.chip-button, .route-favorite-action')
	if (fallback) {
		fallback.focus()
		return
	}
	focusStationField(root)
}

/** Focus after an undo: the first history row while editing, else "Bearbeiten". */
const undoFocusTarget = (editing: boolean, root: HTMLElement | null, edit: HTMLButtonElement | null) =>
	(editing ? root?.querySelector<HTMLButtonElement>('.history-row button') : edit)

/** Removing recents, with the status line and the one-step undo it offers. */
const useRecentRemoval = ({ editing, rootRef, editRef, onRemoveRecent, onRestoreRecent }: {
	editing: boolean
	rootRef: RefObject<HTMLDivElement | null>
	editRef: RefObject<HTMLButtonElement | null>
	onRemoveRecent: (ids: string[]) => void
	onRestoreRecent: (routes: RouteEntry[]) => void
}) => {
	const [removed, setRemoved] = useState<RouteEntry[] | null>(null)
	const [status, setStatus] = useState('')
	const undoRef = useRef<HTMLButtonElement>(null)
	useEffect(() => {
		if (editing && removed?.length) {
			undoRef.current?.focus()
		}
	}, [editing, removed])

	const remove = (entries: RouteEntry[]): void => {
		setRemoved(entries)
		setStatus(entries.length === 1 ? 'Strecke entfernt.' : 'Letzte Suchen gel\u00f6scht.')
		onRemoveRecent(entries.map(route => route.id))
	}
	const undo = (): void => {
		if (removed) {
			onRestoreRecent(removed)
		}
		setRemoved(null)
		setStatus('L\u00f6schen r\u00fcckg\u00e4ngig gemacht.')
		requestAnimationFrame(() => {
			undoFocusTarget(editing, rootRef.current, editRef.current)?.focus()
		})
	}
	return { removed, status, undoRef, remove, undo }
}

export const RouteChips = ({
	routes, currentRoute = null, onPick, onTogglePin, onToggleFavoriteRoute, onRemoveRecent, onRestoreRecent,
}: {
	routes: RouteEntry[]
	currentRoute?: { origin: Station, destination: Station } | null
	onPick: (route: RouteEntry) => void
	onTogglePin: (id: string) => void
	onToggleFavoriteRoute?: (origin: Station, destination: Station) => void
	onRemoveRecent: (ids: string[]) => void
	onRestoreRecent: (routes: RouteEntry[]) => void
}) => {
	const [editing, setEditing] = useState(false)
	const [showAll, setShowAll] = useState(false)
	const editRef = useRef<HTMLButtonElement>(null)
	const rootRef = useRef<HTMLDivElement>(null)
	const { removed, status, undoRef, remove, undo } = useRecentRemoval({
		editing, rootRef, editRef, onRemoveRecent, onRestoreRecent,
	})
	const hasRemoved = (removed?.length ?? 0) > 0

	const now = Date.now()
	const pinned = routes.filter(route => route.pinned)
	const recent = routes.filter(route => !route.pinned)
	const saveableRoute = currentRoute && onToggleFavoriteRoute && currentRoute.origin.id !== currentRoute.destination.id
		? currentRoute
		: null
	const existingCurrent = saveableRoute
		? routes.find(route => matchesRoutePair(route, saveableRoute.origin, saveableRoute.destination))
		: undefined
	const currentId = saveableRoute ? (existingCurrent?.id ?? routeId(saveableRoute.origin, saveableRoute.destination)) : null
	const showSaveCurrent = Boolean(saveableRoute && currentId && !pinned.some(route => matchesRoutePair(route, saveableRoute.origin, saveableRoute.destination)))
	const handleTogglePin = (id: string): void => {
		onTogglePin(id)
		requestAnimationFrame(() => focusRouteStar(rootRef.current, id))
	}
	const saveCurrent = (): void => {
		if (!saveableRoute || !onToggleFavoriteRoute || !currentId) {
			return
		}
		onToggleFavoriteRoute(saveableRoute.origin, saveableRoute.destination)
		requestAnimationFrame(() => focusRouteStar(rootRef.current, currentId))
	}
	const close = (): void => {
		setEditing(false)
		if (recent.length === 0) {
			requestAnimationFrame(() => focusStationField(rootRef.current))
		}
	}
	const feedback = <HistoryFeedback status={status} canUndo={hasRemoved} undoRef={editing ? undoRef : undefined} onUndo={undo} />
	if (!routes.length && !editing && !removed && !showSaveCurrent) {
		return null
	}

	return (
		<div ref={rootRef}>
			{showSaveCurrent && saveableRoute && (
				<button
					type="button"
					className="route-favorite-action"
					aria-label={`${saveableRoute.origin.name} nach ${saveableRoute.destination.name} als Favorit speichern`}
					onClick={saveCurrent}
				>
					<StarIcon />
					<span>Strecke als Favorit speichern</span>
				</button>
			)}
			{pinned.length > 0 && <PinnedGroup pinned={pinned} now={now} onPick={onPick} onTogglePin={handleTogglePin} />}
			{recent.length > 0 && (
				<RecentGroup
					recent={recent}
					now={now}
					showAll={showAll}
					showFavoriteHint={pinned.length === 0}
					editRef={editRef}
					onToggleShowAll={() => setShowAll(current => !current)}
					onEdit={() => setEditing(true)}
					onPick={onPick}
					onTogglePin={handleTogglePin}
				/>
			)}
			{!editing && hasRemoved ? feedback : null}
			<HistorySheet open={editing} recent={recent} feedback={feedback} onClose={close} onRemove={remove} />
		</div>
	)
}
