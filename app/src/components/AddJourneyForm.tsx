import type { ReactNode } from 'react'
import { addDays, todayInBerlin } from '../lib/calendar.js'
import type { DbApi } from '../lib/db-api.js'
import type { PreparedDbAccountJourneyImport } from '../lib/db-account-import.js'
import type { VendoApi } from '../lib/db-vendo.js'
import type { TrackJourneyDetails, TrackedJourney } from '../lib/journeys.js'
import type { Connection, FareOptions, Station } from '../lib/types.js'
import { manualFlexTicket, type DayRange } from './AddJourneyForm-logic.js'
import {
	AddDisclosure, DbImportEntry, JourneyPick, LinkSection, RouteForm, TicketForm,
	type RouteStationsProps, type TravelDayProps,
} from './AddJourneyForm-sections.js'
import {
	applyLink, closeSheet, confirmJourney, confirmTicket, sheetTitle, submitRoute, toggleDisclosure,
	useAddJourneyState, type AddJourneyDeps, type PickKind,
} from './AddJourneyForm-state.js'
import { DbImportSheet } from './DbAccountImport.js'
import { ExistingTicketConnectionPicker } from './ExistingTicketPicker.js'
import { PlusIcon } from './Icons.js'
import { Sheet } from './Sheet.js'
import type { DbImportStatus } from './SyncSettings.js'

/** What the F9 sheet needs from the app; absent off Android and iOS. */
export interface DbImportProps {
	status: DbImportStatus
	existing: TrackedJourney[]
	prepare: () => Promise<PreparedDbAccountJourneyImport>
	onCommit: (prepared: PreparedDbAccountJourneyImport, selection: string[]) => void
	onOpenProfile: () => void
}

/**
 * The one sheet that fills the Fahrten list from outside a search (F8,
 * 2026-08 design): a booking link first, the DB account as the second way,
 * and - behind a disclosure - the route form for a trip without either.
 */
