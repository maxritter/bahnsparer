import { type RefObject, useState } from 'react'
import { StationInput, type StationInputHandle } from './StationInput.js'
import { SearchOptions } from './SearchOptions.js'
import { ConnectionOptions } from './ConnectionOptions.js'
import { ConfirmationDialog } from './ConfirmationDialog.js'
import { Sheet } from './Sheet.js'
import { ChevronIcon, CloseIcon, PlusIcon, SwapIcon } from './Icons.js'
import type { FareFilters, FareOptions, Station } from '../lib/types.js'
import type { OperatorProvider } from '../lib/operators.js'
import type { DbApi } from '../lib/db-api.js'
import type { VendoApi } from '../lib/db-vendo.js'
import type { MissingStations, OptionsDraft, OptionsPanel } from './SearchFormState.js'
import { connectionOptionSummary, travellerOptionSummary } from './SearchFormSummary.js'

const AltDestinationNote = ({ destination, altDestination, returnTrip }: {
	destination: Station
	altDestination: Station
	returnTrip: boolean
}) => (
	<p className="caption">
		Der Kalender zeigt Preise nach {destination.name}.
		{' '}Das zweite Ziel erscheint in der Verbindungsliste.
		{returnTrip && <> Die R&uuml;ckfahrt startet dann wahlweise in{' '}
			{destination.name} oder {altDestination.name}.</>}
	</p>
)

/** Start, Ziel and the optional second Ziel, each with its one action. */
export const StationFields = ({
	api, vendoApi, origin, destination, altDestination, returnTrip, missing, originField, destinationField,
	onOrigin, onDestination, onAltDestination, onSwap,
}: {
	api: DbApi
	vendoApi?: VendoApi
	origin: Station | null
	destination: Station | null
	altDestination: Station | null
	returnTrip: boolean
	missing: MissingStations | null
	originField: RefObject<StationInputHandle | null>
	destinationField: RefObject<StationInputHandle | null>
	onOrigin: (station: Station | null) => void
	onDestination: (station: Station | null) => void
	onAltDestination: (station: Station | null) => void
	onSwap: () => void
}) => {
	// Open when a station is already there, so a restored search or a swap does
	// not hide the field holding one of its two destinations.
	const [opened, setOpened] = useState(false)
	const secondStation = opened || altDestination !== null
	const removeSecondStation = (): void => {
		setOpened(false)
		onAltDestination(null)
	}
	return (
		<>
			{/* One action per row: Tauschen beside Start, Plus beside Ziel,
			    Entfernen beside the second destination (2026-08 design). */}
			<div className="field-row">
				<StationInput
					api={api} vendoApi={vendoApi} label="Startbahnhof" placeholder="Von"
					value={origin} onChange={onOrigin}
					invalid={missing?.origin === true}
					ref={originField}
				/>
				<button
					type="button"
					className="icon-button field-action swap"
					aria-label="Start und Ziel tauschen"
					onClick={onSwap}
				>
					<SwapIcon />
				</button>
			</div>
			<div className="field-row">
				<StationInput
					api={api} vendoApi={vendoApi} label="Zielbahnhof" placeholder="Nach"
					value={destination} onChange={onDestination}
					invalid={missing?.destination === true}
					ref={destinationField}
				/>
				{/* Keep the optional destination discoverable in the empty form. Once
				    its row exists, that row's own Entfernen replaces this action. */}
				{secondStation
					? <span className="field-action-space" aria-hidden="true" />
					: (
						<button
							type="button"
							className="icon-button field-action"
							aria-label="Weiteres Ziel hinzuf&uuml;gen"
							onClick={() => setOpened(true)}
						>
							<PlusIcon />
						</button>
					)}
			</div>

			{secondStation && (
				<div className="field-row">
					<StationInput
						api={api} vendoApi={vendoApi}
						label="Zweiter Zielbahnhof" placeholder="Oder nach"
						value={altDestination} onChange={onAltDestination}
					/>
					<button
						type="button"
						className="icon-button field-action"
						aria-label="Zweites Ziel entfernen"
						onClick={removeSecondStation}
					>
						<CloseIcon />
					</button>
				</div>
			)}
			{secondStation && altDestination && destination && (
				<AltDestinationNote destination={destination} altDestination={altDestination} returnTrip={returnTrip} />
			)}
		</>
	)
}

export const OptionRows = ({ options, filters, operators, compareFirstClass, disabled, onOpen }: {
	options: FareOptions
	filters: FareFilters
	operators: OperatorProvider[]
	compareFirstClass: boolean
	disabled: boolean
	onOpen: (panel: OptionsPanel) => void
}) => (
	<div className="search-option-rows">
		<button type="button" className="disclosure-row" aria-haspopup="dialog" disabled={disabled} onClick={() => onOpen('travellers')}>
			<span className="disclosure-row-copy"><strong>Reisende &amp; Tickets</strong><span className="caption">{travellerOptionSummary(options, compareFirstClass)}</span></span><ChevronIcon />
		</button>
		<button type="button" className="disclosure-row" aria-haspopup="dialog" disabled={disabled} onClick={() => onOpen('connections')}>
			<span className="disclosure-row-copy"><strong>Verbindungen &amp; Filter</strong><span className="caption">{connectionOptionSummary(options, filters, operators)}</span></span><ChevronIcon />
		</button>
	</div>
)

