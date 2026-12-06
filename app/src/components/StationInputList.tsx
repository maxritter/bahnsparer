import type { KeyboardEvent, RefObject } from 'react'
import { stationTypeLabel } from '../lib/labels.js'
import type { Station } from '../lib/types.js'
import type { StationResults } from './StationInputHooks.js'
import { wrapIndex } from './StationInputLookup.js'

/** Arrow keys move the highlight one row, wrapping at both ends. */
const ARROW_STEPS: Partial<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1 }

/** Keyboard on the field while its list is open: move, pick or close. */
const handleListKey = (event: KeyboardEvent<HTMLInputElement>, { onStep, onEnter, onEscape }: {
	onStep: (step: number) => void
	onEnter: () => void
	onEscape: () => void
}) => {
	const step = ARROW_STEPS[event.key]
	if (step !== undefined) {
		event.preventDefault()
		onStep(step)
	} else if (event.key === 'Enter') {
		event.preventDefault()
		onEnter()
	} else if (event.key === 'Escape') {
		onEscape()
	}
}

/** The field's key handler: list keys act only while the list is shown. */
export const listKeyDown = ({ lookup, listShown, pick }: {
	lookup: Pick<StationResults, 'results' | 'active' | 'setActive' | 'setOpen'>
	listShown: boolean
	pick: (station: Station) => void
}) => (event: KeyboardEvent<HTMLInputElement>) => {
	if (!listShown) {
		return
	}
	const { results, active, setActive, setOpen } = lookup
	handleListKey(event, {
		onStep: step => setActive(i => wrapIndex(i + step, results.length)),
		onEnter: () => pick(results[active]),
		onEscape: () => setOpen(false),
	})
}

const StationOption = ({ station, id, selected, onPick, onHover }: {
	station: Station
	id: string
	selected: boolean
	onPick: (station: Station) => void
	onHover: () => void
}) => {
	const typeLabel = stationTypeLabel(station.products)
	return (
		<li
			id={id}
			// role="option" stays: a combobox popup with rich rows cannot be a native <select>/<option>.
			role="option"
			aria-selected={selected}
			onClick={event => {
				event.preventDefault()
				onPick(station)
			}}
			onKeyDown={event => {
				if (event.key === 'Enter' || event.key === ' ') {
					event.preventDefault()
					onPick(station)
				}
			}}
			onPointerEnter={onHover}
		>
			<strong>{station.name}</strong>
			{/* What kind of stop it is, as quiet second information - only
			    when DB's location answer actually says (2026-08 design). */}
			{typeLabel && (
				<span className="combo-sub caption">{typeLabel}</span>
			)}
		</li>
	)
}

/** The open suggestion list under the station field. */
export const StationList = ({ listId, results, active, geoLabel, pasteHint, listPress, onPick, onHover }: {
	listId: string
	results: Station[]
	active: number
	geoLabel: string | null
	/** The paste route exists only with a Vendo client to answer it. */
	pasteHint: boolean
	listPress: RefObject<boolean>
	onPick: (station: Station) => void
	onHover: (index: number) => void
}) => (
	<ul
		className="combo-list"
		id={listId}
		// role="listbox" stays: a combobox popup cannot be a native <select> or <datalist>.
		role="listbox"
		// A touch tap sends pointerup BEFORE the mousedown that moves focus,
		// so a guard dropped on pointerup let the blur settle on the top row
		// and the tapped row never got its click (Play review, 1.22.0).
		// Keeping focus in the field stops that blur for mouse and touch
		// alike; the guard stays up until the row's click or a cancel.
		onMouseDown={event => {
			event.preventDefault()
		}}
		onPointerDown={() => {
			listPress.current = true
		}}
		onPointerCancel={() => {
			listPress.current = false
		}}
	>
		{geoLabel && (
			<li className="combo-note caption" aria-hidden="true">
				Haltestellen nahe {geoLabel}
			</li>
		)}
		{results.map((station, index) => (
			<StationOption
				key={station.id}
				station={station}
				id={`${listId}-${index}`}
				selected={index === active}
				onPick={onPick}
				onHover={() => onHover(index)}
			/>
		))}
		{pasteHint && (
			<li className="combo-note combo-foot caption" aria-hidden="true">
				Auch ein Karten-Link oder Koordinaten lassen sich einf&uuml;gen.
			</li>
		)}
	</ul>
)
