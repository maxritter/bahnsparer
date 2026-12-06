import { useId, useState } from 'react'
import { MAX_VIA_STOPS, type FareOptions, type Station, type ViaStop } from '../lib/types.js'
import type { DbApi } from '../lib/db-api.js'
import { StationInput } from './StationInput.js'
import { PlusIcon, TrashIcon } from './Icons.js'
import { Group, isUnlisted, optionValue, selectNumber } from './SearchOptionsParts.js'

/** Global minimums the request can express, including the reported same-platform case. */
export const TRANSFER_MINUTES = [5, 10, 15, 20, 25, 30, 35, 40, 45] as const

/** Per-via minimums; longer stays remain useful for deliberately split routes. */
export const VIA_DWELL_MINUTES = [5, 10, 15, 20, 25, 30, 35, 40, 45, 60, 90, 120] as const

const viaMinutesLabel = (minutes: number): string => {
	if (minutes < 60) {
		return `mind. ${minutes} min`
	}
	const hours = Math.floor(minutes / 60)
	const rest = minutes % 60
	return rest === 0 ? `mind. ${hours} h` : `mind. ${hours} h ${rest} min`
}

/**
 * bahn.de's own Umstiege picker: any, direct, or at most one or two. DB
 * accepts two via stops at most, so "max. 3" never changed an answer (2026-09
 * design, 3b). A stored 3 still applies; it just has no button of its own.
 */
export const TRANSFER_CHOICES: Array<{ value: number | null, label: string }> = [
	{ value: null, label: 'egal' },
	{ value: 0, label: 'Direkt' },
	{ value: 1, label: 'max. 1' },
	{ value: 2, label: 'max. 2' },
]

export const TRANSFER_CHOICE_VALUES: number[] = TRANSFER_CHOICES.flatMap(choice => (choice.value === null ? [] : [choice.value]))

const ViaRow = ({ stop, selectId, onDwell, onRemove }: {
	stop: ViaStop
	selectId: string
	onDwell: (minutes: number | null) => void
	onRemove: () => void
}) => (
	<div className="via-box via-row">
		<span className="via-name">{stop.name}</span>
		<label className="via-time" htmlFor={selectId}>
			<span className="caption">Mindestzeit</span>
			<select
				id={selectId}
				aria-label={`Mindestzeit in ${stop.name}`}
				value={optionValue(stop.dwellMinutes)}
				onChange={event => onDwell(selectNumber(event.target.value))}
			>
				<option value="">DB-Standard</option>
				{VIA_DWELL_MINUTES.map(minutes => (
					<option key={minutes} value={minutes}>{viaMinutesLabel(minutes)}</option>
				))}
				{isUnlisted(VIA_DWELL_MINUTES, stop.dwellMinutes) && <option value={stop.dwellMinutes}>{viaMinutesLabel(stop.dwellMinutes)}</option>}
			</select>
		</label>
		<button
			type="button"
			className="icon-button is-danger"
			aria-label={`${stop.name} entfernen`}
			onClick={onRemove}
		>
			<TrashIcon />
		</button>
	</div>
)

const ViaAdd = ({ api, adding, stopCount, onStart, onAdd }: {
	api: DbApi
	adding: boolean
	stopCount: number
	onStart: () => void
	onAdd: (station: Station | null) => void
}) => {
	if (!adding) {
		return (
			<button
				type="button"
				className="chip-button option-add"
				onClick={onStart}
			>
				<PlusIcon /> &Uuml;ber Bahnhof <span className="caption">(max. {MAX_VIA_STOPS})</span>
			</button>
		)
	}
	return (
		<div className="via-box">
			<StationInput
				// Remounted once a stop is added, so the field does not keep the
				// name of the station it has already handed over.
				key={stopCount}
				api={api}
				label={'\u00dcber Bahnhof'}
				placeholder={'\u00dcber ...'}
				value={null}
				onChange={onAdd}
			/>
		</div>
	)
}

export const RouteGroup = ({ options, api, routeOnly, patch }: {
	options: FareOptions
	api: DbApi
	routeOnly: boolean
	patch: (part: Partial<FareOptions>) => void
}) => {
	const id = useId()
	/** The via field is only on screen while a station is being added. */
	const [addingVia, setAddingVia] = useState(false)

	const addVia = (station: Station | null): void => {
		if (!station) {
			return
		}
		setAddingVia(false)
		if (options.via.length >= MAX_VIA_STOPS) {
			return
		}
		if (options.via.some(stop => stop.id === station.id)) {
			return
		}
		patch({ via: [...options.via, { id: station.id, name: station.name, dwellMinutes: null }] })
	}

	const setDwell = (index: number, dwellMinutes: number | null): void => patch({
		via: options.via.map((current, i) => (i === index ? { ...current, dwellMinutes } : current)),
	})

	return (
		<Group title={routeOnly ? 'Umsteigen & Route' : 'Umstiege'}>
			{!routeOnly && <fieldset className="segmented is-wrap" aria-label="Umstiege">
				{TRANSFER_CHOICES.map(choice => (
					<button
						key={String(choice.value)}
						type="button"
						aria-pressed={options.maxTransfers === choice.value}
						onClick={() => patch({ maxTransfers: choice.value })}
					>{choice.label}</button>
				))}
			</fieldset>}
			<label className="option-inline">
				<span className="caption">Mindest-Umsteigezeit</span>
				<select
					value={optionValue(options.minTransferMinutes)}
					onChange={event => patch({ minTransferMinutes: selectNumber(event.target.value) })}
				>
					<option value="">DB-Standard</option>
					{TRANSFER_MINUTES.map(minutes => (
						<option key={minutes} value={minutes}>mind. {minutes} min</option>
					))}
					{isUnlisted(TRANSFER_MINUTES, options.minTransferMinutes) && <option value={options.minTransferMinutes}>mind. {options.minTransferMinutes} min</option>}
				</select>
			</label>

			{/* A via stop is one box: the station, the time it must allow there,
			    and its Entfernen. The box only exists once a stop is being added
			    (2026-09 design, 3b). */}
			{options.via.map((stop, index) => (
				<ViaRow
					key={stop.id}
					stop={stop}
					selectId={`${id}-via-dwell-${index}`}
					onDwell={minutes => setDwell(index, minutes)}
					onRemove={() => patch({ via: options.via.filter((_, i) => i !== index) })}
				/>
			))}
			{options.via.length < MAX_VIA_STOPS && (
				<ViaAdd
					api={api}
					adding={addingVia}
					stopCount={options.via.length}
					onStart={() => setAddingVia(true)}
					onAdd={addVia}
				/>
			)}
		</Group>
	)
}
