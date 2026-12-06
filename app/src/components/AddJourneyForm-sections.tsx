import type { ReactNode, RefObject } from 'react'
import type { DbApi } from '../lib/db-api.js'
import type { VendoApi } from '../lib/db-vendo.js'
import { longDate } from '../lib/labels.js'
import { noFilters, type CalendarCell, type Connection, type FareOptions, type Station } from '../lib/types.js'
import { ConnectionPicker } from './ConnectionPicker.js'
import { StationInput, type StationInputHandle } from './StationInput.js'

const stubDay = (isoDay: string): CalendarCell => ({
	isoDay,
	past: false,
	fromCache: true,
})

const ignore = (): void => {}

/** The origin and destination pair both add forms share. */
export interface RouteStationsProps {
	api: DbApi
	vendoApi: VendoApi
	origin: Station | null
	destination: Station | null
	onOriginChange: (station: Station | null) => void
	onDestinationChange: (station: Station | null) => void
	originField: RefObject<StationInputHandle | null>
	destinationField: RefObject<StationInputHandle | null>
}

const RouteStations = ({
	api, vendoApi, origin, destination, onOriginChange, onDestinationChange, originField, destinationField,
}: RouteStationsProps) => {
	const ends = [
		{ label: 'Startbahnhof', placeholder: 'Von', value: origin, onChange: onOriginChange, field: originField },
		{ label: 'Zielbahnhof', placeholder: 'Nach', value: destination, onChange: onDestinationChange, field: destinationField },
	]
	return (
		<div className="add-route">
			{ends.map(end => (
				<StationInput
					key={end.label}
					api={api}
					vendoApi={vendoApi}
					label={end.label}
					placeholder={end.placeholder}
					value={end.value}
					onChange={end.onChange}
					ref={end.field}
				/>
			))}
		</div>
	)
}

/** The travel-day input bounded by the shown range. */
export interface TravelDayProps {
	day: string
	earliestDay: string
	ceiling: string
	onDayChange: (day: string) => void
}

const TravelDayField = ({ label, day, earliestDay, ceiling, onDayChange }: TravelDayProps & { label: string }) => (
	<label className="add-field">
		{label}
		<input
			type="date"
			value={day}
			min={earliestDay}
			max={ceiling}
			onChange={event => onDayChange(event.target.value)}
		/>
	</label>
)

const FormError = ({ error }: { error: string | null }) => (
	error ? <p className="error" role="alert">{error}</p> : null
)

/** One collapsible way to add a trip; its body renders only while open. */
export const AddDisclosure = ({ open, title, caption, onToggle, children }: {
	open: boolean
	title: string
	caption: string
	onToggle: (open: boolean) => void
	children: ReactNode
}) => (
	<details
		className="disclosure add-route-disclosure"
		open={open}
		onToggle={event => onToggle(event.currentTarget.open)}
	>
		<summary>
			<strong>{title}</strong>
			<span className="caption">{caption}</span>
		</summary>
		{open && children}
	</details>
)

export const LinkSection = ({ link, linkError, importing, onLinkChange, onApply }: {
	link: string
	linkError: string | null
	importing: boolean
	onLinkChange: (link: string) => void
	onApply: () => void
}) => (
	<div className="add-link">
		<label className="add-field">
			{'Buchungs-Link einf\u00fcgen'}
			<input
				type="text"
				value={link}
				placeholder="bahn.de- oder DB-Navigator-Link"
				onChange={event => onLinkChange(event.target.value)}
			/>
		</label>
		<p className="caption">
			&Uuml;bernimmt Zeiten, Z&uuml;ge und Gleise. Im DB Navigator &bdquo;Reise teilen&ldquo; w&auml;hlen.
		</p>
		<FormError error={linkError} />
		<button
			type="button"
			className="book"
			disabled={!link.trim() || importing}
			onClick={onApply}
		>
			{importing ? 'Lade \u2026' : '\u00dcbernehmen'}
		</button>
	</div>
)