export const AddJourneyForm = ({
	api, vendoApi, options, earliestDay, latestDay, defaultOpen, dbImport, onTrack,
}: {
	api: DbApi
	vendoApi: VendoApi
	options: FareOptions
	earliestDay: string
	latestDay: string | null
	defaultOpen?: boolean
	/** The DB-account import; undefined where the app cannot sign in (web, desktop). */
	dbImport?: DbImportProps
	onTrack: (connection: Connection, details?: TrackJourneyDetails) => void
}) => {
	const sheet = useAddJourneyState(earliestDay, defaultOpen)
	const { view, pickKind, origin, destination, day, picked, error } = sheet

	const ceiling = latestDay ?? addDays(todayInBerlin(), 90)
	const range: DayRange = { earliestDay, ceiling }
	const deps: AddJourneyDeps = { api, options, range, onTrack }
	const close = (): void => closeSheet(sheet)

	const submit = (kind: PickKind) => (event: React.SubmitEvent<HTMLFormElement>): void => {
		event.preventDefault()
		submitRoute(sheet, kind, range)
	}

	const editTicket = (): void => {
		sheet.setView('add')
		sheet.setTicketOpen(true)
	}

	const editRoute = (): void => {
		sheet.setView('add')
		sheet.setRouteOpen(true)
		sheet.setPicked(null)
	}

	const changeLink = (value: string): void => {
		sheet.setLink(value)
		sheet.setLinkError(null)
	}

	const changeFare = (value: string): void => {
		sheet.setTicketFare(value)
		sheet.setError(null)
	}

	const changeOrigin = (station: Station | null): void => {
		sheet.setOrigin(station)
		sheet.setPicked(null)
	}

	const changeDestination = (station: Station | null): void => {
		sheet.setDestination(station)
		sheet.setPicked(null)
	}

	const changeDay = (value: string): void => {
		sheet.setDay(value)
		sheet.setPicked(null)
	}

	const routeStations = (kind: PickKind): RouteStationsProps => ({
		api,
		vendoApi,
		origin,
		destination,
		onOriginChange: changeOrigin,
		onDestinationChange: changeDestination,
		originField: sheet.fields[kind].origin,
		destinationField: sheet.fields[kind].destination,
	})
	const travelDay: TravelDayProps = { day, earliestDay, ceiling, onDayChange: changeDay }

	const addOptions = (
		<>
			<LinkSection
				link={sheet.link}
				linkError={sheet.linkError}
				importing={sheet.importing}
				onLinkChange={changeLink}
				onApply={() => applyLink(sheet, deps)}
			/>

			<p className="add-or caption" aria-hidden="true"><span>oder</span></p>

			<DbImportEntry available={dbImport !== undefined} onOpen={() => sheet.setView('db')} />

			<AddDisclosure
				open={sheet.ticketOpen}
				title="Vorhandenes Ticket"
				caption="Flex-Ticket selbst eintragen"
				onToggle={open => toggleDisclosure(sheet, 'ticket', open)}
			>
				<TicketForm
					route={routeStations('ticket')}
					travelDay={travelDay}
					fare={sheet.ticketFare}
					onFareChange={changeFare}
					boughtWithDb={sheet.ticketBoughtWithDb}
					onBoughtWithDbChange={sheet.setTicketBoughtWithDb}
					error={error}
					onSubmit={submit('ticket')}
				/>
			</AddDisclosure>

			{/* The route form stays for a trip without any link. */}
			<AddDisclosure
				open={sheet.routeOpen}
				title="Ohne Link"
				caption="Strecke und Reisetag eingeben"
				onToggle={open => toggleDisclosure(sheet, 'journey', open)}
			>
				<RouteForm
					route={routeStations('journey')}
					travelDay={travelDay}
					error={error}
					onSubmit={submit('journey')}
				/>
			</AddDisclosure>
		</>
	)

	const sheetBody = (): ReactNode => {
		if (view !== 'pick' || !origin || !destination) {
			return addOptions
		}
		if (pickKind === 'ticket') {
			return (
				<ExistingTicketConnectionPicker
					api={api}
					origin={origin}
					destination={destination}
					day={day}
					options={options}
					ticket={manualFlexTicket(sheet.ticketBoughtWithDb)}
					submitLabel="Ticket zur Fahrt hinzuf&uuml;gen"
					onEdit={editTicket}
					onConfirm={connection => confirmTicket(sheet, connection, onTrack)}
				/>
			)
		}
		return (
			<JourneyPick
				api={api}
				options={options}
				origin={origin}
				destination={destination}
				day={day}
				picked={picked}
				onSelect={sheet.setPicked}
				onChangeRoute={editRoute}
			/>
		)
	}

	const journeyFooter = (
		<>
			<button type="button" className="is-primary" disabled={picked === null} onClick={() => confirmJourney(sheet, onTrack)}>
				Fahrt hinzuf&uuml;gen
			</button>
			{error && <p className="error" role="alert">{error}</p>}
		</>
	)

	return (
		<>
			<button
				type="button"
				className="chip-button hub-add"
				aria-label="Fahrt hinzuf&uuml;gen"
				aria-haspopup="dialog"
				onClick={() => sheet.setView('add')}
			>
				<PlusIcon />
				Neu
			</button>

			<Sheet
				key={view === 'pick' ? pickKind : 'add'}
				open={view === 'add' || view === 'pick'}
				title={sheetTitle(view, pickKind)}
				onClose={close}
				footer={view === 'pick' && pickKind === 'journey' ? journeyFooter : undefined}
			>
				{sheetBody()}
			</Sheet>

			{dbImport && (
				<DbImportSheet
					open={view === 'db'}
					status={dbImport.status}
					existing={dbImport.existing}
					now={Date.now()}
					prepare={dbImport.prepare}
					onCommit={(prepared, selection) => {
						dbImport.onCommit(prepared, selection)
						close()
					}}
					onOpenProfile={() => {
						close()
						dbImport.onOpenProfile()
					}}
					onClose={close}
				/>
			)}
		</>
	)
}
