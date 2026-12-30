import { AddJourneyForm } from './components/AddJourneyForm.js'
import { ExistingTicketPicker } from './components/ExistingTicketPicker.js'
import { JourneyCompanionView } from './components/JourneyCompanionView.js'
import { JourneyList } from './components/JourneyList.js'
import { JourneyOverview } from './components/ProductOverview.js'
import type { DbApi } from './lib/db-api.js'
import type { VendoApi } from './lib/db-vendo.js'
import type { TrackedJourney } from './lib/journeys.js'
import { allTravellersHaveDeutschlandTicket, type FareOptions, type Watch } from './lib/types.js'
import type { createWagenreihungApi } from './lib/wagenreihung.js'
import type { DbAccountImport } from './App-db-account.js'
import type { JourneyActions } from './App-journeys.js'
import type { JourneyView } from './App-journey-view.js'
import { JourneyWatchProvider, type JourneyWatchSource } from './App-journey-watch.js'
import { StatusLines } from './App-notices.js'
import { native } from './App-platform.js'
import type { AppUi } from './App-ui.js'

export interface JourneysTabProps {
	ui: AppUi
	view: JourneyView
	actions: JourneyActions
	db: DbAccountImport
	journeys: TrackedJourney[]
	watches: Watch[]
	options: FareOptions
	earliestDay: string
	horizon: string | null
	lookupApi: DbApi
	vendoApi: VendoApi
	wagenreihungApi: ReturnType<typeof createWagenreihungApi>
	/** What the cards need to turn a travelled journey into a weekly price alert. */
	journeyWatch?: JourneyWatchSource
	/** "Alternative pruefen": the connection list for a journey's route and day. */
	onCheckAlternative?: (journey: TrackedJourney) => void
}

/** Fahrten: the tracked journeys, the ways to add one and the open journey's companion. */
export const JourneysTab = (props: JourneysTabProps) => {
	const { ui, view, actions, db, journeys, watches, options, lookupApi, vendoApi, wagenreihungApi } = props
	const { activeJourney, ticketJourney } = view
	return (
		<JourneyWatchProvider source={props.journeyWatch}>
		<section className="hub" aria-labelledby="journeys-title">
			<div className="hub-heading">
				<h2 id="journeys-title">Fahrten</h2>
				<AddJourneyForm
					api={lookupApi}
					vendoApi={vendoApi}
					options={options}
					earliestDay={props.earliestDay}
					latestDay={props.horizon}
					dbImport={db.dbAccount
						? {
							status: db.dbStatus,
							existing: journeys,
							prepare: db.prepareDbImport,
							onCommit: db.commitDbImport,
							onOpenProfile: () => ui.leaveTo('profil'),
						}
						: undefined}
					onTrack={actions.startTracking}
				/>
			</div>
			<StatusLines status={ui.journeyImportStatus} error={ui.journeyImportError} />
			<JourneyList
				journeys={view.visibleJourneys}
				watches={watches}
				now={Date.now()}
				overview={<JourneyOverview journeys={view.visibleJourneys} now={Date.now()} watches={watches} />}
				liveJourneyId={activeJourney?.id ?? null}
				focusJourneyId={view.journeyFocusId}
				native={native}
				notificationsBlocked={native && ui.permission !== 'granted'}
				liveArrivals={view.liveArrivals}
				onEnableNotifications={ui.enableNotifications}
				liveView={activeJourney
					? (
						<JourneyCompanionView
							key={activeJourney.id}
							journeyId={activeJourney.id}
							legs={view.activeJourneyLegs}
							bookedLegs={view.activeJourneyBookedLegs}
							vendoApi={vendoApi}
							wagenreihungApi={wagenreihungApi}
							api={lookupApi}
							options={activeJourney.options ?? options}
							deutschlandTicketForAll={allTravellersHaveDeutschlandTicket(activeJourney.options?.travellers ?? [])}
							title="Live-Begleitung"
							native={native}
							notificationsBlocked={native && ui.permission !== 'granted'}
							inline
							reservations={activeJourney.legs.map(one => one.reservation ?? null)}
							onClose={view.closeCompanion}
							onRegisterBack={view.registerCompanionBack}
							onLiveArrival={(arrival, delayMin) => view.recordLiveArrival(activeJourney.id, arrival, delayMin)}
							onTakeAlternative={(transferIndex, connection) =>
								actions.takeAlternative(activeJourney.id, transferIndex, connection)}
						/>
					)
					: null}
				onOpenLive={journey => view.setActiveJourneyId(journey.id)}
				onRefresh={actions.refreshJourney}
				onFare={actions.setFare}
				onCompensation={actions.setCompensation}
				onChooseTicketConnection={journey => view.setTicketJourneyId(journey.id)}
				onCheckAlternative={props.onCheckAlternative}
				onRemove={id => {
					if (view.ticketJourneyId === id) {
						view.setTicketJourneyId(null)
					}
					actions.removeJourney(id)
				}}
				onSearch={() => ui.leaveTo('search')}
			/>
			<ExistingTicketPicker
				api={lookupApi}
				journey={ticketJourney}
				options={ticketJourney?.options ?? options}
				onClose={() => view.setTicketJourneyId(null)}
				onConfirm={connection => {
					if (ticketJourney && actions.confirmTicketConnection(ticketJourney, connection)) {
						view.setTicketJourneyId(null)
					}
				}}
			/>
		</section>
		</JourneyWatchProvider>
	)
}
