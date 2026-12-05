import { useRef, useState } from 'react'
import { addDays, todayInBerlin } from '../lib/calendar.js'
import type { DbApi } from '../lib/db-api.js'
import type { PreparedDbAccountJourneyImport } from '../lib/db-account-import.js'
import type { VendoApi } from '../lib/db-vendo.js'
import { parseFareDraft, type TrackJourneyDetails, type TrackedJourney } from '../lib/journeys.js'
import { longDate } from '../lib/labels.js'
import { noFilters, type CalendarCell, type Connection, type FareOptions, type Station } from '../lib/types.js'
import { parseShopLink } from '../lib/shop-link.js'
import { sharedJourneyId } from '../lib/share-import.js'
import { ConnectionPicker } from './ConnectionPicker.js'
import { DbImportSheet } from './DbAccountImport.js'
import { ExistingTicketConnectionPicker } from './ExistingTicketPicker.js'
import { PlusIcon } from './Icons.js'
import { Sheet } from './Sheet.js'
import { StationInput, type StationInputHandle } from './StationInput.js'
import type { DbImportStatus } from './SyncSettings.js'

const stubDay = (isoDay: string): CalendarCell => ({
	isoDay,
	past: false,
	fromCache: true,
})

/** What the F9 sheet needs from the app; absent off Android and iOS. */
export interface DbImportProps {
	status: DbImportStatus
	existing: TrackedJourney[]
	prepare: () => Promise<PreparedDbAccountJourneyImport>
	onCommit: (prepared: PreparedDbAccountJourneyImport, selection: string[]) => void
	onOpenProfile: () => void
}