export const DbImportEntry = ({ available, onOpen }: { available: boolean, onOpen: () => void }) => {
	if (!available) {
		return (
			<p className="caption">
				DB-Konto-Import: nur auf Android und iOS.
			</p>
		)
	}
	return (
		<div className="add-link">
			<button type="button" className="book is-quiet" onClick={onOpen}>
				Aus DB-Konto importieren
			</button>
			<p className="caption">Aktuelle und vergangene Buchungen.</p>
		</div>
	)
}

export const TicketForm = ({
	route, travelDay, fare, onFareChange, boughtWithDb, onBoughtWithDbChange, error, onSubmit,
}: {
	route: RouteStationsProps
	travelDay: TravelDayProps
	fare: string
	onFareChange: (fare: string) => void
	boughtWithDb: boolean
	onBoughtWithDbChange: (boughtWithDb: boolean) => void
	error: string | null
	onSubmit: (event: React.SubmitEvent<HTMLFormElement>) => void
}) => (
	<form className="add-form" onSubmit={onSubmit}>
		<p className="caption">
			<strong>Flex-Ticket:</strong> G&uuml;ltigkeit f&uuml;r den gew&auml;hlten Zug selbst pr&uuml;fen.
		</p>
		<RouteStations {...route} />
		<TravelDayField label={'Reisetag f\u00fcr vorhandenes Ticket'} {...travelDay} />
		<label className="add-field">
			{'Gezahlter Fahrpreis'}
			<span className="claim-money">
				<input
					type="text"
					inputMode="decimal"
					aria-label="Gezahlter Fahrpreis"
					value={fare}
					placeholder="z. B. 89,90"
					onChange={event => onFareChange(event.target.value)}
				/>
				<span className="claim-currency" aria-hidden="true">&euro;</span>
			</span>
		</label>
		<label className="existing-ticket-db-purchase">
			<input
				type="checkbox"
				checked={boughtWithDb}
				onChange={event => onBoughtWithDbChange(event.target.checked)}
			/>
			<span>Bei DB gekauft</span>
		</label>
		<p className="caption">BahnBonus-Punkte werden nie als Geldwert verrechnet.</p>
		<FormError error={error} />
		<button type="submit" className="book is-quiet">
			Verbindungen f&uuml;r Ticket anzeigen
		</button>
	</form>
)

export const RouteForm = ({ route, travelDay, error, onSubmit }: {
	route: RouteStationsProps
	travelDay: TravelDayProps
	error: string | null
	onSubmit: (event: React.SubmitEvent<HTMLFormElement>) => void
}) => (
	<form className="add-form" onSubmit={onSubmit}>
		<RouteStations {...route} />
		<TravelDayField label="Reisetag" {...travelDay} />
		<FormError error={error} />
		<button type="submit" className="book is-quiet">Verbindungen anzeigen</button>
	</form>
)

/** The train list for a trip without a booking: the arrival Bahnsparer records. */
export const JourneyPick = ({ api, options, origin, destination, day, picked, onSelect, onChangeRoute }: {
	api: DbApi
	options: FareOptions
	origin: Station
	destination: Station
	day: string
	picked: Connection | null
	onSelect: (connection: Connection | null) => void
	onChangeRoute: () => void
}) => (
	<div className="add-pick">
		<div className="add-route-summary">
			<div>
				<strong>{origin.name} {'\u2192'} {destination.name}</strong>
				<span>{longDate(day)}</span>
			</div>
			<button type="button" onClick={onChangeRoute}>
				&Auml;ndern
			</button>
		</div>
		<p className="caption">W&auml;hle den Zug, dessen Ankunft Bahnsparer aufzeichnen soll.</p>

		<ConnectionPicker
			key={`${origin.id}-${destination.id}-${day}`}
			cell={stubDay(day)}
			api={api}
			operators={[]}
			origin={origin}
			destination={destination}
			filters={noFilters()}
			options={options}
			compareFirstClass={false}
			ownsDeutschlandTicket={false}
			selected={picked}
			selectedTrip={null}
			watched={false}
			offerWatch={false}
			onSelect={onSelect}
			onSelectTrip={ignore}
			onWatchDay={ignore}
		/>
	</div>
)
