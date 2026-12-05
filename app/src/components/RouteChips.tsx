import { useState } from 'react'
import { formatEuro } from '../lib/filters.js'
import { ageLabel } from '../lib/labels.js'
import type { RouteEntry } from '../lib/history.js'
import { StarIcon } from './Icons.js'

/**
 * Saved and recent routes, grouped as the 2026-08 design names them:
 * "Angeheftet" first, "Zuletzt" underneath.
 *
 * Re-typing two station names on a phone is the friction that stops someone
 * checking a price at all, and this app is meant to be opened for fifteen
 * seconds.
 *
 * The star used to be invisible work. Pinning sorts a route first and exempts
 * it from the twelve-route cap - both true, both impossible to see with three
 * routes saved, so the control read as decoration. The pinned group's own
 * heading is the smallest change that makes the effect legible: tap the star,
 * the route moves under "Angeheftet" and stays there.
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
	<span className={`route-chip${route.pinned ? ' is-pinned' : ''}`}>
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
				? `${route.origin.name} nach ${route.destination.name} nicht mehr anheften`
				: `${route.origin.name} nach ${route.destination.name} anheften`}
			title={route.pinned ? 'Nicht mehr anheften' : 'Anheften'}
			aria-pressed={route.pinned}
			onClick={() => onTogglePin(route.id)}
		>
			<StarIcon filled={route.pinned} />
		</button>
	</span>
)

/** Recents shown before "+N weitere" expands the list. */
const VISIBLE_RECENTS = 3

export const RouteChips = ({ routes, onPick, onTogglePin }: {
	routes: RouteEntry[]
	onPick: (route: RouteEntry) => void
	onTogglePin: (id: string) => void
}) => {
	const [showAll, setShowAll] = useState(false)
	if (routes.length === 0) return null

	const now = Date.now()
	const pinned = routes.filter(route => route.pinned)
	// Pinned routes are never truncated: a person who starred nine routes meant
	// all nine. Recents collapse to three, with the rest one tap away - eight
	// visible rows of history pushed the date fields around on every search.
	const recent = routes.filter(route => !route.pinned)
	const shownRecent = showAll ? recent : recent.slice(0, VISIBLE_RECENTS)
	const hiddenCount = recent.length - VISIBLE_RECENTS

	return (
		<>
			{pinned.length > 0 && (
				<div className="route-group">
					<p className="caption">Angeheftet</p>
					<div className="route-chips" role="group" aria-label="Angeheftete Strecken">
						{pinned.map(route => (
							<Chip key={route.id} route={route} now={now} onPick={onPick} onTogglePin={onTogglePin} />
						))}
					</div>
				</div>
			)}
			{recent.length > 0 && (
				<div className="route-group">
					<p className="caption">Zuletzt</p>
					<div className="route-chips" role="group" aria-label="Zuletzt gesuchte Strecken">
						{shownRecent.map(route => (
							<Chip key={route.id} route={route} now={now} onPick={onPick} onTogglePin={onTogglePin} />
						))}
						{hiddenCount > 0 && (
							<button
								type="button"
								className="chip-button"
								onClick={() => setShowAll(current => !current)}
							>
								{showAll ? 'weniger anzeigen' : `+${hiddenCount} weitere`}
							</button>
						)}
					</div>
				</div>
			)}
		</>
	)
}