type View = 'add' | 'pick' | 'db'
type PickKind = 'journey' | 'ticket'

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
	dbImport?: DbImportProps | undefined
	onTrack: (connection: Connection, details?: TrackJourneyDetails) => void
}) => {
	const [view, setView] = useState<View | null>(defaultOpen === true ? 'add' : null)
	const [pickKind, setPickKind] = useState<PickKind>('journey')
	const [origin, setOrigin] = useState<Station | null>(null)
	const [destination, setDestination] = useState<Station | null>(null)
	const [day, setDay] = useState(earliestDay)
	const [link, setLink] = useState('')
	const [linkError, setLinkError] = useState<string | null>(null)
	const [importing, setImporting] = useState(false)
	const [routeOpen, setRouteOpen] = useState(false)
	const [ticketOpen, setTicketOpen] = useState(false)
	const [ticketFare, setTicketFare] = useState('')
	const [ticketBoughtWithDb, setTicketBoughtWithDb] = useState(false)
	const [picked, setPicked] = useState<Connection | null>(null)
	const [error, setError] = useState<string | null>(null)

	const ceiling = latestDay ?? addDays(todayInBerlin(), 90)

	const close = (): void => {
		setView(null)
		setPicked(null)
		setError(null)
		setLinkError(null)
		setPickKind('journey')
	}

	// Typed but never picked still names a station: resolve it on submit, as the
	// search form does (report, 2026-09-21: no list, then "aus der Liste"). The
	// resolved pick lands in state before the picker renders from it.
	const ticketOriginField = useRef<StationInputHandle>(null)
	const ticketDestinationField = useRef<StationInputHandle>(null)
	const journeyOriginField = useRef<StationInputHandle>(null)
	const journeyDestinationField = useRef<StationInputHandle>(null)
	const resolving = useRef(false)
	const resolveRoute = async (
		originField: React.RefObject<StationInputHandle | null>,
		destinationField: React.RefObject<StationInputHandle | null>,
	): Promise<[Station | null, Station | null]> => Promise.all([
		origin ?? originField.current?.resolve() ?? null,
		destination ?? destinationField.current?.resolve() ?? null,
	])
	/** Both picked: continue in the same tick; otherwise resolve the typed text first. */
	const withRoute = (
		originField: React.RefObject<StationInputHandle | null>,
		destinationField: React.RefObject<StationInputHandle | null>,
		then: (problem: string | null) => void,
	): void => {
		if (origin && destination) {
			then(routeError(origin, destination))
			return
		}
		if ((!origin && !originField.current?.canResolve()) || (!destination && !destinationField.current?.canResolve())) {
			then(routeError(null, null))
			return
		}
		if (resolving.current) return
		resolving.current = true
		void resolveRoute(originField, destinationField)
			.then(([resolvedOrigin, resolvedDestination]) => then(routeError(resolvedOrigin, resolvedDestination)))
			.finally(() => { resolving.current = false })
	}

	const routeError = (origin: Station | null, destination: Station | null): string | null => {
		if (!origin || !destination) return 'Bitte Start- und Zielbahnhof aus der Liste ausw\u00e4hlen.'
		if (origin.id === destination.id) return 'Start und Ziel m\u00fcssen verschieden sein.'
		if (day < earliestDay || day > ceiling) return 'Bitte einen Reisetag innerhalb des angezeigten Zeitraums w\u00e4hlen.'
		return null
	}

	const applyLink = async (): Promise<void> => {
		if (sharedJourneyId(link)) {
			setImporting(true)
			setLinkError(null)
			try {
				const connection = await api.journeyFromShare(link, options)
				if (!connection) {
					setLinkError('Die geteilte Verbindung konnte nicht gefunden werden.')
					return
				}
				onTrack(connection)
				setLink('')
				close()
			} catch {
				setLinkError('Die Verbindung konnte nicht geladen werden. Pr\u00fcfe den Link und versuche es erneut.')
			} finally {
				setImporting(false)
			}
			return
		}
		const parsed = parseShopLink(link)
		if (!parsed) {
			setLinkError('Der Link enth\u00e4lt keine vollst\u00e4ndige bahn.de-Suche.')
			return
		}
		// A search link names the route and the day, not the train: fill the
		// form from it and go straight to the trains of that day.
		const parsedOrigin = { id: parsed.origin.id, extId: '', name: parsed.origin.name }
		const parsedDestination = { id: parsed.destination.id, extId: '', name: parsed.destination.name }
		const parsedDay = parsed.departure ? parsed.departure.slice(0, 10) : day
		setOrigin(parsedOrigin)
		setDestination(parsedDestination)
		setDay(parsedDay)
		setLinkError(null)
		setLink('')
		setPicked(null)
		setPickKind('journey')
		if (parsedOrigin.id !== parsedDestination.id && parsedDay >= earliestDay && parsedDay <= ceiling) {
			setError(null)
			setView('pick')
		} else {
			setRouteOpen(true)
			setError(parsedDay < earliestDay || parsedDay > ceiling
				? 'Bitte einen Reisetag innerhalb des angezeigten Zeitraums w\u00e4hlen.'
				: 'Start und Ziel m\u00fcssen verschieden sein.')
		}
	}

	const load = (event: React.FormEvent): void => {
		event.preventDefault()
		withRoute(journeyOriginField, journeyDestinationField, problem => {
			if (problem) {
				setError(problem)
				return
			}
			setError(null)
			setPicked(null)
			setPickKind('journey')
			setView('pick')
		})
	}

	const loadTicket = (event: React.FormEvent): void => {
		event.preventDefault()
		withRoute(ticketOriginField, ticketDestinationField, problem => {
			if (problem) {
				setError(problem)
				return
			}
			pickTicketTrain()
		})
	}

	const pickTicketTrain = (): void => {
		const fare = parseFareDraft(ticketFare)
		if (fare === null || !Number.isFinite(fare) || fare <= 0) {
			setError('Gib den gezahlten Fahrpreis gr\u00f6\u00dfer als 0 Euro ein.')
			return
		}
		setError(null)
		setPicked(null)
		setPickKind('ticket')
		setView('pick')
	}

	const confirm = (): void => {
		if (!picked) {
			setError('Bitte eine Verbindung w\u00e4hlen.')
			return
		}
		onTrack(picked)
		close()
	}

	return (
		<>
			<button
				type="button"
				className="chip-button hub-add"
				aria-label="Fahrt hinzuf&uuml;gen"
				aria-haspopup="dialog"
				onClick={() => setView('add')}
			>
				<PlusIcon />
				Neu
			</button>

			<Sheet
				key={view === 'pick' ? pickKind : 'add'}
				open={view === 'add' || view === 'pick'}
				title={view === 'pick'
					? pickKind === 'ticket' ? 'Zug f\u00fcr dein Flex-Ticket' : 'Verbindung ausw\u00e4hlen'
					: 'Fahrt hinzuf\u00fcgen'}
				onClose={close}
				footer={view === 'pick' && pickKind === 'journey'
					? (
						<>
							<button type="button" className="is-primary" disabled={picked === null} onClick={confirm}>
								Fahrt hinzuf&uuml;gen
							</button>
							{error && <p className="error" role="alert">{error}</p>}
						</>
					)
					: undefined}
			>
				{view === 'pick' && origin && destination
					? (
						pickKind === 'ticket'
							? (
								<ExistingTicketConnectionPicker
									api={api}
									origin={origin}
									destination={destination}
									day={day}
									options={options}
									ticket={{
										kind: 'flex',
										source: 'manual',
										validity: 'self-confirmed',
										boughtWithDb: ticketBoughtWithDb,
									}}
									submitLabel="Ticket zur Fahrt hinzuf&uuml;gen"
									onEdit={() => { setView('add'); setTicketOpen(true) }}
									onConfirm={connection => {
										const fare = parseFareDraft(ticketFare)
										if (fare === null || !Number.isFinite(fare) || fare <= 0) return
										onTrack(connection, {
											farePaidEur: fare,
											existingTicket: {
												kind: 'flex', source: 'manual', validity: 'self-confirmed',
												boughtWithDb: ticketBoughtWithDb,
											},
										})
										close()
									}}
								/>
							)
							: (
						<div className="add-pick">
							<div className="add-route-summary">
								<div>
									<strong>{origin.name} {'\u2192'} {destination.name}</strong>
									<span>{longDate(day)}</span>
								</div>
								<button type="button" onClick={() => { setView('add'); setRouteOpen(true); setPicked(null) }}>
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
								onSelect={setPicked}
								onSelectTrip={() => {}}
								onWatchDay={() => {}}
							/>
						</div>
							)
					)
					: (
						<>
							<div className="add-link">
								<label className="add-field">
									Buchungs-Link einf&uuml;gen
									<input
										type="text"
										value={link}
										placeholder="bahn.de- oder DB-Navigator-Link"
										onChange={event => { setLink(event.target.value); setLinkError(null) }}
									/>
								</label>
								<p className="caption">
									&Uuml;bernimmt Zeiten, Z&uuml;ge und Gleise. Im DB Navigator &bdquo;Reise teilen&ldquo; w&auml;hlen.
								</p>
								{linkError && <p className="error" role="alert">{linkError}</p>}
								<button
									type="button"
									className="book"
									disabled={!link.trim() || importing}
									onClick={() => void applyLink()}
								>
									{importing ? 'Lade \u2026' : '\u00dcbernehmen'}
								</button>
							</div>

							<p className="add-or caption" aria-hidden="true"><span>oder</span></p>

							{dbImport
								? (
									<div className="add-link">
										<button type="button" className="book is-quiet" onClick={() => setView('db')}>
											Aus DB-Konto importieren
										</button>
										<p className="caption">Aktuelle und vergangene Buchungen.</p>
									</div>
								)
								: (
									<p className="caption">
										DB-Konto-Import: nur auf Android und iOS.
									</p>
								)}

							<details
								className="disclosure add-route-disclosure"
								open={ticketOpen}
								onToggle={event => {
									const open = event.currentTarget.open
									setTicketOpen(open)
									if (open) { setRouteOpen(false); setError(null) }
								}}
							>
								<summary>
									<strong>Vorhandenes Ticket</strong>
									<span className="caption">Flex-Ticket selbst eintragen</span>
								</summary>
								{ticketOpen && (
									<form className="add-form" onSubmit={loadTicket}>
										<p className="caption">
											<strong>Flex-Ticket:</strong> G&uuml;ltigkeit f&uuml;r den gew&auml;hlten Zug selbst pr&uuml;fen.
										</p>
										<div className="add-route">
											<StationInput
												api={api} vendoApi={vendoApi}
												label="Startbahnhof" placeholder="Von"
												value={origin}
												onChange={station => { setOrigin(station); setPicked(null) }}
												ref={ticketOriginField}
											/>
											<StationInput
												api={api} vendoApi={vendoApi}
												label="Zielbahnhof" placeholder="Nach"
												value={destination}
												onChange={station => { setDestination(station); setPicked(null) }}
												ref={ticketDestinationField}
											/>
										</div>
										<label className="add-field">
											Reisetag f&uuml;r vorhandenes Ticket
											<input
												type="date"
												value={day}
												min={earliestDay}
												max={ceiling}
												onChange={event => { setDay(event.target.value); setPicked(null) }}
											/>
										</label>
										<label className="add-field">
											Gezahlter Fahrpreis
											<span className="claim-money">
												<input
													type="text"
													inputMode="decimal"
													aria-label="Gezahlter Fahrpreis"
													value={ticketFare}
													placeholder="z. B. 89,90"
													onChange={event => { setTicketFare(event.target.value); setError(null) }}
												/>
												<span className="claim-currency" aria-hidden="true">&euro;</span>
											</span>
										</label>
										<label className="existing-ticket-db-purchase">
											<input
												type="checkbox"
												checked={ticketBoughtWithDb}
												onChange={event => setTicketBoughtWithDb(event.target.checked)}
											/>
											<span>Bei DB gekauft</span>
										</label>
										<p className="caption">BahnBonus-Punkte werden nie als Geldwert verrechnet.</p>
										{error && <p className="error" role="alert">{error}</p>}
										<button type="submit" className="book is-quiet">
											Verbindungen f&uuml;r Ticket anzeigen
										</button>
									</form>
								)}
							</details>

							{/* The route form stays for a trip without any link. */}
							<details
								className="disclosure add-route-disclosure"
								open={routeOpen}
								onToggle={event => {
									const open = event.currentTarget.open
									setRouteOpen(open)
									if (open) { setTicketOpen(false); setError(null) }
								}}
							>
								<summary>
									<strong>Ohne Link</strong>
									<span className="caption">Strecke und Reisetag eingeben</span>
								</summary>
								{routeOpen && <form className="add-form" onSubmit={load}>
									<div className="add-route">
										<StationInput
											api={api} vendoApi={vendoApi}
											label="Startbahnhof" placeholder="Von"
											value={origin}
											onChange={station => { setOrigin(station); setPicked(null) }}
											ref={journeyOriginField}
										/>
										<StationInput
											api={api} vendoApi={vendoApi}
											label="Zielbahnhof" placeholder="Nach"
											value={destination}
											onChange={station => { setDestination(station); setPicked(null) }}
											ref={journeyDestinationField}
										/>
									</div>
									<label className="add-field">
										Reisetag
										<input
											type="date"
											value={day}
											min={earliestDay}
											max={ceiling}
											onChange={event => { setDay(event.target.value); setPicked(null) }}
										/>
									</label>
									{error && <p className="error" role="alert">{error}</p>}
									<button type="submit" className="book is-quiet">Verbindungen anzeigen</button>
								</form>}
							</details>
						</>
					)}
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
