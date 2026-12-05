import { useId, useState } from 'react'
import { PRODUCT_LABELS } from '../lib/labels.js'
import {
	ALL_PRODUCTS, LONG_DISTANCE_PRODUCTS, MAX_VIA_STOPS, REGIONAL_PRODUCTS, canHoldDeutschlandTicket,
	type FareOptions, type ProductKey, type Station,
} from '../lib/types.js'
import { StationInput } from './StationInput.js'
import { TravellerEditor } from './TravellerEditor.js'
import { PlusIcon, TrashIcon } from './Icons.js'
import type { DbApi } from '../lib/db-api.js'

/** Global minimums the request can express, including the reported same-platform case. */
export const TRANSFER_MINUTES = [5, 10, 15, 20, 25, 30, 35, 40, 45] as const

/** Per-via minimums; longer stays remain useful for deliberately split routes. */
export const VIA_DWELL_MINUTES = [5, 10, 15, 20, 25, 30, 35, 40, 45, 60, 90, 120] as const

const viaMinutesLabel = (minutes: number): string => {
	if (minutes < 60) return `mind. ${minutes} min`
	const hours = Math.floor(minutes / 60)
	const rest = minutes % 60
	return rest === 0 ? `mind. ${hours} h` : `mind. ${hours} h ${rest} min`
}

/**
 * bahn.de's own Umstiege picker: any, direct, or at most one or two. DB
 * accepts two via stops at most, so "max. 3" never changed an answer (2026-09
 * design, 3b). A stored 3 still applies; it just has no button of its own.
 */
const TRANSFER_CHOICES: Array<{ value: number | null, label: string }> = [
	{ value: null, label: 'egal' },
	{ value: 0, label: 'Direkt' },
	{ value: 1, label: 'max. 1' },
	{ value: 2, label: 'max. 2' },
]

type ProductPreset = 'all' | 'long' | 'regional' | 'custom'

const presetOf = (products: ProductKey[]): ProductPreset => {
	const same = (a: ProductKey[]): boolean =>
		a.length === products.length && a.every(product => products.indexOf(product) !== -1)
	if (same(ALL_PRODUCTS)) return 'all'
	if (same(LONG_DISTANCE_PRODUCTS)) return 'long'
	if (same(REGIONAL_PRODUCTS)) return 'regional'
	return 'custom'
}

/**
 * A titled block of options. With an `action` the title shares its line with
 * that control (a legend cannot hold one without lending it its name).
 */
const Group = ({ title, action, children }: {
	title: React.ReactNode
	action?: React.ReactNode
	children: React.ReactNode
}) => {
	const id = useId()
	if (!action) {
		return (
			<fieldset className="option-group">
				<legend>{title}</legend>
				{children}
			</fieldset>
		)
	}
	return (
		<fieldset className="option-group" aria-labelledby={`${id}-title`}>
			<div className="option-head">
				<span id={`${id}-title`} className="option-legend">{title}</span>
				{action}
			</div>
			{children}
		</fieldset>
	)
}

/** A labelled switch with an optional one-line reason underneath. */
const SwitchRow = ({ checked, onChange, label, caption }: {
	checked: boolean
	onChange: (next: boolean) => void
	label: string
	caption?: string
}) => (
	<label className="switch option-switch">
		<input type="checkbox" aria-label={label} aria-description={caption} checked={checked} onChange={event => onChange(event.target.checked)} />
		<span>
			{label}
			{caption && <span className="caption">{caption}</span>}
		</span>
	</label>
)

/**
 * Controlled query fields, composed into the traveller and connection sheets.
 * These change the DB question; local result filters still reuse loaded fares.
 * The parent owns the draft and applies it in one step.
 */