/**
 * The two shortcuts write through to the same option state the
 * sheet edits - they are query options, not filters, which is why
 * they are not in the Filter sheet.
 */
export const QuickOptions = ({ onlyIce, direct, disabled, onToggleIce, onToggleDirect }: {
	onlyIce: boolean
	direct: boolean
	disabled: boolean
	onToggleIce: () => void
	onToggleDirect: () => void
}) => (
	<fieldset className="search-quick-options" aria-label="Schnellauswahl">
		<label className="chip">
			<input
				type="checkbox"
				checked={onlyIce}
				disabled={disabled}
				onChange={onToggleIce}
			/>
			{'Nur ICE'}
		</label>
		<label className="chip">
			<input
				type="checkbox"
				checked={direct}
				disabled={disabled}
				onChange={onToggleDirect}
			/>
			{'Nur direkt'}
		</label>
	</fieldset>
)

const PANEL_TITLES: Record<OptionsPanel, string> = {
	travellers: 'Reisende & Tickets',
	connections: 'Verbindungen & Filter',
}

const PANEL_NOTES: Record<OptionsPanel, string> = {
	travellers: 'Der 1.-Klasse-Vergleich gilt auch als Profilstandard.',
	connections: 'Zugwahl, Umstiege und Route brauchen eine neue Suche. Filter wirken auf die geladenen Ergebnisse.',
}

const DraftEditor = ({ panel, draft, draftValid, api, operators, returnTrip, defaultOptions, defaultFilters, onDraft, onValidityChange }: {
	panel: OptionsPanel
	draft: OptionsDraft
	draftValid: boolean
	api: DbApi
	operators: OperatorProvider[]
	returnTrip: boolean
	defaultOptions: FareOptions
	defaultFilters: FareFilters
	onDraft: (part: Partial<OptionsDraft>) => void
	onValidityChange: (valid: boolean) => void
}) => {
	if (panel === 'travellers') {
		return (
			<><SearchOptions
				section="travellers"
				options={draft.options}
				api={api}
				onChange={options => onDraft({ options })}
				compareFirstClass={draft.compareFirstClass}
				onCompareFirstClass={compareFirstClass => onDraft({ compareFirstClass })}
			/>{!draftValid && <p className="error" role="alert">Das Alter muss zwischen 15 und 26 Jahren liegen.</p>}</>
		)
	}
	return (
		<ConnectionOptions
			options={draft.options} filters={draft.filters} defaultOptions={defaultOptions} defaultFilters={defaultFilters}
			api={api} operators={operators} returnTrip={returnTrip}
			onOptions={options => onDraft({ options })}
			onFilters={filters => onDraft({ filters })}
			onValidityChange={onValidityChange}
		/>
	)
}

/** The options sheet with its draft, and the question before a changed draft is dropped. */
export const OptionsSheet = ({
	panel, draft, draftValid, askDiscard, api, operators, returnTrip, defaultOptions, defaultFilters,
	onDraft, onValidityChange, onApply, onClose, onDiscard, onKeep,
}: {
	panel: OptionsPanel
	draft: OptionsDraft | null
	draftValid: boolean
	askDiscard: boolean
	api: DbApi
	operators: OperatorProvider[]
	returnTrip: boolean
	defaultOptions: FareOptions
	defaultFilters: FareFilters
	onDraft: (part: Partial<OptionsDraft>) => void
	onValidityChange: (valid: boolean) => void
	onApply: () => void
	onClose: () => void
	onDiscard: () => void
	onKeep: () => void
}) => (
	<>
		<Sheet
			open={draft !== null}
			title={PANEL_TITLES[panel]}
			className="search-options-sheet"
			onClose={onClose}
			footer={(
				<>
					<button type="button" className="is-primary is-block" onClick={onApply} disabled={!draftValid}>
						&Uuml;bernehmen
					</button>
					<p className="caption">{PANEL_NOTES[panel]}</p>
				</>
			)}
		>
			{draft && (
				<DraftEditor
					panel={panel}
					draft={draft}
					draftValid={draftValid}
					api={api}
					operators={operators}
					returnTrip={returnTrip}
					defaultOptions={defaultOptions}
					defaultFilters={defaultFilters}
					onDraft={onDraft}
					onValidityChange={onValidityChange}
				/>
			)}
		</Sheet>
		<ConfirmationDialog
			open={askDiscard}
			title={'\u00c4nderungen \u00fcbernehmen?'}
			description={'Du hast Reisende oder Optionen ge\u00e4ndert. Ohne \u00dcbernehmen sucht die App weiter mit dem, was die Karte zeigt.'}
			cancelLabel="Verwerfen"
			confirmLabel={'\u00dcbernehmen'}
			confirmDisabled={!draftValid}
			onClose={onKeep}
			onCancel={onDiscard}
			onConfirm={onApply}
		/>
	</>
)