export const SearchOptions = ({ options, api, onChange, compareFirstClass, onCompareFirstClass, section = 'all' }: {
	options: FareOptions
	api: DbApi
	onChange: (next: FareOptions) => void
	/**
	 * The additive first-class check for an opened day. One answer for the
	 * whole app - the profile's default - so the switch here writes that
	 * setting rather than a second copy of it.
	 */
	compareFirstClass?: boolean
	onCompareFirstClass?: (next: boolean) => void
	section?: 'all' | 'travellers' | 'common' | 'route' | 'products'
}) => {
	const id = useId()
	const patch = (part: Partial<FareOptions>): void => onChange({ ...options, ...part })
	const preset = presetOf(options.products)
	/** The via field is only on screen while a station is being added. */
	const [addingVia, setAddingVia] = useState(false)
	const ticketCapable = options.travellers.filter(canHoldDeutschlandTicket).length
	const ticketHolders = options.travellers.filter(traveller => traveller.deutschlandTicket === true).length

	const setPreset = (next: ProductPreset): void => {
		if (next === 'all') patch({ products: [...ALL_PRODUCTS] })
		else if (next === 'long') patch({ products: [...LONG_DISTANCE_PRODUCTS] })
		else if (next === 'regional') patch({ products: [...REGIONAL_PRODUCTS] })
	}

	const toggleProduct = (product: ProductKey): void => {
		const next = options.products.indexOf(product) === -1
			? ALL_PRODUCTS.filter(key => key === product || options.products.indexOf(key) !== -1)
			: options.products.filter(key => key !== product)
		// An empty product list would ask DB for nothing at all.
		patch({ products: next.length ? next : [product] })
	}

	const addVia = (station: Station | null): void => {
		if (!station) return
		setAddingVia(false)
		if (options.via.length >= MAX_VIA_STOPS) return
		if (options.via.some(stop => stop.id === station.id)) return
		patch({ via: [...options.via, { id: station.id, name: station.name, dwellMinutes: null }] })
	}

	const ticketSwitch = (
				<SwitchRow
					checked={ticketHolders > 0}
					onChange={on => patch({
						travellers: options.travellers.map(traveller => ({
							...traveller,
							deutschlandTicket: on && canHoldDeutschlandTicket(traveller),
						})),
					})}
					label="Deutschlandticket vorhanden"
					caption={ticketHolders > 0 && ticketHolders < ticketCapable
						? `${ticketHolders} von ${ticketCapable} Personen \u2013 je Person unter Reisende`
						: 'Berechnet nur die Z\u00fcge, die das Ticket nicht abdeckt.'}
				/>
	)

	return (
		<div className="options">
			{(section === 'all' || section === 'travellers') && <>
			<Group title="Reisende">
				{section === 'travellers' && ticketSwitch}
				<TravellerEditor
					travellers={options.travellers}
					layout={section === 'travellers' ? 'fields' : 'compact'}
					onChange={travellers => patch({ travellers })}
				/>
			</Group>

			<Group title="Klasse">
				<div className="segmented" role="group" aria-label="Klasse">
					<button
						type="button" aria-pressed={!options.firstClass}
						onClick={() => patch({ firstClass: false })}
					>2. Klasse</button>
					<button
						type="button" aria-pressed={options.firstClass}
						onClick={() => patch({ firstClass: true, deutschlandTicketOnly: false })}
					>1. Klasse</button>
				</div>
				{/* Only beside a second-class search: in first class there is
				    nothing to compare against. */}
				{!options.firstClass && compareFirstClass !== undefined && onCompareFirstClass && (
					<SwitchRow
						checked={compareFirstClass}
						onChange={onCompareFirstClass}
						label="1. Klasse im Vergleich zeigen"
						caption="zeigt den 1.-Klasse-Preis in der Liste"
					/>
				)}
			</Group>

			<div className="option-group option-switches">
				{section === 'travellers' && <h3 className="filter-section-title">Tickets &amp; Mitnahme</h3>}
				<SwitchRow
					checked={options.bikeCarriage}
					onChange={bikeCarriage => patch({ bikeCarriage })}
					label="Fahrradmitnahme"
					caption={options.bikeCarriage ? 'Die Fahrradkarte kaufst du beim Anbieter dazu.' : undefined}
				/>
				{/* The ticket lives on the person (TravellerEditor), but behind
				    "Aendern" nobody found it - "gibt es eine Option einzutragen,
				    dass man ein Deutschlandticket besitzt?" (user report, 1.16.0,
				    2026-09-07). This switch sets it for everyone who can hold one;
				    a mixed group keeps its per-person choice and says so. */}
				{section === 'all' && ticketSwitch}
				<SwitchRow
					checked={options.deutschlandTicketOnly}
					onChange={on => patch({
						deutschlandTicketOnly: on,
						...(on ? { firstClass: false } : {}),
					})}
					label="Nur D-Ticket-Verbindungen"
				/>
				{section === 'all' && <SwitchRow
					checked={options.arriveBy}
					onChange={arriveBy => patch({ arriveBy })}
					label="Nach Ankunft suchen"
					caption={'z.\u00a0B. bis 14:00 am Ziel sein'}
				/>}
			</div>
			</>}

			{section === 'common' && <Group title={'Z\u00fcge & Umstiege'}>
				<label className="filter-field"><span className="caption">Umstiege h&ouml;chstens</span>
					<select value={options.maxTransfers ?? ''} onChange={event => patch({ maxTransfers: event.target.value === '' ? null : Number(event.target.value) })}>
						{TRANSFER_CHOICES.map(choice => <option key={String(choice.value)} value={choice.value ?? ''}>{choice.value === null ? 'Ohne Limit' : choice.label}</option>)}
						{options.maxTransfers !== null && !TRANSFER_CHOICES.some(choice => choice.value === options.maxTransfers) && <option value={options.maxTransfers}>max. {options.maxTransfers}</option>}
					</select>
				</label>
				<div className="segmented" role="group" aria-label="Zugarten">
					<button type="button" aria-pressed={preset === 'all'} onClick={() => setPreset('all')}>Alle</button>
					<button type="button" aria-pressed={preset === 'long'} onClick={() => setPreset('long')}>Fernverkehr</button>
					<button type="button" aria-pressed={preset === 'regional'} onClick={() => setPreset('regional')}>Nahverkehr</button>
				</div>
			</Group>}
			{(section === 'all' || section === 'products') &&
			<Group title={section === 'products' ? 'Einzelne Verkehrsmittel' : 'Z\u00fcge'}>
				{section === 'all' && <div className="segmented" role="group" aria-label="Zugarten">
					<button type="button" aria-pressed={preset === 'all'} onClick={() => setPreset('all')}>Alle</button>
					<button type="button" aria-pressed={preset === 'long'} onClick={() => setPreset('long')}>Fernverkehr</button>
					<button type="button" aria-pressed={preset === 'regional'} onClick={() => setPreset('regional')}>Nahverkehr</button>
				</div>}
					<div className="chips">
						{ALL_PRODUCTS.map(product => (
							<label key={product} className="chip">
								<input
									type="checkbox"
									checked={options.products.indexOf(product) !== -1}
									onChange={() => toggleProduct(product)}
								/>
								{PRODUCT_LABELS[product]}
							</label>
						))}
					</div>
			</Group>}

			{(section === 'all' || section === 'route') &&
			<Group title={section === 'route' ? 'Umsteigen & Route' : 'Umstiege'}>
				{section === 'all' && <div className="segmented is-wrap" role="group" aria-label="Umstiege">
					{TRANSFER_CHOICES.map(choice => (
						<button
							key={String(choice.value)}
							type="button"
							aria-pressed={options.maxTransfers === choice.value}
							onClick={() => patch({ maxTransfers: choice.value })}
						>{choice.label}</button>
					))}
				</div>}
				<label className="option-inline">
					<span className="caption">Mindest-Umsteigezeit</span>
					<select
						value={options.minTransferMinutes === null ? '' : String(options.minTransferMinutes)}
						onChange={event => patch({ minTransferMinutes: event.target.value === '' ? null : Number(event.target.value) })}
					>
						<option value="">DB-Standard</option>
						{TRANSFER_MINUTES.map(minutes => (
							<option key={minutes} value={minutes}>mind. {minutes} min</option>
						))}
						{options.minTransferMinutes !== null && !TRANSFER_MINUTES.some(minutes => minutes === options.minTransferMinutes) && <option value={options.minTransferMinutes}>mind. {options.minTransferMinutes} min</option>}
					</select>
				</label>

				{/* A via stop is one box: the station, the time it must allow there,
				    and its Entfernen. The box only exists once a stop is being added
				    (2026-09 design, 3b). */}
				{options.via.map((stop, index) => (
					<div className="via-box via-row" key={stop.id}>
						<span className="via-name">{stop.name}</span>
						<label className="via-time" htmlFor={`${id}-via-dwell-${index}`}>
							<span className="caption">Mindestzeit</span>
							<select
								id={`${id}-via-dwell-${index}`}
								aria-label={`Mindestzeit in ${stop.name}`}
								value={stop.dwellMinutes === null ? '' : String(stop.dwellMinutes)}
								onChange={event => patch({
									via: options.via.map((current, i) => (i === index
										? { ...current, dwellMinutes: event.target.value === '' ? null : Number(event.target.value) }
										: current)),
								})}
							>
								<option value="">DB-Standard</option>
								{VIA_DWELL_MINUTES.map(minutes => (
									<option key={minutes} value={minutes}>{viaMinutesLabel(minutes)}</option>
								))}
								{stop.dwellMinutes !== null && !VIA_DWELL_MINUTES.some(minutes => minutes === stop.dwellMinutes) && <option value={stop.dwellMinutes}>{viaMinutesLabel(stop.dwellMinutes)}</option>}
							</select>
						</label>
						<button
							type="button"
							className="icon-button is-danger"
							aria-label={`${stop.name} entfernen`}
							onClick={() => patch({ via: options.via.filter((_, i) => i !== index) })}
						>
							<TrashIcon />
						</button>
					</div>
				))}
				{options.via.length < MAX_VIA_STOPS && (
					addingVia
						? (
							<div className="via-box">
								<StationInput
									// Remounted once a stop is added, so the field does not keep the
									// name of the station it has already handed over.
									key={options.via.length}
									api={api}
									label={'\u00dcber Bahnhof'}
									placeholder={'\u00dcber ...'}
									value={null}
									onChange={addVia}
								/>
							</div>
						)
						: (
							<button
								type="button"
								className="chip-button option-add"
								onClick={() => setAddingVia(true)}
							>
								<PlusIcon /> &Uuml;ber Bahnhof <span className="caption">(max. {MAX_VIA_STOPS})</span>
							</button>
						)
				)}
			</Group>}
		</div>
	)
}
