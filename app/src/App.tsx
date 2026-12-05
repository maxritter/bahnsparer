import { clearJourneyRunReferences } from './lib/journey-run-reference.js'
import { clearArrivalReminderPreferences } from './lib/arrival-reminder.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import markLight from './assets/mark.png'
import markDark from './assets/mark-dark.png'
import { SeasonalMasthead } from './components/SeasonalMasthead.js'
import { ChristmasCampaign } from './components/ChristmasCampaign.js'
import { ConfirmationDialog } from './components/ConfirmationDialog.js'
import {
	christmasCampaignPhase, clearChristmasCampaignHidden, hideChristmasCampaign, isChristmasCampaignHidden,
} from './lib/christmas-campaign.js'
import { AppLanguageProvider } from './lib/i18n.js'
import { App as CapacitorApp } from '@capacitor/app'
import { ScanProgress, SearchForm, cheapestOf, type SearchProgress } from './components/SearchForm.js'
import { FareGrid } from './components/FareGrid.js'
import { DayHead, TripFlow, flowStepsOf, stageOfStep, type FlowLeg } from './components/TripFlow.js'
import { FareDayList } from './components/FareDayList.js'
import { useDayComparison } from './components/useDayComparison.js'
import { completeComparisonCells, maskComparisonCells } from './lib/day-view.js'
import { windowLabel } from './components/SearchWhen.js'
import type { PickerSort } from './components/ConnectionPicker.js'
import { TripSteps, type TripStage } from './components/TripSteps.js'
import { NamedDayWatch, ThresholdWatch, type WatchDay } from './components/WatchCta.js'
import { VouchersContext } from './components/VoucherContext.js'
import { AddWatchForm } from './components/AddWatchForm.js'
import { AddJourneyForm } from './components/AddJourneyForm.js'
import { ExistingTicketPicker } from './components/ExistingTicketPicker.js'
import { WatchList, type RunReport, type WatchFocus } from './components/WatchList.js'
import { JourneyList } from './components/JourneyList.js'
import { JourneyCompanionView } from './components/JourneyCompanionView.js'
import { JourneyOverview } from './components/ProductOverview.js'
import {
	arrivalDelayMinutes, claimNotificationFor, dueForCapture, mergeJourneyObservations,
	journeyStatus, replaceExistingTicketConnection, takeRescueConnection, trackJourney, trackedJourneyLegs, trackingKey,
	travelDayCompanionJourney,
	isCancelledDbBooking,
	type ClaimNotification, type TrackJourneyDetails, type TrackedJourney,
} from './lib/journeys.js'
import { captureJourney } from './lib/journey-capture.js'
import { refreshTrackedJourney } from './lib/journey-refresh.js'
import { SettingsView } from './components/SettingsView.js'
import { clearReviewState, registerCompletedReviewFlow, requestReviewAfterPause } from './lib/app-review.js'
import type {
	DbImportStatus, ICloudSyncStatus, SyncPlatform,
} from './components/SyncSettings.js'
import { NavBar, type Tab } from './components/NavBar.js'
import { Onboarding } from './components/Onboarding.js'
import { GuideSheet } from './components/GuideSheet.js'
import { AlertIcon, InfoIcon } from './components/Icons.js'
import { createDbApi } from './lib/db-api.js'
import { foregroundPool } from './lib/throttle.js'
import { createVendoApi } from './lib/db-vendo.js'
import { createWagenreihungApi } from './lib/wagenreihung.js'
import {
	activeOperators, createOperators, filterHiddenOperatorIntervals,
	OPERATOR_SETTINGS_CATALOG, scanOperatorDays,
} from './lib/operator-registry.js'
import { operatorTripEndpointMatch, type OperatorTrip } from './lib/operators.js'
import { desktopTransport } from './lib/desktop.js'
import { createBlockRecovery } from './lib/db-cookies.js'
import { directTransport, devRelayTransport } from './lib/transport.js'
import { FOREGROUND_REQUEST_POLICY, withRequestPolicy } from './lib/request-policy.js'
import {
	AUTOMATIC_RESERVATION_PROVIDERS, createReservationProviderRegistry,
} from './lib/reservation-provider-registry.js'
import { AUTOMATIC_TICKET_SELLERS, createSellerQuoteRegistry } from './lib/seller-registry.js'
import { capgoSellerCheckoutBrowserClient } from './lib/seller-checkout-capgo.js'
import { desktopSellerCheckoutBrowserClient } from './lib/seller-checkout-desktop.js'
import { createProviderCheckoutInfrastructure } from './lib/provider-checkout.js'
import {
	addDays, buildGrid, clampReturnWindow, clampWindow, daysInRange,
	DEFAULT_WEEKS, defaultRange, defaultReturnWindow, gridSpan, markCheapest, priceStats, scanCalendar, spanDays, windowFloor,
	switchWindowKind, todayInBerlin, weekdayIndex,
	type GridSpan, type SearchWindow,
} from './lib/calendar.js'
import { cheapestUnderFilters, formatEuro } from './lib/filters.js'
import { shortDate } from './lib/labels.js'
import { checkWatches, watchableFilters, watchedDays } from './lib/watch-check.js'
import { parseShopLink } from './lib/shop-link.js'
import { importUrlLink, sharedJourneyId } from './lib/share-import.js'
import { sharedSearchFromUrl } from './lib/share-link.js'
import {
	CACHE_MINUTES, cacheKey, pruneCache, readCache, rememberRoute, removeRecentRoutes, restoreRecentRoutes, toCachedDay, togglePinned, writeCache,
	type CachedDay, type RouteEntry,
} from './lib/history.js'
import { optionsFromSettings, type DayViewPreference, type Settings } from './lib/settings.js'
import {
	emptyAppState, loadAppState, loadJourneyState, loadJourneysFromRunner, loadWatchConfigState,
	loadWatchesFromRunner, resyncJourneys, resyncWatchConfigs, saveAppState, saveJourneys,
	saveWatchConfigs, syncRunnerLocale, triggerBackgroundCheck,
	type AppState,
} from './lib/storage.js'
import {
	cancelJourneyArrivalAlarm, notificationPermission, onNotificationTapped, requestNotificationPermission,
	resolveNotificationDestination,
	showAlerts, showClaimNotifications, type PermissionState,
} from './lib/notifications.js'
import {
	emptyBackgroundStatus, getBackgroundStatus, openBackgroundSettings, type BackgroundStatus,
} from './lib/background-settings.js'
import { userErrorMessage } from './lib/user-error.js'
import { preserveLocalRouteCache, type SyncSnapshot } from './lib/cloud-sync.js'
import {
	getICloudStatus, pullICloudRecords, pushICloudRecords,
} from './lib/icloud-native.js'
import {
	deleteICloudData, emptyICloudSyncState, loadICloudSyncState, saveICloudSyncState,
	setICloudSyncEnabled, syncICloudSnapshot,
	type ICloudBridge, type ICloudSyncResult, type ICloudSyncState,
} from './lib/icloud-sync-service.js'
import { createDbAccountClient, DbAccountError, type DbAccountClient } from './lib/db-account.js'
import { dbAccountNativeAuthBridge, dbLoginFailureMessage } from './lib/db-account-native.js'
import { androidDbTransport } from './lib/android-db-transport.js'
import {
	commitDbAccountJourneyImport, prepareDbAccountJourneyImport,
	type DbAccountImportResult, type PreparedDbAccountJourneyImport,
} from './lib/db-account-import.js'
import {
	emptyWatchState, hasActiveFilters, hasDeutschlandTicket, noFilters, toWatchConfig,
	type CalendarCell, type Connection, type FareFilters, type FareOptions, type Station,
	type Watch, type WatchConfig,
} from './lib/types.js'

// Electron crosses into Chromium's native network stack through its narrow
// preload bridge. Browser development alone uses Vite's curl relay; production
// bundles strip that endpoint and use the platform's direct fetch otherwise.
// Whichever it is, every attempt gets a deadline and transient failures a
// paced retry (request-policy.ts), so no check can wait forever on one request.
const transport = withRequestPolicy(
	desktopTransport() ??
		(Capacitor.getPlatform() === 'android'
			? androidDbTransport(directTransport)
			: Capacitor.isNativePlatform() || !import.meta.env.DEV ? directTransport : devRelayTransport),
	FOREGROUND_REQUEST_POLICY,
)
const native = Capacitor.isNativePlatform()
const PRICE_CHECK_FAILED = 'Die Preispr\u00fcfung ist fehlgeschlagen. Die Bahn ist m\u00f6glicherweise gerade nicht erreichbar.'

/** The status facts one account import leaves behind, shared by both import paths. */
const dbImportOutcome = (result: DbAccountImportResult): Pick<DbImportStatus, 'summary' | 'message'> => {
	const total = result.summary.orders + result.summary.saved
	const failed = result.summary.failed + result.summary.skipped
	return {
		summary: { imported: Math.max(0, total - failed), total, failed, completedAt: Date.now() },
		message: result.summary.added > 0
			? `${result.summary.added} ${result.summary.added === 1 ? 'neue Reise' : 'neue Reisen'} \u00fcbernommen.`
			: total > 0 && failed === 0 ? 'Reisen sind aktuell.' : null,
	}
}

const dbImportFailure = (current: DbImportStatus, error: unknown): DbImportStatus => {
	const expired = error instanceof DbAccountError && error.status === 401
	return {
		...current,
		phase: 'error',
		identity: expired ? null : current.identity,
		message: expired
			? 'Die Anmeldung ist abgelaufen. Melde dich erneut an, um neue Reisen zu \u00fcbernehmen.'
			: 'Reisen konnten nicht aktualisiert werden. Bereits \u00fcbernommene Fahrten bleiben verf\u00fcgbar.',
	}
}

/** Let React and the native WebView draw search feedback before network work starts. */
const waitForSearchFeedbackPaint = (): Promise<void> => new Promise(resolve => {
	if (typeof requestAnimationFrame !== 'function') {
		setTimeout(resolve, 0)
		return
	}
	let finished = false
	const finish = (): void => {
		if (finished) return
		finished = true
		clearTimeout(fallback)
		resolve()
	}
	const fallback = setTimeout(finish, 100)
	requestAnimationFrame(() => requestAnimationFrame(finish))
})

const checkoutBrowserClient = native
	? capgoSellerCheckoutBrowserClient : desktopSellerCheckoutBrowserClient()
const checkoutInfrastructure = createProviderCheckoutInfrastructure(checkoutBrowserClient)
const reservationRegistry = createReservationProviderRegistry(transport, {
	cdBooking: checkoutInfrastructure.cdReservationBooking,
	oebbReservationBooking: checkoutInfrastructure.oebbReservationBooking,
	mavReservationBooking: checkoutInfrastructure.mavReservationBooking,
	oebbFallbackFares: checkoutInfrastructure.oebbFallbackFares,
	checkout: checkoutInfrastructure.runtime,
})
const sellerRegistry = createSellerQuoteRegistry(transport, {
	checkout: checkoutInfrastructure.runtime,
	mavBooking: checkoutInfrastructure.mavBooking,
	cdFareEvidence: checkoutInfrastructure.cdFareEvidence,
	cdBooking: checkoutInfrastructure.cdBooking,
	europeanSleeperBooking: checkoutInfrastructure.europeanSleeperBooking,
	snalltagetBooking: checkoutInfrastructure.snalltagetBooking,
	pkpBooking: checkoutInfrastructure.pkpBooking,
})
// DB's bot manager stores a block in a cookie this device keeps for up to a
// year, so a blocked app stayed blocked through every relaunch. ONE recovery
// for the whole session, shared by every client, exactly like the request
// budget above it - see db-cookies.ts.
const onBlocked = createBlockRecovery()
const platform: SyncPlatform = !native
	? 'web'
	: Capacitor.getPlatform() === 'ios' ? 'ios' : 'android'

const iCloudBridge: ICloudBridge = {
	status: getICloudStatus,
	pull: pullICloudRecords,
	push: pushICloudRecords,
}

let fallbackIdCounter = 0
const newId = (): string => {
	if (typeof globalThis.crypto?.randomUUID === 'function') {
		return globalThis.crypto.randomUUID()
	}
	if (typeof globalThis.crypto?.getRandomValues === 'function') {
		const bytes = new Uint8Array(12)
		globalThis.crypto.getRandomValues(bytes)
		return `w${Date.now()}${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`
	}
	fallbackIdCounter += 1
	return `w${Date.now()}-${fallbackIdCounter}`
}

/** Every field of `FareOptions` changes what DB answers, so any change is stale. */
const sameOptions = (a: FareOptions, b: FareOptions): boolean => JSON.stringify(a) === JSON.stringify(b)

interface Direction {
	cells: CalendarCell[]
	messages: string[]
}

const cellsWithOperatorFares = (
	cells: CalendarCell[],
	fares: Record<string, OperatorTrip>,
): CalendarCell[] => cells.map(cell => {
	const provider = fares[cell.isoDay]
	return provider && !cell.past && !cell.skipped &&
		(cell.partial || typeof cell.price !== 'number' || provider.price < cell.price) ? {
		...cell,
		price: provider.price,
		partial: false,
		durationMs: provider.durationMs,
		changes: provider.changes,
	} : cell
})

type Leg = 'outbound' | 'inbound'

/** What one direction of a completed search covered. */
interface SearchedLeg {
	span: GridSpan
	/** The exact date question this completed scan answered. */
	window: SearchWindow
	/** The travel day this leg was about, for a "Fester Termin" search. */
	day?: string
}

/** Optional overrides for a search started from an existing result. */
interface SearchRun {
	options?: FareOptions
	/**
	 * Stations the form resolved in the same tap that submitted it: their
	 * state update has not rendered yet, so this closure would still read null.
	 */
	origin?: Station
	destination?: Station
}

export const App = () => {
	// Search is the landing view: a first-time user has no watches, and the fare
	// grid is the thing worth showing immediately.
	const [tab, setTab] = useState<Tab>('search')

	const [state, setState] = useState<AppState>(emptyAppState)
	const [ready, setReady] = useState(false)
	const enabledReservationRegistry = useMemo(() => ({
		...reservationRegistry,
		providers: reservationRegistry.providers.filter(provider =>
			!state.settings.hiddenReservationProviders.includes(provider.id)),
	}), [state.settings.hiddenReservationProviders])
	const enabledSellerRegistry = useMemo(() => ({
		...sellerRegistry,
		providers: sellerRegistry.providers.filter(provider =>
			!state.settings.hiddenTicketSellers.includes(provider.id)),
	}), [state.settings.hiddenTicketSellers])

	const [origin, setOrigin] = useState<Station | null>(null)
	const [destination, setDestination] = useState<Station | null>(null)
	/**
	 * A second station the traveller would equally accept.
	 *
	 * Never scanned as its own calendar: the day's list prices it when a day is
	 * opened, one request at a time. Scanning it would double the leg count, and
	 * a 14-day round trip then lands on the measured 429 wall
	 * (bahnsparer-db-api.md).
	 */
	const [altDestination, setAltDestination] = useState<Station | null>(null)
	const [options, setOptions] = useState<FareOptions>(() => optionsFromSettings(emptyAppState().settings))
	/*
	 * The first-class comparison follows the ONE setting in Profil (2026-08
	 * redesign). It used to be session state with switches in the search options
	 * and on the Zug step; three controls bound to one answer meant the search
	 * argued with the profile, and the traveller had already decided there.
	 */
	const compareFirstClass = state.settings.defaults.compareFirstClass
	const [filters, setFilters] = useState<FareFilters>(() => emptyAppState().settings.defaults.filters)
	/*
	 * The order the Zug list opens in, held here for the same reason the filters
	 * are: the picker is remounted for every day, so an order kept inside it was
	 * lost on the way to the next day and to the next search.
	 */
	const [sort, setSort] = useState<PickerSort>(() => emptyAppState().settings.defaults.sort)
	// Not named `window`: shadowing the global inside this component is a trap
	// waiting for the first line that reaches for a browser API.
	//
	// One window per direction, because a round trip is two questions. Sharing
	// one was the bug: naming a Reisetag priced the SAME seven days in both
	// directions, so "Hinfahrt am 20., zurueck am 27." could not be asked at all.
	const [outboundWindow, setOutboundWindow] = useState<SearchWindow>(() => defaultRange(DEFAULT_WEEKS))
	const [inboundWindow, setInboundWindow] = useState<SearchWindow>(
		() => defaultReturnWindow(defaultRange(DEFAULT_WEEKS), null),
	)
	const [returnTrip, setReturnTrip] = useState(false)
	/*
	 * Whether a NAMED travel day also prices the days around it.
	 */
	const [outbound, setOutbound] = useState<Direction>({ cells: buildGrid(DEFAULT_WEEKS), messages: [] })
	const [inbound, setInbound] = useState<Direction>({ cells: buildGrid(DEFAULT_WEEKS), messages: [] })
	const [searched, setSearched] = useState<
		{
			/**
			 * Counts up once per completed search, and is what remounts the flow.
			 *
			 * Route plus first grid day is NOT enough: searching Koeln -> Hamburg
			 * twice over the same dates, with a BahnCard added in between, would
			 * keep the step, the chosen days and the chosen trains from the first
			 * answer and show them under the second one's prices.
			 */
			id: number
			origin: Station
			destination: Station
			altDestination: Station | null
			options: FareOptions
			compareFirstClass: boolean
			returnTrip: boolean
			dayView: DayViewPreference
			outbound: SearchedLeg
			inbound: SearchedLeg | null
		} | null
	>(null)
	const searchCount = useRef(0)
	const countedReviewSearches = useRef<Set<number>>(new Set())
	/**
	 * Which step of the booking flow is on screen.
	 *
	 * Owned here rather than inside TripFlow so Android's hardware Back can
	 * unwind the wizard before it leaves the app - otherwise Back on the summary
	 * closes the app from what looks like the middle of a booking.
	 */
	const [flowStep, setFlowStep] = useState(0)
	const previousFlowStepRef = useRef(flowStep)
	const flowSectionRef = useRef<HTMLElement>(null)
	// A completed scan collapses to its query summary. The full editor stays on
	// screen while it is being changed or while a scan is still resolving.
	const [editingSearch, setEditingSearch] = useState(true)
	const [status, setStatus] = useState('')
	const [error, setError] = useState<string | null>(null)
	const [journeyImportStatus, setJourneyImportStatus] = useState('')
	const [journeyImportError, setJourneyImportError] = useState<string | null>(null)
	const [scanning, setScanning] = useState(false)
	const [progress, setProgress] = useState<SearchProgress | null>(null)
	const [horizon, setHorizon] = useState<string | null>(null)
	/**
	 * Per leg, per ISO day: the complete provider fare that currently wins.
	 *
	 * Filled after the DB scan rather than during it, so the two never contend
	 * for attention or interleave their progress - and so a provider failure can
	 * never take the fare calendar down with it.
	 */
	const [operatorFares, setOperatorFares] = useState<Record<Leg, Record<string, OperatorTrip>>>(
		{ outbound: {}, inbound: {} },
	)
	const shownOperatorFares = useMemo((): Record<Leg, Record<string, OperatorTrip>> => {
		const visible = (which: Leg): Record<string, OperatorTrip> => Object.fromEntries(
			Object.entries(operatorFares[which]).filter(([, trip]) =>
				!filters.hiddenOperators.includes(trip.providerId)),
		)
		return { outbound: visible('outbound'), inbound: visible('inbound') }
	}, [operatorFares, filters.hiddenOperators])

	const [watches, setWatches] = useState<Watch[]>([])
	/**
	 * Journeys being recorded, separate from the watches on purpose.
	 *
	 * A watch is a question about a price on a day nobody has committed to; a
	 * tracked journey is a trip that was booked and the question about it is what
	 * actually happened. Sharing one list would put a travelled journey into the
	 * runner's price-scan budget.
	 */
	const [journeys, setJourneys] = useState<TrackedJourney[]>([])
	const visibleJourneys = useMemo(() => journeys.filter(journey => !isCancelledDbBooking(journey)), [journeys])
	const journeysRef = useRef(journeys)
	// What the booking summary's switches created in THIS session, and may take
	// back with the same switch (Entwurf E2, 2026-09-07). Records and alarms
	// from before the summary opened keep their own removal under Fahrten and
	// Preise, where their collected data is visible.
	const sessionJourneyIds = useRef<Set<string>>(new Set())
	const sessionWatchIds = useRef<Set<string>>(new Set())
	journeysRef.current = journeys
	const stateRef = useRef(state)

	stateRef.current = state
	const recordReviewMilestone = useCallback((id: number): void => {
		if (countedReviewSearches.current.has(id)) return
		countedReviewSearches.current.add(id)
		// Counts only: the summary is the busiest moment of the app, so the ask
		// waits for a good one (11a, 2026-09-18; `requestReviewAtPeak`).
		void registerCompletedReviewFlow()
	}, [])
	const watchesRef = useRef(watches)
	watchesRef.current = watches
	const [iCloudState, setICloudState] = useState<ICloudSyncState | null>(null)
	const iCloudStateRef = useRef<ICloudSyncState | null>(null)
	const [iCloudStatus, setICloudStatus] = useState<ICloudSyncStatus>({
		enabled: false,
		phase: 'idle',
		lastSyncedAt: null,
		message: null,
	})
	const [dbStatus, setDbStatus] = useState<DbImportStatus>({
		phase: 'signedOut',
		identity: null,
		summary: null,
		message: null,
	})
	const [activeJourneyId, setActiveJourneyId] = useState<string | null>(null)
	const [ticketJourneyId, setTicketJourneyId] = useState<string | null>(null)
	const activeJourney = useMemo(
		() => journeys.find(journey => journey.id === activeJourneyId) ?? null,
		[journeys, activeJourneyId],
	)
	const ticketJourney = useMemo(
		() => journeys.find(journey => journey.id === ticketJourneyId) ?? null,
		[journeys, ticketJourneyId],
	)
	/*
	 * An explicit Einklappen/X must win over the travel-day auto-open below, or
	 * closing the companion would reopen it on the next render. The dismissal is
	 * forgotten when the traveller leaves Fahrten, so the rule stays one
	 * sentence: on the travel day, opening Fahrten opens the journey.
	 */
	const [journeyFocusId, setJourneyFocusId] = useState<string | null>(null)
	const [companionDismissedId, setCompanionDismissedId] = useState<string | null>(null)
	const companionBackRef = useRef<(() => boolean) | null>(null)
	const registerCompanionBack = useCallback((handler: (() => boolean) | null) => { companionBackRef.current = handler }, [])
	const closeCompanion = useCallback(() => {
		setCompanionDismissedId(activeJourneyId)
		setActiveJourneyId(null)
	}, [activeJourneyId])
	/** Per journey, the companion's last loaded live arrival for the collapsed card (3a). */
	const [liveArrivals, setLiveArrivals] = useState<Record<string, { arrival: string, delayMin: number | null }>>({})
	/*
	 * 2a (2026-09 design): on the travel day, opening Fahrten opens the live
	 * companion of the day's journey by itself. The card's promise line replaces
	 * the old "Begleiten" button, so no tap may be required here.
	 */
	useEffect(() => {
		if (tab !== 'journeys') {
			setCompanionDismissedId(null)
			return
		}
		if (activeJourneyId !== null) return
		// A tapped claim notification owns the tab until the traveller moves on.
		if (journeyFocusId !== null) return
		// Closing a notification's journey must not open another ride underneath.
		if (companionDismissedId !== null) return
		const candidate = travelDayCompanionJourney(journeys, Date.now())
		if (candidate) setActiveJourneyId(candidate.id)
	}, [tab, journeys, activeJourneyId, companionDismissedId, journeyFocusId])
	/*
	 * \u26d4 Memoised, and it is not a micro-optimisation. `trackedJourneyLegs` maps
	 * the stored legs into fresh objects, so calling it inline in the JSX handed
	 * the companion a NEW array on every App render - which changed its `refresh`
	 * callback identity, tore down and restarted the 30 s poll, and fired another
	 * `resolveJourneyLive` (one Vendo request per leg) each time. It also defeated
	 * the transfer-probability memo that exists precisely so the live poll does
	 * not re-walk the delay table.
	 */
	const activeJourneyLegs = useMemo(
		() => (activeJourney ? trackedJourneyLegs(activeJourney) : []),
		[activeJourney],
	)
	// The booked route once the journey follows an adopted alternative, so the
	// companion can show the booked arrival and re-open the original change.
	const activeJourneyBookedLegs = useMemo(
		() => (activeJourney?.bookedLegs
			? trackedJourneyLegs({ ...activeJourney, legs: activeJourney.bookedLegs })
			: undefined),
		[activeJourney],
	)
	const [checking, setChecking] = useState(false)
	const [permission, setPermission] = useState<PermissionState>('unsupported')
	const [background, setBackground] = useState<BackgroundStatus>(emptyBackgroundStatus)
	// Which card the Preise area should open, and on which day. Set by a tapped
	// alert and by a clone; the nonce is what makes a repeat of either one land.
	const [focus, setFocus] = useState<WatchFocus | null>(null)
	const focusNonce = useRef(0)
	const [runReport, setRunReport] = useState<RunReport | null>(null)

	const [tour, setTour] = useState(false)
	const [campaignPhase, setCampaignPhase] = useState(() => christmasCampaignPhase(Date.now()))
	const [campaignHidden, setCampaignHidden] = useState(isChristmasCampaignHidden)
	const [campaignOpen, setCampaignOpen] = useState(false)
	const [confirmHideCampaign, setConfirmHideCampaign] = useState(false)
	const campaignTriggerRef = useRef<HTMLButtonElement | null>(null)
	const hideCampaignTriggerRef = useRef<HTMLButtonElement | null>(null)
	const visibleCampaignPhase = campaignHidden ? 'normal' : campaignPhase
	const openCampaign = useCallback((trigger: HTMLButtonElement) => {
		campaignTriggerRef.current = trigger
		setConfirmHideCampaign(false)
		setCampaignOpen(true)
	}, [])
	const closeCampaign = useCallback(() => {
		setCampaignOpen(false)
	}, [])
	const requestHideCampaign = useCallback((trigger: HTMLButtonElement) => {
		hideCampaignTriggerRef.current = trigger
		setCampaignOpen(false)
		setConfirmHideCampaign(true)
	}, [])
	const closeHideCampaign = useCallback(() => {
		setConfirmHideCampaign(false)
		queueMicrotask(() => {
			const trigger = hideCampaignTriggerRef.current
			if (trigger?.isConnected) trigger.focus({ preventScroll: true })
		})
	}, [])
	const hideCampaignPermanently = useCallback(() => {
		hideChristmasCampaign()
		setCampaignHidden(true)
		setCampaignOpen(false)
		setConfirmHideCampaign(false)
		queueMicrotask(() => {
			document.getElementById('hauptinhalt')?.focus({ preventScroll: true })
		})
	}, [])
	useEffect(() => {
		const refresh = (): void => setCampaignPhase(christmasCampaignPhase(Date.now()))
		const timer = window.setInterval(refresh, 60_000)
		document.addEventListener('visibilitychange', refresh)
		return () => {
			window.clearInterval(timer)
			document.removeEventListener('visibilitychange', refresh)
		}
	}, [])
	useEffect(() => {
		if (visibleCampaignPhase !== 'active') setCampaignOpen(false)
		if (visibleCampaignPhase === 'normal') setConfirmHideCampaign(false)
	}, [visibleCampaignPhase])
	const pendingReview = useRef<(() => void) | null>(null)
	const reviewContext = useRef({ tab, error, tour, campaignOpen })
	reviewContext.current = { tab, error, tour, campaignOpen }
	const queueReview = useCallback(() => {
		pendingReview.current?.()
		pendingReview.current = requestReviewAfterPause(stateRef.current.onboardedAt, () =>
			reviewContext.current.tab !== 'search' && !reviewContext.current.error && !reviewContext.current.tour &&
			!reviewContext.current.campaignOpen &&
			!journeysRef.current.some(journey => journeyStatus(journey, Date.now()) === 'laeuft'))
	}, [])
	useEffect(() => () => pendingReview.current?.(), [])

	const completeTour = useCallback(() => {
		setTour(false)
		setState(previous => ({ ...previous, onboardedAt: Date.now() }))
	}, [])
	// The guide's section anchor, or null when it is closed. An empty string
	// opens it at the top, which is why this is not a boolean.
	const [guide, setGuide] = useState<string | null>(null)

	const abortRef = useRef<{ aborted: boolean }>({ aborted: false })
	// A scan resolves cells with the filters it STARTED with. If the user changes
	// a filter while 28 requests are in flight, the scan's final write would
	// otherwise overwrite the grid with the old filter's answers.
	const filtersRef = useRef(filters)
	filtersRef.current = filters
	const optionsRef = useRef(options)
	optionsRef.current = options

	// One api instance for the station lookahead, so React does not rebuild the
	// client on every keystroke.
	const lookupApi = useMemo(() => createDbApi({ transport, onBlocked }), [])
	// Vendo supplies station suggestions and journey data used by the concrete
	// trip flows. Native fetch reaches it directly; the dev relay allows all
	// three DB hosts the app uses.
	const vendoApi = useMemo(() => createVendoApi({ transport, onBlocked }), [])
	// Carriage order, on the third DB host. One instance so its per-departure
	// cache survives the companion being opened and closed again.
	const wagenreihungApi = useMemo(() => createWagenreihungApi({ transport }), [])
	/*
	 * Competing operators share the selected transport. Native builds call their
	 * public hosts directly; browser development and Electron route only the
	 * exact measured hosts and paths through their narrow local bridges.
	 */
	const operators = useMemo(() => createOperators(transport, {
		europeanSleeperBooking: checkoutInfrastructure.europeanSleeperBooking,
		snalltagetBooking: checkoutInfrastructure.snalltagetBooking,
		mavBooking: checkoutInfrastructure.mavBooking,
		pkpBooking: checkoutInfrastructure.pkpBooking,
		cdFareEvidence: checkoutInfrastructure.cdFareEvidence,
		cdBooking: checkoutInfrastructure.cdBooking,
		rates: sellerRegistry.rates,
	}), [])
	/**
	 * Applies every local filter while keeping the unfiltered DB intervals.
	 *
	 * Keeping the source intervals is what lets a provider be switched back on
	 * without another request. Cached cells are different: their summaries have
	 * no legs, so a hidden-provider question cannot be answered from them and the
	 * price fails closed until a fresh scan supplies the connections.
	 */
	const applyVisibleCell = useCallback((
		cell: CalendarCell, activeFilters: FareFilters, firstClass: boolean,
	): CalendarCell => {
		if (!cell.intervals) return cell
		if (cell.fromCache) {
			if (activeFilters.hiddenOperators.length > 0) return { ...cell, price: null }
			if (cell.price !== null) return cell
			const restored = cheapestUnderFilters(cell.intervals, noFilters(), firstClass)
			return { ...cell, price: restored?.price ?? null, partial: restored?.partial === true }
		}
		const intervals = filterHiddenOperatorIntervals(
			cell.intervals, operators, activeFilters.hiddenOperators,
		)
		const best = cheapestUnderFilters(intervals, activeFilters, firstClass)
		return {
			...cell,
			price: best?.price ?? null,
			durationMs: best?.durationMs ?? null,
			changes: best?.changes ?? null,
			partial: best?.partial === true,
			occupancy: best?.occupancy ?? null,
			disruption: best?.disruption ?? null,
		}
	}, [operators])
	const applyVisibleFilters = useCallback((
		cells: CalendarCell[], activeFilters: FareFilters, firstClass: boolean,
	): CalendarCell[] => {
		const visible = cells.map(cell => applyVisibleCell(cell, activeFilters, firstClass))
		markCheapest(visible)
		return visible
	}, [applyVisibleCell])
	const comparisonApi = useMemo(() => createDbApi({ transport, retries: 0, onBlocked }), [])
	const comparison = useDayComparison({
		query: searched, directions: { outbound, inbound }, setDirection: { outbound: setOutbound, inbound: setInbound },
		api: comparisonApi, operators, filters, cache: state.cache, horizon,
		applyCell: (cell, firstClass) => applyVisibleCell(cell, filtersRef.current, firstClass),
		onCache: (key, cells, at) => {
			const days: Record<string, CachedDay> = {}
			for (const cell of cells) {
				if (cell.past || !cell.intervals || cell.fromCache || cell.fromNow) continue
				days[cell.isoDay] = toCachedDay(cell.intervals, cheapestUnderFilters(cell.intervals, noFilters(), searched?.options.firstClass ?? false))
			}
			if (Object.keys(days).length) setState(previous => ({ ...previous,
				cache: writeCache(pruneCache(previous.cache, at, CACHE_MINUTES), key, days, at),
			}))
		},
		onProvider: (leg, day, trip) => setOperatorFares(previous => ({ ...previous, [leg]: { ...previous[leg], [day]: trip } })),
	})
	const comparisonCells = useMemo(() => ({
		outbound: maskComparisonCells(outbound.cells, comparison.weekdays.outbound),
		inbound: maskComparisonCells(inbound.cells, comparison.weekdays.inbound),
	}), [outbound.cells, inbound.cells, comparison.weekdays])
	const comparisonFares = useMemo(() => ({
		outbound: Object.fromEntries(Object.entries(shownOperatorFares.outbound).filter(([day]) => comparison.weekdays.outbound.includes(weekdayIndex(day)))),
		inbound: Object.fromEntries(Object.entries(shownOperatorFares.inbound).filter(([day]) => comparison.weekdays.inbound.includes(weekdayIndex(day)))),
	}), [shownOperatorFares, comparison.weekdays])
	const dbAccount = useMemo<DbAccountClient | null>(() => native
		? createDbAccountClient({ transport, auth: dbAccountNativeAuthBridge })
		: null, [])
	const loadBahnBonus = useCallback(async () => {
		if (!dbAccount || cloudResetting.current) throw new Error('DB-Konto nicht verf\u00fcgbar')
		return await dbAccount.loadBahnBonus()
	}, [dbAccount])

	const currentCloudSnapshot = useCallback((): SyncSnapshot => ({
		watches: watchesRef.current.map(toWatchConfig),
		journeys: journeysRef.current,
		routes: stateRef.current.routes,
		settings: stateRef.current.settings,
	}), [])

	const applyCloudResult = useCallback(async (result: ICloudSyncResult): Promise<void> => {
		const nextState: AppState = {
			...stateRef.current,
			settings: result.snapshot.settings,
			routes: preserveLocalRouteCache(result.snapshot.routes, stateRef.current.routes),
		}
		const previousWatches = new Map(watchesRef.current.map(watch => [watch.id, watch]))
		const nextWatches = result.snapshot.watches.map(config => {
			const previous = previousWatches.get(config.id)
			const sameConfig = previous
				&& JSON.stringify(toWatchConfig(previous)) === JSON.stringify(config)
			return {
				...(sameConfig ? previous : emptyWatchState()),
				...config,
			}
		})
		stateRef.current = nextState
		watchesRef.current = nextWatches
		journeysRef.current = result.snapshot.journeys
		setState(nextState)
		setWatches(nextWatches)
		setJourneys(result.snapshot.journeys)
		await Promise.all([
			saveAppState(nextState),
			saveWatchConfigs(result.snapshot.watches),
			saveJourneys(result.snapshot.journeys),
		])
	}, [])

	const cloudSyncRunning = useRef(false)
	const cloudSyncAgain = useRef(false)
	const cloudSyncWaiters = useRef<Array<() => void>>([])
	const cloudResetting = useRef(false)
	const cloudAppFingerprint = useRef('')
	const runICloudSync = useCallback(async (phase: 'merging' | 'syncing' = 'syncing'): Promise<void> => {
		if (platform !== 'ios') return
		if (cloudResetting.current) return
		if (cloudSyncRunning.current) {
			cloudSyncAgain.current = true
			return
		}
		cloudSyncRunning.current = true
		try {
			do {
				if (cloudResetting.current) return
				cloudSyncAgain.current = false
				const stored = iCloudStateRef.current
				if (!stored) return
				if (stored.deletePending) {
					setICloudStatus({
						enabled: stored.enabled,
						phase: 'syncing',
						lastSyncedAt: stored.lastSyncedAt,
						message: 'Bahnsparer-Daten werden aus iCloud gel\u00f6scht \u2026',
					})
					const deletion = await deleteICloudData({ state: stored, bridge: iCloudBridge })
					iCloudStateRef.current = deletion.state
					setICloudState(deletion.state)
					await saveICloudSyncState(deletion.state)
					setICloudStatus({
						enabled: deletion.state.enabled,
						phase: deletion.status === 'ready'
							? 'idle'
							: deletion.status === 'unavailable' ? 'unavailable' : 'error',
						lastSyncedAt: deletion.state.lastSyncedAt,
						message: deletion.status === 'ready'
							? 'Bahnsparer-Daten wurden auf diesem Ger\u00e4t und in iCloud gel\u00f6scht.'
							: deletion.status === 'accountChanged'
								? 'Wechsle zum zuvor verwendeten iCloud-Account, um die Daten dort zu l\u00f6schen.'
								: 'Auf diesem Ger\u00e4t gel\u00f6scht. Die L\u00f6schung in iCloud wird sp\u00e4ter erneut versucht.',
					})
					return
				}
				if (!stored.enabled) return
				setICloudStatus(current => ({
					...current,
					enabled: true,
					phase,
					message: null,
				}))
				const local = currentCloudSnapshot()
				const fingerprint = JSON.stringify(local)
				const result = await syncICloudSnapshot({
					local,
					state: stored,
					bridge: iCloudBridge,
				})
				iCloudStateRef.current = result.state
				setICloudState(result.state)
				await saveICloudSyncState(result.state)

				if (result.status === 'ready') {
					// A local edit made while CloudKit was answering must never be
					// replaced by the older snapshot that started this round.
					if (JSON.stringify(currentCloudSnapshot()) !== fingerprint) {
						cloudSyncAgain.current = true
						continue
					}
					await applyCloudResult(result)
					setICloudStatus({
						enabled: true,
						phase: 'idle',
						lastSyncedAt: result.state.lastSyncedAt,
						message: result.received > 0
							? `${result.received} ${result.received === 1 ? '\u00c4nderung' : '\u00c4nderungen'} aus iCloud \u00fcbernommen.`
							: null,
					})
				} else if (result.status === 'accountChanged') {
					setICloudStatus({
						enabled: false,
						phase: 'unavailable',
						lastSyncedAt: null,
						message: 'Dein iCloud-Account hat sich ge\u00e4ndert. Aktiviere den Abgleich f\u00fcr dieses Konto erneut.',
					})
				} else {
					setICloudStatus({
						enabled: result.state.enabled,
						phase: result.status === 'unavailable' ? 'unavailable' : 'error',
						lastSyncedAt: result.state.lastSyncedAt,
						message: null,
					})
				}
			} while (cloudSyncAgain.current)
		} finally {
			cloudSyncRunning.current = false
			for (const resolve of cloudSyncWaiters.current.splice(0)) resolve()
		}
	}, [applyCloudResult, currentCloudSnapshot])

	const waitForCloudSync = useCallback(async (): Promise<void> => {
		if (!cloudSyncRunning.current) return
		await new Promise<void>(resolve => cloudSyncWaiters.current.push(resolve))
	}, [])

	useEffect(() => {
		void (async () => {
			const loaded = await loadAppState()
			const pruned = { ...loaded, cache: pruneCache(loaded.cache, Date.now(), CACHE_MINUTES) }
			stateRef.current = pruned
			setState(pruned)
			setOptions(optionsFromSettings(pruned.settings))
			setFilters({ ...pruned.settings.defaults.filters })
			setSort(pruned.settings.defaults.sort)
			// The date windows are initialized by useState. Native startup must
			// preserve a travel day or mode already chosen by the traveller.
			const storedWatchConfigs = await loadWatchConfigState()
			// Prefer the runner's copy: it owns the prices seen, the last check and
			// every observation behind the price line, none of which the UI ever
			// learns on its own. Falls back to the configs when the runner cannot
			// answer.
			const fromRunner = await loadWatchesFromRunner()
			const recoverWatches = (storedWatchConfigs.status === 'empty' || storedWatchConfigs.status === 'unreadable')
				&& fromRunner !== null && fromRunner.length > 0
			const configs = recoverWatches
				? (fromRunner as Watch[]).map(toWatchConfig)
				: storedWatchConfigs.value
			const byId = new Map((fromRunner ?? []).map(watch => [watch.id, watch]))
			const loadedWatches = configs.map(config => ({ ...emptyWatchState(), ...byId.get(config.id), ...config }))
			watchesRef.current = loadedWatches
			setWatches(loadedWatches)
			if (recoverWatches) await saveWatchConfigs(configs)
			else await resyncWatchConfigs()
			// Same round trip, same reason: the arrivals the runner captured live in
			// CapacitorKV, which the WebView cannot read. Without this the journey
			// list shows only what was booked and never what happened - which for
			// this feature is the entire content.
			const storedJourneyState = await loadJourneyState()
			const runnerJourneys = await loadJourneysFromRunner()
			const recoverJourneys = (storedJourneyState.status === 'empty' || storedJourneyState.status === 'unreadable')
				&& runnerJourneys !== null && runnerJourneys.length > 0
			const storedJourneys = recoverJourneys ? runnerJourneys : storedJourneyState.value
			const mergedJourneys = mergeJourneyObservations(storedJourneys, runnerJourneys ?? [])
			journeysRef.current = mergedJourneys
			setJourneys(mergedJourneys)
			if (recoverJourneys) await saveJourneys(mergedJourneys)
			else await resyncJourneys()
			if (platform === 'ios') {
				const storedICloud = await loadICloudSyncState()
				iCloudStateRef.current = storedICloud
				setICloudState(storedICloud)
				setICloudStatus({
					enabled: storedICloud.enabled,
					phase: 'idle',
					lastSyncedAt: storedICloud.lastSyncedAt,
					message: null,
				})
				if (storedICloud.enabled || storedICloud.deletePending) {
					await runICloudSync(storedICloud.deletePending ? 'syncing' : 'merging')
				}
			}
			if (dbAccount) {
				try {
					if (await dbAccount.hasSession()) {
						setDbStatus({ phase: 'signedIn', identity: null, summary: null, message: null })
						void dbAccount.loadIdentity()
							.then(identity => setDbStatus(current => ({ ...current, identity })))
							.catch(() => undefined)
					}
				} catch {
					// A platform build without the optional native bridge remains usable;
					// the account row starts signed out and login reports the error itself.
				}
			}
			// iCloud may have supplied different defaults during first launch.
			setOptions(optionsFromSettings(stateRef.current.settings))
			setFilters({ ...stateRef.current.settings.defaults.filters })
			setSort(stateRef.current.settings.defaults.sort)
			const [nextPermission, nextBackground] = await Promise.all([
				notificationPermission(),
				getBackgroundStatus(),
			])
			setPermission(nextPermission)
			setBackground(nextBackground)
			// A fresh install has no stored state at all, which is what `null`
			// means here. An install that predates the tour reads back 0 and is
			// left alone - somebody who has been using the app for weeks does not
			// need to be taught it, and a tour appearing after an update reads as
			// a bug rather than as a welcome.
			setTour(pruned.onboardedAt === null)
			cloudAppFingerprint.current = JSON.stringify({
				settings: stateRef.current.settings,
				routes: stateRef.current.routes,
			})
			setReady(true)
		})()
		return () => { abortRef.current.aborted = true }
	}, [dbAccount, runICloudSync])

	/**
	 * Reloads the runner's own copy into the UI.
	 *
	 * CapacitorKV is not readable from the WebView, so everything a watch learns
	 * - the fares found, the observations behind the price line, when it last ran
	 * - only reaches the screen through this round trip. Without it Preise
	 * shows whatever it held at launch, however many background runs have
	 * happened since.
	 */
	const reloadFromRunner = useCallback(async () => {
		const fromRunner = await loadWatchesFromRunner()
		if (!fromRunner) return
		const byId = new Map(fromRunner.map(watch => [watch.id, watch]))
		// Config still wins over the runner's copy of it: the UI owns that half,
		// and a limit typed a second ago must not be replaced by the one the
		// runner was last told about.
		const next = watchesRef.current.map(watch => {
			const learned = byId.get(watch.id)
			return learned ? { ...watch, ...learned, ...toWatchConfig(watch) } : watch
		})
		watchesRef.current = next
		setWatches(next)
		// Both the runner and the foreground app can observe a journey. Merge the
		// facts rather than preferring whichever asynchronous reload finishes last.
		const capturedJourneys = await loadJourneysFromRunner()
		if (capturedJourneys) {
			const next = mergeJourneyObservations(journeysRef.current, capturedJourneys)
			journeysRef.current = next
			setJourneys(next)
			void saveJourneys(next).then(() => runICloudSync())
		}
	}, [runICloudSync])

	/**
	 * Capture any journey in progress from the app itself.
	 *
	 * The SECOND capture path, and not redundant. The runner is the primary one -
	 * it wakes roughly every 15 minutes on Android - but on iOS BGTaskScheduler
	 * runs a handful of times a day and may not fire inside a four-hour trip at
	 * all. A traveller who opens the app on the train, or shortly after getting
	 * off, closes that gap themselves.
	 *
	 * It cannot close it retroactively: DB serves realtime for the current day
	 * only (measured 2026-08-13), so an arrival missed on the day stays missed.
	 * That is what `nicht-erfasst` says on the card.
	 */
	const captureInProgress = useCallback(async () => {
		const now = Date.now()
		const due = dueForCapture(journeysRef.current, now)
		if (due.length === 0) return
		const captured = new Map<string, TrackedJourney>()
		const notifications: ClaimNotification[] = []
		let arrivedOnTime = false
		for (const journey of due) {
			try {
				const next = await captureJourney(transport, journey, now)
				captured.set(journey.id, next)
				// An arrival recorded just now, and on time (11a): `Outcome`'s rule,
				// so a cancelled or late journey never counts as a good moment.
				const delay = arrivalDelayMinutes(next)
				if (arrivalDelayMinutes(journey) === null && delay !== null && delay < 1 &&
					!next.legs[next.legs.length - 1].cancelled) arrivedOnTime = true
				const notification = claimNotificationFor(journey, next)
				if (notification) notifications.push(notification)
			} catch (error) {
				console.warn('[journeys] could not capture', error)
			}
		}
		if (captured.size === 0) return
		const next = mergeJourneyObservations(journeysRef.current, [...captured.values()])
		journeysRef.current = next
		setJourneys(next)
		await saveJourneys(next)
		try {
			await showClaimNotifications(notifications, stateRef.current.settings.language)
		} catch (error) {
			console.warn('[journeys] could not show claim notification', error)
		}
		void runICloudSync()
		// After everything else is saved, and only without a claim to deal with.
		if (arrivedOnTime && notifications.length === 0) {
			queueReview()
		}
	}, [runICloudSync, queueReview])

	const startTracking = useCallback((connection: Connection, details?: TrackJourneyDetails) => {
		// `trackingKey`, not `connection.departure`: a recorded journey drops the
		// walking sections, so a connection that opens with a Fussweg has a
		// different first departure than the record made from it - and comparing
		// the two let the same trip be recorded twice, each with its own claim.
		const key = trackingKey(connection)
		if (key === null) return
		// The class this connection was PRICED in, not the class the search asked
		// for: a second-class search can end on the first-class comparison row, and
		// the record is what later labels the journey, picks the coaches its
		// Wagenreihung strip shows, and re-asks DB about the fare.
		const firstClass = connection.firstClass ?? optionsRef.current.firstClass
		const travelled = firstClass === optionsRef.current.firstClass
			? optionsRef.current
			: {
				...optionsRef.current,
				firstClass,
				deutschlandTicketOnly: firstClass ? false : optionsRef.current.deutschlandTicketOnly,
			}
		setJourneys(current => {
			if (current.some(one => one.legs[0]?.departure === key)) return current
			const created = trackJourney(connection, Date.now(), travelled, details)
			sessionJourneyIds.current.add(created.id)
			const next = [...current, created]
			journeysRef.current = next
			void saveJourneys(next)
			void runICloudSync()
			return next
		})
	}, [runICloudSync])

	// The summary's quiet fare question, right after tracking a priceless
	// connection. Guarded on the fare still being unknown, so it can never
	// overwrite an amount entered under Fahrten in the meantime.
	const setTrackedFare = useCallback((connection: Connection, fare: number) => {
		const key = trackingKey(connection)
		if (key === null) return
		const fareUpdatedAt = Date.now()
		setJourneys(current => {
			const next = current.map(one =>
				one.legs[0]?.departure === key && one.farePaidEur === null
					? { ...one, farePaidEur: fare, fareSource: 'manual' as const, fareUpdatedAt }
					: one)
			journeysRef.current = next
			void saveJourneys(next)
			void runICloudSync()
			return next
		})
	}, [runICloudSync])

	// Re-read native state on resume. No remote policy may delay or prevent the
	// app from starting; every task below is local or an explicitly configured
	// user sync.
	useEffect(() => {
		if (!native) return
		const handle = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
			if (!isActive) return
			// Everything a watch learns is written by the runner into a store the
			// WebView cannot read, so a resumed app showed whatever it held at
			// launch - however many background runs had happened in between. The
			// Preise is where that state is shown, so it re-reads here.
			void reloadFromRunner()
			void notificationPermission().then(setPermission)
			void getBackgroundStatus().then(setBackground)
			void runICloudSync()
			// And measure any trip that is running right now. On iOS the runner may
			// not fire inside a four-hour journey at all, so the traveller opening
			// the app IS the capture - and DB will not answer for that arrival
			// after the day is over.
			void captureInProgress()
		})
		return () => { void handle.then(listener => listener.remove()) }
	}, [reloadFromRunner, captureInProgress, runICloudSync])

	// Persisting on every keystroke would thrash Preferences; a short debounce
	// keeps the write off the interaction path without risking a lost change.
	useEffect(() => {
		if (!ready) return
		syncRunnerLocale(state.settings.language)
		const timer = setTimeout(() => {
			void saveAppState(state)
			const nextFingerprint = JSON.stringify({ settings: state.settings, routes: state.routes })
			if (nextFingerprint !== cloudAppFingerprint.current) {
				cloudAppFingerprint.current = nextFingerprint
				void runICloudSync()
			}
		}, 400)
		return () => clearTimeout(timer)
	}, [state, ready, runICloudSync])

	// Changing a filter recomputes from data already fetched - never a new scan.
	useEffect(() => {
		const recompute = (direction: Direction): Direction => (direction.cells.some(cell => cell.intervals)
			? { ...direction, cells: applyVisibleFilters(direction.cells, filters, options.firstClass) }
			: direction)
		setOutbound(recompute)
		setInbound(recompute)
	}, [filters, options.firstClass, applyVisibleFilters])

	// Each destination starts at its own top. Assigning the scroll positions
	// directly also works in the test DOM, whose `window.scrollTo` is a stub.
	useEffect(() => {
		document.documentElement.scrollTop = 0
		document.body.scrollTop = 0
	}, [tab])

	useEffect(() => {
		if (!native) return
		const handle = CapacitorApp.addListener('backButton', () => {
			if (confirmHideCampaign) { closeHideCampaign(); return }
			if (campaignOpen) { closeCampaign(); return }
			if (tour) { completeTour(); return }
			if (activeJourney) { if (!companionBackRef.current?.()) closeCompanion(); return }
			// Back unwinds the booking flow first, then the tabs, then exits - so
				// the root here has to stay whatever the initial tab is, or back traps
				// the user in a loop between tabs instead of leaving the app.
				if (tab === 'search' && flowStep > 0) setFlowStep(step => step - 1)
				else if (tab === 'search' && searched && !editingSearch) setEditingSearch(true)
				else if (tab !== 'search') setTab('search')
				else void CapacitorApp.exitApp()
			})
			return () => { void handle.then(listener => listener.remove()) }
		}, [tab, flowStep, activeJourney, searched, editingSearch, tour, campaignOpen, confirmHideCampaign, completeTour, closeCampaign, closeHideCampaign, closeCompanion])

	/*
	 * The one first-class comparison setting, written from the search's option
	 * sheet as well as from Profil. Not through `patchSettings`: that reseeds
	 * the whole search from the defaults, and this switch changes no default a
	 * search is seeded from.
	 */
	const setCompareFirstClass = useCallback((compareFirstClass: boolean) => {
		setState(previous => ({
			...previous,
			settings: { ...previous.settings, defaults: { ...previous.settings.defaults, compareFirstClass } },
		}))
	}, [])

	const patchSettings = useCallback((settings: Settings) => {
		const previousDefaults = stateRef.current.settings.defaults
		/*
		 * The default order is deliberately outside this comparison. Every other
		 * default decides what DB is asked, so changing one invalidates the scan
		 * and returns to the search form; the order only decides how the answers
		 * are listed, and dropping the traveller back into Suche for it would be
		 * a worse version of the complaint that started this.
		 */
		const seeded = ({ sort, vouchers, ...rest }: Settings['defaults']): unknown => rest
		const defaultsChanged =
			JSON.stringify(seeded(previousDefaults)) !== JSON.stringify(seeded(settings.defaults))
		setState(previous => ({ ...previous, settings }))
		if (previousDefaults.sort !== settings.defaults.sort) setSort(settings.defaults.sort)
		if (!defaultsChanged) return
		abortRef.current.aborted = true
		setOptions(optionsFromSettings(settings))
		setFilters({ ...settings.defaults.filters })
		setSort(settings.defaults.sort)
		const opening = defaultRange(DEFAULT_WEEKS)
		setOutboundWindow(opening)
		setInboundWindow(defaultReturnWindow(opening, null))
		setEditingSearch(true)
		setFlowStep(0)
	}, [])

	const persistWatches = useCallback(async (next: Watch[]) => {
		watchesRef.current = next
		setWatches(next)
		// Not a hand-written list of fields to drop: `toWatchConfig` derives it
		// from `emptyWatchState()`, so a new piece of runner state cannot leak
		// into the UI-owned store the way `notifiedRises` did.
		const configs: WatchConfig[] = next.map(toWatchConfig)
		await saveWatchConfigs(configs)
		void runICloudSync()
	}, [runICloudSync])

	/** Save new watches and immediately resolve any explicitly named current day. */
	const persistAddedWatches = useCallback(async (added: Watch[]): Promise<boolean> => {
		const next = [...watchesRef.current, ...added]
		await persistWatches(next)
		const today = todayInBerlin()
		const todayWatches = added.filter(watch => watch.dates?.includes(today))
		if (todayWatches.length === 0) return false
		try {
			const result = await checkWatches(
				createDbApi({ transport, retries: 0, onBlocked }),
				todayWatches,
				{ operators, pool: foregroundPool() },
			)
			await showAlerts(result.alerts, stateRef.current.settings.language)
			const checked = new Map(result.watches.map(watch => [watch.id, watch]))
			const merged = next.map(watch => checked.get(watch.id) ?? watch)
			watchesRef.current = merged
			setWatches(merged)
			if (result.failedDays > 0) {
				setError(PRICE_CHECK_FAILED)
				return false
			}
			return true
		} catch (caught) {
			setError(userErrorMessage(caught))
			return false
		}
	}, [operators, persistWatches])

	const persistJourneys = useCallback(async (next: TrackedJourney[]): Promise<void> => {
		journeysRef.current = next
		setJourneys(next)
		await saveJourneys(next)
		void runICloudSync()
	}, [runICloudSync])

	/** The switch's own undo: only a record it made in this session, alarm included. */
	const stopTracking = useCallback((connection: Connection) => {
		const key = trackingKey(connection)
		if (key === null) return
		const removed = journeysRef.current.filter(one =>
			one.legs[0]?.departure === key && sessionJourneyIds.current.has(one.id))
		if (removed.length === 0) return
		for (const one of removed) {
			sessionJourneyIds.current.delete(one.id)
			void cancelJourneyArrivalAlarm(one)
		}
		void persistJourneys(journeysRef.current.filter(one => !removed.includes(one)))
	}, [persistJourneys])

	const refreshJourney = useCallback(async (journey: TrackedJourney): Promise<void> => {
		const current = journeysRef.current.find(one => one.id === journey.id)
		if (!current) return
		const refreshed = await refreshTrackedJourney(vendoApi, current, Date.now())
		const latest = journeysRef.current.find(one => one.id === journey.id)
		if (!latest) return
		const sameRoute = latest.routeUpdatedAt === current.routeUpdatedAt
			&& latest.legs.length === current.legs.length
			&& latest.legs.every((leg, index) =>
				leg.line === current.legs[index]?.line && leg.departure === current.legs[index]?.departure)
		if (!sameRoute) return
		const merged = {
			...latest,
			legs: latest.legs.map((leg, index) => {
				const refreshedLeg = refreshed.legs[index]
				return refreshedLeg ? {
					...leg,
					occupancy: refreshedLeg.occupancy ?? null,
					fromPlatformActual: refreshedLeg.fromPlatformActual ?? null,
					toPlatformActual: refreshedLeg.toPlatformActual ?? null,
				} : leg
			}),
			connectionCheck: refreshed.connectionCheck,
		}
		const next = journeysRef.current.map(one => one.id === merged.id ? merged : one)
		await persistJourneys(next)
	}, [persistJourneys, vendoApi])

	const toggleICloud = useCallback(async (): Promise<void> => {
		if (platform !== 'ios' || cloudResetting.current) return
		const current = iCloudStateRef.current ?? emptyICloudSyncState()
		if (current.enabled) {
			const next = await setICloudSyncEnabled(current, false)
			iCloudStateRef.current = next
			setICloudState(next)
			setICloudStatus({
				enabled: false,
				phase: 'idle',
				lastSyncedAt: next.lastSyncedAt,
				message: null,
			})
			return
		}
		const next = await setICloudSyncEnabled(current, true)
		iCloudStateRef.current = next
		setICloudState(next)
		setICloudStatus({
			enabled: true,
			phase: 'merging',
			lastSyncedAt: next.lastSyncedAt,
			message: null,
		})
		await runICloudSync('merging')
	}, [runICloudSync])

	const retryICloud = useCallback(async (): Promise<void> => {
		if (platform !== 'ios' || cloudResetting.current) return
		let current = iCloudStateRef.current ?? emptyICloudSyncState()
		if (!current.enabled && !current.deletePending) current = await setICloudSyncEnabled(current, true)
		iCloudStateRef.current = current
		setICloudState(current)
		await runICloudSync(current.deletePending ? 'syncing' : 'merging')
	}, [runICloudSync])

	const dbOperationEpoch = useRef(0)
	const dbOperationsRunning = useRef(0)
	const dbOperationWaiters = useRef<Array<() => void>>([])
	const finishDbOperation = useCallback((): void => {
		dbOperationsRunning.current--
		if (dbOperationsRunning.current === 0) {
			for (const resolve of dbOperationWaiters.current.splice(0)) resolve()
		}
	}, [])
	const waitForDbOperations = useCallback(async (): Promise<void> => {
		if (dbOperationsRunning.current === 0) return
		await new Promise<void>(resolve => dbOperationWaiters.current.push(resolve))
	}, [])
	const refreshDbJourneys = useCallback(async (
		identity?: string | null,
		operationEpoch = ++dbOperationEpoch.current,
	): Promise<void> => {
		if (!dbAccount || cloudResetting.current) return
		dbOperationsRunning.current++
		setDbStatus(current => ({
			...current,
			phase: 'importing',
			identity: identity === undefined ? current.identity : identity,
			message: null,
		}))
		try {
			const prepared = await prepareDbAccountJourneyImport(dbAccount)
			if (operationEpoch !== dbOperationEpoch.current) return
			const result = commitDbAccountJourneyImport(journeysRef.current, prepared)
			await persistJourneys(result.journeys)
			if (operationEpoch !== dbOperationEpoch.current) return
			setDbStatus(current => ({
				phase: 'signedIn',
				identity: identity === undefined ? current.identity : identity,
				...dbImportOutcome(result),
			}))
		} catch (error) {
			if (operationEpoch !== dbOperationEpoch.current) return
			setDbStatus(current => dbImportFailure(current, error))
		} finally {
			finishDbOperation()
		}
	}, [dbAccount, finishDbOperation, persistJourneys])

	/**
	 * The F9 sheet's two halves: fetch the account's bookings without touching
	 * the list, then commit only the chosen ones. The Profil refresh above
	 * keeps taking everything at once.
	 */
	const prepareDbImport = useCallback(async (): Promise<PreparedDbAccountJourneyImport> => {
		if (!dbAccount) throw new Error('DB-Konto nicht verf\u00fcgbar')
		try {
			return await prepareDbAccountJourneyImport(dbAccount)
		} catch (error) {
			setDbStatus(current => dbImportFailure(current, error))
			throw error
		}
	}, [dbAccount])
	const commitDbImport = useCallback((prepared: PreparedDbAccountJourneyImport, selection: string[]): void => {
		const result = commitDbAccountJourneyImport(journeysRef.current, prepared, selection)
		void persistJourneys(result.journeys)
		setDbStatus(current => ({ ...current, phase: 'signedIn', ...dbImportOutcome(result) }))
		setJourneyImportError(null)
		setJourneyImportStatus(result.summary.added === 1
			? '1 Fahrt aus dem DB-Konto \u00fcbernommen.'
			: `${result.summary.added} Fahrten aus dem DB-Konto \u00fcbernommen.`)
	}, [persistJourneys])

	const loginDbAccount = useCallback(async (): Promise<void> => {
		if (!dbAccount || cloudResetting.current) return
		dbOperationsRunning.current++
		const operationEpoch = ++dbOperationEpoch.current
		setDbStatus({ phase: 'authenticating', identity: null, summary: null, message: null })
		try {
			await dbAccount.login()
			if (operationEpoch !== dbOperationEpoch.current) return
			const identity = await dbAccount.loadIdentity().catch(() => null)
			if (operationEpoch !== dbOperationEpoch.current) return
			setDbStatus({ phase: 'signedIn', identity, summary: null, message: null })
			await refreshDbJourneys(identity, operationEpoch)
		} catch (error) {
			if (operationEpoch !== dbOperationEpoch.current) return
			setDbStatus({
				phase: 'error',
				identity: null,
				summary: null,
				message: dbLoginFailureMessage(error),
			})
		} finally {
			finishDbOperation()
		}
	}, [dbAccount, finishDbOperation, refreshDbJourneys])

	const logoutDbAccount = useCallback(async (): Promise<void> => {
		if (cloudResetting.current) return
		++dbOperationEpoch.current
		await waitForDbOperations()
		dbOperationsRunning.current++
		try {
			if (dbAccount) await dbAccount.logout()
			setDbStatus({ phase: 'signedOut', identity: null, summary: null, message: null })
		} finally {
			finishDbOperation()
		}
	}, [dbAccount, finishDbOperation, waitForDbOperations])

	const resetAllData = useCallback(async (): Promise<void> => {
		if (cloudResetting.current) return
		cloudResetting.current = true
		++dbOperationEpoch.current
		try {
			await Promise.all([waitForCloudSync(), waitForDbOperations()])
			const stored = iCloudStateRef.current
			const shouldDeleteCloud = platform === 'ios' && stored !== null
				&& (stored.accountId !== null || stored.enabled
					|| stored.deletePending || Object.keys(stored.metadata.entries).length > 0)
			const cloudDeletionIntent = shouldDeleteCloud && stored
				? { ...stored, deletePending: true }
				: null
			if (cloudDeletionIntent) {
				iCloudStateRef.current = cloudDeletionIntent
				setICloudState(cloudDeletionIntent)
				try {
					await saveICloudSyncState(cloudDeletionIntent)
				} catch (error) {
					console.warn('[icloud] could not persist pending deletion', error)
				}
			}
			const cleared = emptyAppState()
			stateRef.current = cleared
			watchesRef.current = []
			journeysRef.current = []
			setState(cleared)
			setWatches([])
			setJourneys([])
			setOptions(optionsFromSettings(cleared.settings))
			setFilters({ ...cleared.settings.defaults.filters })
			setSort(cleared.settings.defaults.sort)
			setDbStatus({ phase: 'signedOut', identity: null, summary: null, message: null })
			clearChristmasCampaignHidden()
			setCampaignHidden(false)
			const localCleanup = await Promise.allSettled([
				saveAppState(cleared, true),
				saveWatchConfigs([]),
				saveJourneys([]),
				clearReviewState(),
				Promise.resolve().then(() => clearJourneyRunReferences()),
				Promise.resolve().then(() => clearArrivalReminderPreferences()),
				dbAccount?.logout(),
			])
			const localCleanupFailed = localCleanup.some(result => result.status === 'rejected')
			setStatus(localCleanupFailed
				? 'Einige lokale Daten konnten nicht gel\u00f6scht werden. Versuche es erneut.'
				: 'Daten auf diesem Ger\u00e4t gel\u00f6scht.')
			if (cloudDeletionIntent) {
				setICloudStatus({
					enabled: cloudDeletionIntent.enabled,
					phase: 'syncing',
					lastSyncedAt: cloudDeletionIntent.lastSyncedAt,
					message: 'Bahnsparer-Daten werden aus iCloud gel\u00f6scht \u2026',
				})
				const deletion = await deleteICloudData({
					state: cloudDeletionIntent,
					bridge: iCloudBridge,
				})
				iCloudStateRef.current = deletion.state
				setICloudState(deletion.state)
				await saveICloudSyncState(deletion.state)
				setICloudStatus({
					enabled: deletion.state.enabled,
					phase: deletion.status === 'ready'
						? 'idle'
						: deletion.status === 'unavailable' ? 'unavailable' : 'error',
					lastSyncedAt: deletion.state.lastSyncedAt,
					message: deletion.status === 'ready'
						? 'Bahnsparer-Daten wurden auf diesem Ger\u00e4t und in iCloud gel\u00f6scht.'
						: deletion.status === 'accountChanged'
							? 'Wechsle zum zuvor verwendeten iCloud-Account, um die Daten dort zu l\u00f6schen.'
							: 'Auf diesem Ger\u00e4t gel\u00f6scht. Die L\u00f6schung in iCloud wird sp\u00e4ter erneut versucht.',
				})
			} else if (stored) {
				const next = emptyICloudSyncState(stored.deviceId)
				iCloudStateRef.current = next
				setICloudState(next)
				await saveICloudSyncState(next)
			}
			cloudAppFingerprint.current = JSON.stringify({ settings: cleared.settings, routes: [] })
		} catch (error) {
			console.warn('[data] could not finish deleting all data', error)
			setICloudStatus(current => ({
				...current,
				phase: platform === 'ios' ? 'error' : current.phase,
				message: platform === 'ios'
					? 'Auf diesem Ger\u00e4t gel\u00f6scht. Die L\u00f6schung in iCloud wird sp\u00e4ter erneut versucht.'
					: current.message,
			}))
		} finally {
			cloudResetting.current = false
		}
	}, [dbAccount, waitForCloudSync, waitForDbOperations])

	const scanning$ = useRef(false)

	/**
	 * Opens the day a tapped price alert was about.
	 *
	 * Restores the watch's own route, options and filters, then puts that ONE day
	 * into the flow's grid, marked `fromCache` so the connection list fetches it
	 * itself. Running a whole calendar scan here would spend twenty-eight requests
	 * to answer a question about one date, and the traveller is already looking at
	 * the price. The price on the cell is the one the runner saw, which is what
	 * the notification quoted.
	 *
	 * A day that no longer belongs to the watch resolves to nothing and simply
	 * shows the watch list, which is also what Android's grouped summary hits:
	 * it carries no single alert's id.
	 */
	const openAlert = useCallback((watchId: string, isoDay: string) => {
		setTab('alerts')
		if (!watches.some(candidate => candidate.id === watchId)) return
		// The alert quoted a fare on a day, and the run stored the train behind
		// it - so the tap lands on that row in the watch's own results, marked.
		//
		// It used to rebuild a one-day calendar on the SEARCH tab instead, which
		// answered a different question: the traveller came from a notification
		// about a watch and arrived somewhere the watch is not, with a grid of
		// mostly empty cells around the single price it could restore.
		focusNonce.current++
		setFocus({ watchId, isoDay, nonce: focusNonce.current })
	}, [watches])

	/**
	 * The same watch again, with its filters open and the original untouched.
	 *
	 * A copy rather than an edit, because a watch's filters are the question it
	 * asks - changing them in place throws away every price the run has found
	 * under the old ones (`mergeConfigs` invalidates on a filter change, and has
	 * to). Someone who wants to know what "ab 08:00" would cost keeps the answer
	 * they already have and asks the second question beside it.
	 */
	const cloneWatch = useCallback(async (watchId: string) => {
		const source = watches.find(candidate => candidate.id === watchId)
		if (!source) return
		// A copy of an alert whose days have all passed would be over before it
		// ran once (P7: "Duplizieren uebernimmt Route, Optionen und Filter fuer
		// neue Termine"). It keeps everything but the dates and watches the
		// coming days instead - the same rolling window a fresh search stores.
		const over = watchedDays(source, todayInBerlin()).length === 0
		const copy: Watch = {
			...toWatchConfig(source),
			...(over ? { dates: undefined, days: Math.max(source.dates?.length ?? 0, DEFAULT_WEEKS * 7) } : {}),
			id: newId(),
			label: `${source.label || `${source.origin.name} \u2192 ${source.destination.name}`} (Kopie)`,
			createdAt: Date.now(),
			...emptyWatchState(),
		}
		const at = watches.findIndex(candidate => candidate.id === watchId)
		await persistWatches([...watches.slice(0, at + 1), copy, ...watches.slice(at + 1)])
		focusNonce.current++
		// No travel day: the list reads that as "just cloned, open its filters".
		setFocus({ watchId: copy.id, isoDay: '', nonce: focusNonce.current })
	}, [watches, persistWatches])

	// Subscribed here rather than at startup because resolving an id needs the
	// watches, and they arrive asynchronously. Re-subscribes when they change so
	// a watch added since launch is still resolvable.
	//
	// \u26d4 Gated on `ready`, and that gate is the whole feature working.
	//
	// Capacitor holds a `localNotificationActionPerformed` event until the FIRST
	// listener attaches (`retainUntilConsumed: true`) and hands it to that one.
	// Subscribing on mount meant the listener that consumed the tap was the one
	// created while `watches` was still the empty initial state - so the id
	// resolved against nothing and the traveller landed on the watch list rather
	// than on the day their notification was about. That is the normal path, not
	// an edge case: an alert arrives with the app closed, so every tap is a cold
	// start. Measured on a Pixel 7a, API 37.
	useEffect(() => {
		if (!ready) return
		let dispose: (() => void) | null = null
		let cancelled = false
		void onNotificationTapped(id => {
			const destination = resolveNotificationDestination(id, journeys, watches, todayInBerlin())
			setTicketJourneyId(null)
			if (destination.kind === 'claim') {
				setJourneyFocusId(destination.journeyId)
				setActiveJourneyId(null)
				setTab('journeys')
				return
			}
			if (destination.kind === 'live') {
				setJourneyFocusId(null)
				setActiveJourneyId(destination.journeyId)
				setTab('journeys')
				return
			}
			if (destination.kind === 'journeys') {
				setJourneyFocusId(null)
				setActiveJourneyId(null)
				// A stale tap must not auto-open a different train on the travel day.
				setCompanionDismissedId(travelDayCompanionJourney(journeys, Date.now())?.id ?? null)
				setTab('journeys')
				return
			}
			if (destination.kind === 'fare') {
				openAlert(destination.watchId, destination.isoDay)
				// A tapped drop is the app at its best; a rise is not the moment to
				// ask for a rating (11a). Every limit lives in `requestReviewAtPeak`.
				if (destination.reason !== 'rise') queueReview()
			} else setTab('alerts')
		}).then(remove => {
			if (cancelled) remove()
			else dispose = remove
		})
		return () => { cancelled = true; dispose?.() }
	}, [ready, watches, journeys, openAlert, queueReview])

	const search = useCallback(async (run: SearchRun = {}) => {
		const fromOrNull = run.origin ?? origin
		const toOrNull = run.destination ?? destination
		if (!fromOrNull || !toOrNull) {
			setError('Bitte Start- und Zielbahnhof aus der Liste ausw\u00e4hlen.')
			return
		}
		const from: Station = fromOrNull
		const to: Station = toOrNull
		if (scanning$.current) return
		comparison.cancel()
		abortRef.current.aborted = true
		const searchOptions = run.options ?? options
		scanning$.current = true
		abortRef.current = { aborted: false }
		const signal = abortRef.current
		setScanning(true)
		setEditingSearch(true)
		if (run.options) setOptions(run.options)
		setError(null)
		setStatus('')
		setOperatorFares({ outbound: {}, inbound: {} })
		// DB's sales window is re-established by this scan's own responses. Keeping
		// the previous route's would cap the Zeitraum choices for a route that has
		// nothing to do with it.
		setHorizon(null)

		// The shared pool must see the first 429. Retrying inside the API client
		// would hide three extra requests from its aggregate pacing and backoff.
		const api = createDbApi({ transport, retries: 0, onBlocked })
		/*
		 * The session's ONE request budget, not a fresh pool per search.
		 *
		 * Its settings and the measurements behind them live with it in
		 * `throttle.ts`. What matters here is that it OUTLIVES this search: DB's
		 * bucket is cumulative, so a pool that forgets the last search's 429s
		 * walks into the same wall at full speed on the next one.
		 */
		const requestPool = foregroundPool()
		const now = Date.now()
		const today = todayInBerlin()
		// The horizon caps each leg, so the last bookable day does not spend
		// requests on days DB has not opened for sale. A named travel day is
		// scanned alone - comparing days is what "Ich bin flexibel" is for.
		const outSpan = gridSpan(outboundWindow, today, horizon, null, 0)
		// The return leg starts on the outbound's own day, never before it. NOT
		// `outSpan.from`: that is already three days earlier for a named day, so
		// the return's own context spread slipped back past the outbound again -
		// each of those days a request the traveller waits out for a dash.
		const inSpan = returnTrip
			? gridSpan(inboundWindow, today, horizon, windowFloor(outboundWindow), 0)
			: null
		type SetDirection = React.Dispatch<React.SetStateAction<Direction>>
		const legs: Array<{ from: Station, to: Station, span: GridSpan, set: SetDirection }> = [
			{ from, to, span: outSpan, set: setOutbound },
		]
		if (inSpan) {
			legs.push({ from: to, to: from, span: inSpan, set: setInbound })
		}

		let cache = state.cache
		/** Each direction once its DB scan is done, for the operator pass below. */
		const completed: Array<{ key: Leg, from: Station, to: Station, cells: CalendarCell[] }> = []
		const cheapestByLeg: Record<Leg, number | null> = { outbound: null, inbound: null }
		let priced = 0
		const errors: unknown[] = []
		const progressByLeg: Partial<Record<Leg, { done: number, total: number }>> = {}
		const reportProgress = (leg: Leg, done: number, total: number): void => {
			progressByLeg[leg] = { done, total }
			const outboundProgress = progressByLeg.outbound
			if (outboundProgress && outboundProgress.done < outboundProgress.total) {
				setProgress({ leg: 'outbound', ...outboundProgress })
				return
			}
			const inboundProgress = progressByLeg.inbound
			if (inboundProgress) setProgress({ leg: 'inbound', ...inboundProgress })
			else if (outboundProgress) setProgress({ leg: 'outbound', ...outboundProgress })
		}

		try {
			searchCount.current++
			// A named day has no Tag step; every search opens on its first real
			// unanswered question.
			setFlowStep(0)
			setSearched({
				id: searchCount.current,
				origin: from, destination: to, altDestination, options: searchOptions,
				compareFirstClass, returnTrip, dayView: state.settings.dayView,
				outbound: {
					span: outSpan,
					window: outboundWindow,
					...(outboundWindow.kind === 'day' ? { day: outboundWindow.day } : {}),
				},
				inbound: inSpan
					? {
						span: inSpan,
						window: inboundWindow,
						...(inboundWindow.kind === 'day' ? { day: inboundWindow.day } : {}),
					}
					: null,
			})
			// CapacitorHttp may occupy Android's native UI path while its request is
			// starting. Draw the disabled CTA and loader before that native work.
			await waitForSearchFeedbackPaint()
			// One-way searches use all eight response slots. Round trips give each
			// direction four, while both share one global start rate and AIMD state.
			const concurrencyPerLeg = legs.length === 1 ? 8 : 4
			await Promise.all(legs.map(async (direction, index) => {
				const leg: Leg = index === 0 ? 'outbound' : 'inbound'
				const span = direction.span
				direction.set({
					cells: buildGrid(span.weeks, span.from, {
						until: span.until,
						includeToday: span.from === today,
						today,
					}),
					messages: [],
				})
				const key = cacheKey(direction.from.id, direction.to.id, searchOptions)
				const result = await scanCalendar(api, {
					from: direction.from.id,
					to: direction.to.id,
					weeks: span.weeks,
					startDay: span.from,
					untilDay: span.until,
					options: searchOptions,
					filters,
					concurrency: concurrencyPerLeg,
					now: new Date(now),
					pool: requestPool,
					priorityDay: index === 0
						? (outboundWindow.kind === 'day' ? outboundWindow.day : undefined)
						: (inboundWindow.kind === 'day' ? inboundWindow.day : undefined),
					signal,
					cached: readCache(
						cache, key, now, CACHE_MINUTES,
						hasActiveFilters(filters) || filters.hiddenOperators.length > 0,
					),
					// Replace only the day that resolved, so every other memoised cell
					// keeps its object identity and skips the re-render.
					onCell: cell => direction.set(previous => ({
						...previous,
						cells: previous.cells.map(item => (item.isoDay === cell.isoDay
							? applyVisibleCell(cell, filtersRef.current, searchOptions.firstClass)
							: item)),
					})),
					onProgress: (done, total) => reportProgress(leg, done, total),
				})
				const shown = applyVisibleFilters(
					result.cells, filtersRef.current, searchOptions.firstClass,
				)
				direction.set({ cells: shown, messages: result.messages })
				completed.push({
					key: leg,
					from: direction.from,
					to: direction.to,
					cells: shown,
				})

				// Only a freshly scanned day is worth storing; a day restored from
				// the cache has no connections to summarise and would overwrite a
				// good entry with a copy of itself.
				if (result.requested > 0) {
					// Prune here as well as at start-up: a long session would otherwise
					// carry expired entries against the route cap all day.
					cache = pruneCache(cache, now, CACHE_MINUTES)
					const days: Record<string, CachedDay> = {}
					for (const cell of result.cells) {
						if (cell.past || !cell.intervals || cell.fromCache || cell.fromNow) continue
						days[cell.isoDay] = toCachedDay(
							cell.intervals,
							cheapestUnderFilters(cell.intervals, noFilters(), searchOptions.firstClass),
						)
					}
					if (Object.keys(days).length > 0) cache = writeCache(cache, key, days, now)
				}

				// A reported horizon only ever moves the ceiling OUT, and a day that
				// is already over is no ceiling at all: one service's planning end
				// must not lock the date controls (user report, 2026-09-08).
				const reported = result.lastBookableDay
				if (reported && reported > todayInBerlin()) {
					setHorizon(current => (current !== null && current > reported ? current : reported))
				}
				priced += shown.filter(cell => typeof cell.price === 'number').length
				errors.push(...result.errors)
				cheapestByLeg[leg] = shown.reduce<number | null>((cheapest, cell) =>
					typeof cell.price !== 'number'
						? cheapest
						: cheapest === null || cell.price < cheapest ? cell.price : cheapest,
				null)
			}))

			setState(previous => ({
				...previous,
				cache,
				routes: rememberRoute(
					previous.routes,
					from,
					to,
					now,
					cheapestByLeg.outbound,
					{
						outbound: outboundWindow,
						inbound: returnTrip ? inboundWindow : null,
					},
				),
			}))

			const operatorDirections = hasDeutschlandTicket(searchOptions.travellers)
				? []
				: completed.map(direction => ({
					...direction,
					active: activeOperators(
						operators, direction.from, direction.to, searchOptions,
						filters.hiddenOperators, 'calendar',
					),
				})).filter(direction => direction.active.length > 0)

			/*
			 * Other railways, after DB but also on days DB did not price.
			 *
			 * Deliberately not awaited: the fare calendar is the answer the
			 * traveller asked for, and it must not wait on a second API - nor go
			 * down with it, which is why the whole thing sits inside a catch that
			 * simply leaves the markers off.
			 */
			void (async () => {
				const providerDays = new Set<string>()
				for (const direction of operatorDirections) {
					const cells = new Map(direction.cells.map((cell: CalendarCell) => [cell.isoDay, cell]))
					const days = direction.cells
						.filter((cell: CalendarCell) => !cell.past && !cell.skipped)
						.map((cell: CalendarCell) => cell.isoDay)
					try {
						await scanOperatorDays(direction.active, days, searchOptions, {
							signal,
							accept: trip => operatorTripEndpointMatch(
								trip, direction.from, direction.to,
							).comparable,
							onDay: (isoDay, trip) => {
								if (signal.aborted) return
								const db = cells.get(isoDay)
								// A complete DB fare wins ties. A partial or absent DB fare
								// cannot hide a complete provider-only journey.
								if (typeof db?.price === 'number' && !db.partial && db.price <= trip.price) return
								providerDays.add(`${direction.key}:${isoDay}`)
								setOperatorFares(previous => ({
									...previous,
									[direction.key]: {
										...previous[direction.key],
										[isoDay]: trip,
									},
								}))
							},
						})
					} catch {
						// Markers stay off. The calendar is unaffected.
					}
				}
				if (signal.aborted || priced > 0) return
				if (providerDays.size > 0) {
					setError(null)
					setStatus(providerDays.size === 1
						? 'Preis bei einer anderen Bahn gefunden.'
						: `Preise anderer Bahnen f\u00fcr ${providerDays.size} Tage gefunden.`)
					return
				}
				setStatus(outboundWindow.kind === 'range' ? 'Keine Preise gefunden.' : '')
				if (errors.length > 0) setError(userErrorMessage(errors[0]))
			})()

			// No day count here. The statistics strip already reports it PER
			// DIRECTION, and summing both legs produced "50 Tage mit Preis" beside a
			// 28-day calendar, which reads as a broken calendar.
			//
			// And nothing about where the prices came from. Whether a day was
			// fetched or read back from the cache is this app's business, not the
			// traveller's - the only thing they can act on is whether prices are
			// there.
			// And no "geladen" line either (2026-09-05 audit, 1b): the calendar or
			// the list IS the answer, a sentence announcing it only pushed it down.
			setStatus(priced > 0
				? ''
				: completed.some(direction => direction.cells.some(cell => cell.fareUnavailable)) ? ''
				: operatorDirections.length > 0 ? 'Preise weiterer Bahnen werden gepr\u00fcft.'
					: outboundWindow.kind === 'range' ? 'Keine Preise gefunden.' : '')
			if (priced === 0 && operatorDirections.length === 0 && errors.length > 0) {
				setError(userErrorMessage(errors[0]))
			}
			setEditingSearch(false)
		} catch (caught) {
			if (signal.aborted) return
			setError(userErrorMessage(caught))
			setStatus('')
		} finally {
			scanning$.current = false
			setScanning(false)
			setProgress(null)
		}
	}, [origin, destination, altDestination, outboundWindow, inboundWindow,
		options, compareFirstClass, filters, returnTrip, state.cache,
		horizon, searched, applyVisibleCell, applyVisibleFilters, state.settings.dayView, comparison.cancel])

	const importLink = useCallback((link: string) => {
		const parsed = parseShopLink(link)
		if (!parsed) return
		setOrigin({ id: parsed.origin.id, extId: '', name: parsed.origin.name })
		setDestination({ id: parsed.destination.id, extId: '', name: parsed.destination.name })
		// The link names one route; a second station kept from the previous one
		// would be compared against a journey it has nothing to do with.
		setAltDestination(null)
		setOptions(previous => ({
			...previous,
			firstClass: parsed.firstClass,
			travellers: parsed.travellers,
			products: parsed.products,
			bikeCarriage: parsed.bikeCarriage,
			deutschlandTicketOnly: parsed.deutschlandTicketOnly,
			maxTransfers: parsed.maxTransfers,
		}))
		// A pasted round-trip link already answers "when back?". Dropping that and
		// asking again would be the app throwing away what the traveller just
		// handed it.
		if (parsed.departure) {
			const day = parsed.departure.slice(0, 10)
			setOutboundWindow({ kind: 'day', day })
			if (parsed.returnDay) {
				setReturnTrip(true)
				setInboundWindow(clampReturnWindow({ kind: 'day', day }, { kind: 'day', day: parsed.returnDay }))
			}
		}
		setStatus(parsed.returnDay
			? 'Hin- und R\u00fcckfahrt aus dem bahn.de-Link \u00fcbernommen. Suche jetzt die Preise.'
			: 'Verbindung aus dem bahn.de-Link \u00fcbernommen. Suche jetzt die Preise.')
	}, [])

	/**
	 * A journey shared to Bahnsparer from another app.
	 *
	 * Android puts the app in the share sheet for plain text and MainActivity
	 * rewrites the share into a `bahnsparer://import` view intent, so it lands
	 * here as an ordinary deep link. Both halves are needed: `getLaunchUrl` for
	 * a cold start (the usual case - the app is not running when someone shares
	 * to it) and `appUrlOpen` for a share into an app already open.
	 *
	 * iOS is NOT covered by the share sheet. Appearing there needs a Share
	 * Extension, which is a second native target rather than a manifest entry;
	 * the Fahrten dialog accepts the same Navigator share by paste instead.
	 */
	useEffect(() => {
		// A cold-start share must wait until stored journeys are restored. Starting
		// earlier lets hydration replace the newly tracked trip with its older list.
		if (!native || !ready) return
		const open = async (url: string): Promise<void> => {
			const sharedSearch = sharedSearchFromUrl(url)
			if (sharedSearch) {
				setOrigin(sharedSearch.origin)
				setDestination(sharedSearch.destination)
				setOutboundWindow({ kind: 'day', day: sharedSearch.isoDay })
				setReturnTrip(false)
				setEditingSearch(true)
				setTab('search')
				setStatus('Route und Reisetag \u00fcbernommen. Suche jetzt die Preise.')
				return
			}
			const link = importUrlLink(url)
			if (!link) return
			if (!sharedJourneyId(link)) {
				setTab('search')
				importLink(link)
				return
			}

			setTab('journeys')
			setJourneyImportStatus('')
			setJourneyImportError(null)
			try {
				const connection = await lookupApi.journeyFromShare(link, optionsRef.current)
				if (!connection) {
					setJourneyImportError('Die geteilte Verbindung konnte nicht gefunden werden.')
					return
				}
				startTracking(connection)
				setJourneyImportStatus('Fahrt aus dem DB Navigator \u00fcbernommen.')
			} catch {
				setJourneyImportError('Die geteilte Verbindung konnte nicht geladen werden.')
			}
		}
		void CapacitorApp.getLaunchUrl().then(launch => { if (launch?.url) void open(launch.url) })
		const handle = CapacitorApp.addListener('appUrlOpen', ({ url }) => { void open(url) })
		return () => { void handle.then(one => one.remove()) }
	}, [importLink, lookupApi, ready, startTracking])

	/** Which way round a leg runs, once a search has fixed the route. */
	const legRoute = useCallback((which: Leg): { origin: Station, destination: Station } | null => {
		if (!searched) return null
		return which === 'inbound'
			? { origin: searched.destination, destination: searched.origin }
			: { origin: searched.origin, destination: searched.destination }
	}, [searched])

	const addWatch = useCallback(async (which: Leg, threshold: number) => {
		if (!searched) return
		if (!Number.isFinite(threshold) || threshold <= 0) {
			setError('Bitte ein Preislimit gr\u00f6\u00dfer als 0 angeben.')
			return
		}
		if (permission === 'prompt') setPermission(await requestNotificationPermission())

		// A window that does not start tomorrow is watched as its OWN days rather
		// than as "the next N days from today": counting forward from today would
		// quietly pull in the days BEFORE the range the user actually searched,
		// spend requests on them and alert on a day they never looked at.
		const rolling = addDays(todayInBerlin(), 1)
		const watchFor = (span: GridSpan): Watch => {
			const route = legRoute(which) as { origin: Station, destination: Station }
			const weekdays = comparison.weekdays[which]
			const dates = span.from > rolling || weekdays.length !== 7 || span.until !== searched[which]?.span.until
				? daysInRange(span.from, span.until).filter(day => weekdays.includes(weekdayIndex(day))) : undefined
			return {
				id: newId(),
				origin: route.origin,
				destination: route.destination,
				options: searched.options,
				filters: watchableFilters(filters),
				threshold,
				days: dates ? dates.length : spanDays(span),
				dates,
				createdAt: Date.now(),
				...emptyWatchState(),
			}
		}

		const base = which === 'inbound' ? searched.inbound?.span : searched.outbound.span
		const span = base && comparison.ranges[which] ? { ...base, ...comparison.ranges[which] } : base
		if (!span) return
		if (!daysInRange(span.from, span.until).some(day => comparison.weekdays[which].includes(weekdayIndex(day)))) return
		await persistWatches([...watches, watchFor(span)])
		setStatus(which === 'inbound' ? 'R\u00fcckfahrt wird beobachtet.' : 'Hinfahrt wird beobachtet.')
	}, [searched, filters, watches, persistWatches, permission, legRoute, comparison.ranges, comparison.weekdays])

	/**
	 * A watch on ONE travel day per direction. The overview can hand in its
	 * explicit limit; the connection list keeps its existing no-limit shortcut.
	 */
	const watchDays = useCallback(async (
		days: Array<{ leg: Leg, isoDay: string, threshold?: number }>,
	) => {
		if (!searched || days.length === 0) return
		if (permission === 'prompt') setPermission(await requestNotificationPermission())

		const added: Watch[] = days.map(({ leg: which, isoDay, threshold }) => {
			const route = legRoute(which) as { origin: Station, destination: Station }
			return {
				id: newId(),
				origin: route.origin,
				destination: route.destination,
				options: searched.options,
				filters: watchableFilters(filters),
				threshold: threshold ?? null,
				days: 1,
				dates: [isoDay],
				createdAt: Date.now(),
				...emptyWatchState(),
			}
		})

		for (const watch of added) sessionWatchIds.current.add(watch.id)
		const checkedToday = await persistAddedWatches(added)
		if (checkedToday) {
			setStatus(days.length === 1
				? `${shortDate(days[0].isoDay)} wird beobachtet und wurde sofort gepr\u00fcft.`
				: `${days.map(day => shortDate(day.isoDay)).join(' und ')} werden beobachtet; heute wurde sofort gepr\u00fcft.`)
			return
		}
		setStatus(days.length === 1
			? `${shortDate(days[0].isoDay)} wird beobachtet.`
			: `${days.map(day => shortDate(day.isoDay)).join(' und ')} werden beobachtet.`)
	}, [searched, filters, permission, legRoute, persistAddedWatches])

	/** The switch's own undo: only an alarm it laid in this session, on this day. */
	const unwatchDay = useCallback(async (day: { leg: Leg, isoDay: string }) => {
		if (!searched) return
		const from = day.leg === 'inbound' ? searched.destination.id : searched.origin.id
		const to = day.leg === 'inbound' ? searched.origin.id : searched.destination.id
		const removed = watchesRef.current.filter(watch =>
			sessionWatchIds.current.has(watch.id) &&
			watch.origin.id === from && watch.destination.id === to &&
			watch.dates?.length === 1 && watch.dates[0] === day.isoDay)
		if (removed.length === 0) return
		for (const watch of removed) sessionWatchIds.current.delete(watch.id)
		await persistWatches(watchesRef.current.filter(watch => !removed.includes(watch)))
		setStatus(`${shortDate(day.isoDay)} wird nicht mehr beobachtet.`)
	}, [searched, persistWatches])

	/**
	 * The test button: ask, run, and say what happened.
	 *
	 * It used to dispatch and answer "gestartet", which is not a result - the run
	 * takes place in another JS engine and writes to a store the WebView cannot
	 * read, so nothing on screen changed and nothing said whether it worked.
	 */
	const runBackgroundTest = useCallback(async () => {
		setChecking(true)
		setError(null)
		setStatus('')
		setRunReport(null)
		try {
			// Android 13+ needs the runtime permission, or the runner's notification
			// is dropped silently - and silently is exactly how this used to fail.
			let granted = permission
			if (granted === 'prompt') {
				granted = await requestNotificationPermission()
				setPermission(granted)
			}
			if (granted === 'denied') {
				setRunReport({
					kind: 'warn',
					text: 'Benachrichtigungen blockiert; Preispr\u00fcfung l\u00e4uft weiter.',
				})
			}

			const summary = await triggerBackgroundCheck()
			await reloadFromRunner()

			if (granted === 'denied') return
			if (!summary) {
				// A foreground dispatch is documented as possibly never resolving.
				// The run itself carried on, so the honest answer names what was
				// reloaded rather than claiming a count nobody measured.
				setRunReport({ kind: 'warn', text: 'Pr\u00fcfung ohne Antwort; Preise neu geladen.' })
				return
			}
			if (summary.failed) {
				setRunReport({ kind: 'warn', text: PRICE_CHECK_FAILED })
				return
			}
			if (summary.skipped === 'empty') {
				setRunReport({ kind: 'warn', text: 'Kein aktiver Preisalarm vorhanden.' })
				return
			}
			const found = summary.low === null ? '' : ` G\u00fcnstigster Preis: ${formatEuro(summary.low)} \u20ac.`
			setRunReport({
				kind: 'ok',
				text: summary.alerts > 0
					? `${summary.watches} ${summary.watches === 1 ? 'Preisalarm' : 'Preisalarme'} gepr\u00fcft, ${summary.alerts} ${summary.alerts === 1 ? 'Benachrichtigung' : 'Benachrichtigungen'} gesendet.${found}`
					: `${summary.watches} ${summary.watches === 1 ? 'Preisalarm' : 'Preisalarme'} gepr\u00fcft, nichts Neues.${found}`,
			})
		} catch (caught) {
			setError(userErrorMessage(caught))
		} finally {
			setChecking(false)
		}
	}, [permission, reloadFromRunner])

	const checkNow = useCallback(async () => {
		if (watches.length === 0) return
		setChecking(true)
		setError(null)
		setStatus('')
		setRunReport(null)
		try {
			if (native) {
				const summary = await triggerBackgroundCheck()
				await reloadFromRunner()
				if (!summary) {
					setError('Pr\u00fcfung ohne Antwort; Preise neu geladen.')
					return
				}
				if (summary.failed) {
					setError(PRICE_CHECK_FAILED)
					return
				}
				if (summary.skipped === 'empty') {
					setStatus('Kein aktiver Preisalarm vorhanden.')
					return
				}
				setStatus(summary.alerts > 0
					? `${summary.alerts} ${summary.alerts === 1 ? 'neue Meldung' : 'neue Meldungen'}.`
					: 'Aktuell nichts Neues.')
				return
			}
			const api = createDbApi({ transport, retries: 0, onBlocked })
			const result = await checkWatches(api, watches, { pool: foregroundPool() })
			await showAlerts(result.alerts, stateRef.current.settings.language)
			watchesRef.current = result.watches
			setWatches(result.watches)
			if (result.failedDays > 0) {
				setError(PRICE_CHECK_FAILED)
				return
			}
			if (result.checkedDays === 0) {
				setStatus('Kein aktiver Preisalarm vorhanden.')
				return
			}
			setStatus(result.alerts.length
				? `${result.alerts.length} ${result.alerts.length === 1 ? 'neue Meldung' : 'neue Meldungen'}.`
				: 'Aktuell nichts Neues.')
		} catch (caught) {
			setError(userErrorMessage(caught))
		} finally {
			setChecking(false)
		}
	}, [native, onBlocked, reloadFromRunner, transport, watches])

	const pickRoute = useCallback((route: RouteEntry) => {
		setOrigin(route.origin)
		setDestination(route.destination)
		if (!route.lastSearch) return

		const today = todayInBerlin()
		const outbound = clampWindow(route.lastSearch.outbound, today, horizon)
		setOutboundWindow(outbound)
		if (route.lastSearch.inbound === null) {
			setReturnTrip(false)
			return
		}
		setReturnTrip(true)
		setInboundWindow(clampReturnWindow(
			outbound,
			clampWindow(route.lastSearch.inbound, today, horizon),
		))
	}, [horizon])

	const stale = searched !== null && !sameOptions(searched.options, options)
	const showResults = searched !== null && !editingSearch && !scanning && !stale
	// A filter cannot be applied to a day restored from the stored summary - the
	// summary kept no connections to filter on. Rather than blanking those days,
	// the grid keeps their unfiltered price and says which ones they are.
	const unfilterable = hasActiveFilters(filters)
		? [...outbound.cells, ...(searched?.inbound ? inbound.cells : [])]
			.filter(cell => cell.fromCache && typeof cell.price === 'number').length
		: 0
	const canWatch = showResults && (
		completeComparisonCells(comparisonCells.outbound).length > 0 ||
		Object.keys(comparisonFares.outbound).length > 0
	)

	// Every completed step starts at the top of the flow - its own head names
	// direction, route and date (2026-09-05 audit, 1b) - so a step change
	// scrolls there rather than leaving the traveller mid-list.
	useEffect(() => {
		const changed = previousFlowStepRef.current !== flowStep
		previousFlowStepRef.current = flowStep
		if (!changed || !showResults) return
		flowSectionRef.current?.scrollIntoView?.({ behavior: 'auto', block: 'start' })
	}, [flowStep, showResults])

	/**
	 * The rail over the whole Suche tab. Fixed dates omit the Tag question the
	 * form already answered; flexible searches retain all four stages.
	 *
	 * The rail maps onto the flow's finer steps - a round trip walks Tag and Zug
	 * once per direction - so the mapping lives here, beside the two states it
	 * bridges: the collapsed form and the flow step the app owns for Android's
	 * hardware Back.
	 */
	/*
	 * A range becomes a live calendar while it scans. A fixed date keeps the
	 * populated editor as the stable context until its trains are ready; moving
	 * to a summary plus empty Zug step made the page look cleared mid-action.
	 */
	const fixedDayScan = scanning && searched?.outbound.day !== undefined &&
		(searched.inbound === null || searched.inbound.day !== undefined)
	const scanView = scanning && searched !== null && !fixedDayScan
	const scanWindow = progress?.leg === 'inbound'
		? searched?.inbound?.window
		: searched?.outbound.window
	const scanShowsCalendar = scanView && scanWindow?.kind === 'range'
	const formOpen = !scanView && (editingSearch || scanning || stale || !searched)
	const resultsAvailable = searched !== null && !scanning && !stale
	const flowStepList = useMemo(() => flowStepsOf(
		Math.max(1, searched?.inbound ? 2 : 1),
		[
			searched?.outbound.day !== undefined,
			searched?.inbound?.day !== undefined,
		],
	), [searched?.inbound, searched?.outbound.day])
	const flowRef = flowStepList[Math.min(flowStep, flowStepList.length - 1)]
	const railStage: TripStage = formOpen || !resultsAvailable ? 0 : stageOfStep(flowRef)
	const railReachable: TripStage = resultsAvailable ? stageOfStep(flowRef) : 0
	const railShowsDay = formOpen
		? outboundWindow.kind !== 'day' || (returnTrip && inboundWindow.kind !== 'day')
		: flowStepList.some(ref => ref.kind === 'day')
	const railGo = useCallback((target: TripStage): void => {
		if (target === 0) {
			setEditingSearch(true)
			return
		}
		setEditingSearch(false)
		if (target === 3) {
			setFlowStep(flowStepList.length - 1)
			return
		}
		const kind = target === 1 ? 'day' : 'zug'
		const sameLeg = flowStepList.findIndex(ref => ref.kind === kind && ref.legIndex === flowRef.legIndex)
		const anyLeg = flowStepList.findIndex(ref => ref.kind === kind)
		setFlowStep(sameLeg >= 0 ? sameLeg : Math.max(0, anyLeg))
	}, [flowRef, flowStepList])

	/** Today is available through the remaining-connections path. */
	const earliestDay = todayInBerlin()

	// A selection made before DB's sales window was known has to come down with
	// it, or the date fields read one thing while the next search asks another.
	useEffect(() => {
		setOutboundWindow(current => clampWindow(current, earliestDay, horizon))
		setInboundWindow(current => clampWindow(current, earliestDay, horizon))
	}, [earliestDay, horizon])

	// Whatever moved the outbound leg - the user, the clamp above, a pasted link -
	// the return can never end up before it.
	useEffect(() => {
		setInboundWindow(current => clampReturnWindow(outboundWindow, current))
	}, [outboundWindow])

	/**
	 * The named travel day of a leg, once any active provider has a price.
	 *
	 * Read off `searched` rather than the live control, so changing the dates
	 * after a search does not swap the offer under a grid that still belongs to
	 * the previous one.
	 */
	const namedDays = useMemo(() => {
		const found: Array<{ leg: Leg, cell: CalendarCell }> = []
		const pick = (which: Leg, day: string | undefined, cells: CalendarCell[]): void => {
			if (!day) return
			const cell = cells.find(item => item.isoDay === day)
			const price = day ? shownOperatorFares[which][day]?.price ?? cell?.price : null
			if (cell && typeof price === 'number') found.push({ leg: which, cell })
		}
		pick('outbound', searched?.outbound.day, outbound.cells)
		if (searched?.inbound) pick('inbound', searched.inbound.day, inbound.cells)
		return found
	}, [searched, outbound.cells, inbound.cells, shownOperatorFares])

	/** This search came from named travel days rather than from a range. */
	const namedSearch = searched?.outbound.day !== undefined

	/**
	 * The threshold form belongs to the flexible search and to nothing else.
	 *
	 * Gated on the SEARCH, not on whether a day card happens to be showing: a
	 * fixed-date search would otherwise store all seven context days as a rolling
	 * watch - six extra days of requests on every background run, for a person
	 * who asked about one date.
	 */
	const offerThreshold = canWatch && !namedSearch

	// The 2026-08 design says at creation time that filters ride along. Said
	// honestly: `watchableFilters` cannot carry the two score filters into the
	// runner, so a search using them gets the qualified sentence.
	const watchFilterNote = hasActiveFilters(filters) || filters.hiddenOperators.length > 0
		? (filters.minPunctualPercent !== null || filters.minScore !== null
			? 'Aktive Filter gelten auch im Hintergrund \u2013 au\u00dfer P\u00fcnktlichkeit und Zuverl\u00e4ssigkeit.'
			: 'Aktive Filter gelten auch im Hintergrund.')
		: null

	/**
	 * Days that already have a watch of their OWN, per direction.
	 *
	 * Only single-day watches count. A range watch also covers the day, but it
	 * answers a different question - a threshold across a rotating slice, rather
	 * than "tell me whenever THIS day gets cheaper" - so it must not block the
	 * day watch the user came here for.
	 */
	const watchedIsoDays = useMemo(() => {
		const byLeg: Record<Leg, Set<string>> = { outbound: new Set(), inbound: new Set() }
		if (!searched) return byLeg
		const routes: Array<[Leg, string, string]> = [
			['outbound', searched.origin.id, searched.destination.id],
			['inbound', searched.destination.id, searched.origin.id],
		]
		for (const [which, from, to] of routes) {
			for (const watch of watches) {
				if (watch.origin.id !== from || watch.destination.id !== to) continue
				if (watch.dates?.length === 1) byLeg[which].add(watch.dates[0])
			}
		}
		return byLeg
	}, [watches, searched])

	/** The outbound leg's spread, which the price limit is anchored on. */
	const outboundStats = useMemo(() => priceStats(completeComparisonCells(cellsWithOperatorFares(
		comparisonCells.outbound, comparisonFares.outbound,
	))), [comparisonCells.outbound, comparisonFares.outbound])
	const inboundStats = useMemo(() => priceStats(completeComparisonCells(cellsWithOperatorFares(
		comparisonCells.inbound, comparisonFares.inbound,
	))), [comparisonCells.inbound, comparisonFares.inbound])

	/**
	 * The named days worth offering a watch for.
	 *
	 * This card is the only place a round trip's two named days can be watched in
	 * ONE tap. The connection list carries the same offer per day, so it withholds
	 * it for a named day - two identical buttons a screen apart is not twice the
	 * affordance, it is a question about whether they differ.
	 */
	const offerNamedDays = useMemo((): WatchDay[] => {
		if (!searched) return []
		return namedDays.map(({ leg, cell }) => ({
			leg,
			isoDay: cell.isoDay,
			price: shownOperatorFares[leg][cell.isoDay]?.price ?? cell.price ?? null,
			from: leg === 'inbound' ? searched.destination.name : searched.origin.name,
			to: leg === 'inbound' ? searched.origin.name : searched.destination.name,
			watched: watchedIsoDays[leg].has(cell.isoDay),
		}))
	}, [namedDays, watchedIsoDays, searched, shownOperatorFares])

	/**
	 * The legs the flow walks through, in travel order.
	 *
	 * Built from `searched` rather than from the live controls, so changing a date
	 * after a search cannot re-label a grid that still belongs to the previous
	 * one.
	 */
	const flowLegs = useMemo((): FlowLeg[] => {
		if (!searched) return []
		/*
		 * The second station enters each leg as the SAME pair with it swapped in
		 * for the one the search named - outbound arrives there, the return
		 * starts there, because a round trip is one pair reversed. That is why
		 * one field in the form covers both directions.
		 */
		const alt = searched.altDestination
		const built: FlowLeg[] = [{
			key: 'outbound',
			origin: searched.origin,
			destination: searched.destination,
			...(alt ? { alternative: { origin: searched.origin, destination: alt } } : {}),
			cells: comparisonCells.outbound,
			range: comparison.ranges.outbound,
			weekdays: comparison.weekdays.outbound,
			messages: outbound.messages,
			...(searched.outbound.day ? { namedDay: searched.outbound.day } : {}),
			watchedDays: watchedIsoDays.outbound,
			operatorFares: comparisonFares.outbound,
		}]
		if (searched.inbound) {
			built.push({
				key: 'inbound',
				origin: searched.destination,
				destination: searched.origin,
				...(alt ? { alternative: { origin: alt, destination: searched.origin } } : {}),
				cells: comparisonCells.inbound,
				range: comparison.ranges.inbound,
				weekdays: comparison.weekdays.inbound,
				messages: inbound.messages,
				...(searched.inbound.day ? { namedDay: searched.inbound.day } : {}),
				watchedDays: watchedIsoDays.inbound,
				operatorFares: comparisonFares.inbound,
			})
		}
		return built
	}, [searched, outbound.messages, inbound.messages, watchedIsoDays, comparisonCells, comparisonFares, comparison.ranges, comparison.weekdays])
	const changeMode = useCallback((kind: SearchWindow['kind']) => {
		// Always the one-week opening: the range is extended in the date fields.
		const nextOut = switchWindowKind(outboundWindow, kind, DEFAULT_WEEKS, horizon)
		setOutboundWindow(nextOut)
		setInboundWindow(current =>
			clampReturnWindow(nextOut, switchWindowKind(current, kind, DEFAULT_WEEKS, horizon)))
	}, [outboundWindow, horizon])

	const toggleReturnTrip = useCallback((on: boolean) => {
		setReturnTrip(on)
		// Ticked fresh, the return leg opens a week out rather than on whatever it
		// was left at - which after a mode switch could be the outbound day itself,
		// and a same-day return is nobody's default.
		if (on) setInboundWindow(defaultReturnWindow(outboundWindow, horizon))
	}, [outboundWindow, horizon])

	return (
		<AppLanguageProvider locale={state.settings.language}>
		<VouchersContext.Provider value={state.settings.defaults.vouchers}>
		<div className="page">
			{guide !== null && (
				<GuideSheet
					{...(guide ? { anchor: guide } : {})}
					onClose={() => setGuide(null)}
				/>
			)}

			{tour && (
				<Onboarding
					background={background}
					permission={permission}
					onRequestPermission={async () => {
						const nextPermission = await requestNotificationPermission()
						setPermission(nextPermission)
						return nextPermission
					}}
					onOpenSettings={openBackgroundSettings}
					onDone={completeTour}
				/>
			)}

			{campaignOpen && visibleCampaignPhase === 'active' && (
				<ChristmasCampaign
					returnFocusTo={campaignTriggerRef.current}
					onClose={closeCampaign}
					onHidePermanently={hideCampaignPermanently}
				/>
			)}

			<ConfirmationDialog
				open={confirmHideCampaign}
				platform={platform === 'ios' || platform === 'android' ? platform : undefined}
				title="Weihnachtsaktion ausblenden?"
				description="Der Hinweis im Kopfbereich und im Profil wird dauerhaft ausgeblendet."
				confirmLabel="Dauerhaft ausblenden"
				onClose={closeHideCampaign}
				onConfirm={hideCampaignPermanently}
			/>

			{/*
			  * One row, and the slogan rather than the old two-sentence tagline.
			  *
			  * The masthead sits above the search on every visit and was spending
			  * three lines to say what the screen underneath demonstrates in one
			  * scroll. It is the same trade the site makes: the wordmark carries
			  * the name, the slogan carries the positioning, and neither explains
			  * the product.
			  *
			  * The theme toggle left with it. It lived here because the masthead
			  * had a spare corner, not because changing themes belongs on the
			  * search screen - and it was already in Einstellungen, so this row
			  * held the second copy of a control nobody touches twice.
			  */}
			<SeasonalMasthead
				inactive={Boolean(tour)}
				covered={campaignOpen || confirmHideCampaign}
				phase={visibleCampaignPhase}
				onOpenCampaign={visibleCampaignPhase === 'active' ? openCampaign : undefined}
				onRequestHide={visibleCampaignPhase !== 'normal' ? requestHideCampaign : undefined}
			>
				{/*
				  * Two cuts of the mark: its train is near-black and vanishes on
				  * the dark theme, so the dark one repaints it in the theme's ink
				  * and leaves the green ring alone. Decorative - the h1 beside it
				  * is the name a screen reader should read.
				  */}
				<h1 className="wordmark">
					<img className="wordmark-mark" src={markLight} alt="" aria-hidden="true" />
					<img className="wordmark-mark is-dark" src={markDark} alt="" aria-hidden="true" />
					Bahnsparer
				</h1>
				<p className="tagline">{'Spart dir Zeit und Geld.'}</p>
			</SeasonalMasthead>

			<main
				id="hauptinhalt"
				tabIndex={-1}
				aria-hidden={tour || campaignOpen || confirmHideCampaign || undefined}
				{...(tour || campaignOpen || confirmHideCampaign ? { inert: true } : {})}
			>
			{/*
			  * Hidden, not unmounted. TripFlow keeps the chosen days and trains
			  * in local state, and Beobachten used to throw that away the moment
			  * the Preise tab replaced this tree. Coming back then re-derived the
			  * cheapest defaults - the trains the traveller had just booked were
			  * gone. `inert` keeps the hidden tab out of the tab order.
			  */}
			<div
				hidden={tab !== 'search'}
				aria-hidden={tab !== 'search' || undefined}
				{...(tab !== 'search' ? { inert: true } : {})}
			>
				<>
					<TripSteps
						stage={railStage}
						reachable={railReachable}
						showDay={railShowsDay}
						onStage={railGo}
					/>

					{formOpen
						? <SearchForm
						api={lookupApi}
						vendoApi={vendoApi}
						origin={origin}
						destination={destination}
						altDestination={altDestination}
						options={options}
						filters={filters}
						defaultOptions={optionsFromSettings(state.settings)}
						defaultFilters={state.settings.defaults.filters}
						operators={operators}
						compareFirstClass={compareFirstClass}
						outbound={outboundWindow}
						inbound={inboundWindow}
						returnTrip={returnTrip}
						scanning={scanning}
						progress={progress}
						stale={stale}
						routes={state.routes}
						onOrigin={setOrigin}
						onDestination={setDestination}
						onAltDestination={setAltDestination}
						onSwap={() => {
							setOrigin(destination)
							setDestination(origin)
							// The second station is paired with the DESTINATION, so a swap
							// leaves it on the wrong end of the journey - Buerstadt is a
							// second Bensheim, never a second Muenchen. Dropped rather than
							// carried, because carrying it would search a route nobody asked
							// for.
							setAltDestination(null)
						}}
						onOptions={setOptions}
						onFilters={setFilters}
						onCompareFirstClass={setCompareFirstClass}
						onOutbound={setOutboundWindow}
						onInbound={setInboundWindow}
						onMode={changeMode}
						onReturnTrip={toggleReturnTrip}
						onSubmit={resolved => void search(resolved)}
						onPickRoute={pickRoute}
						onTogglePin={id => setState(previous => ({ ...previous, routes: togglePinned(previous.routes, id) }))}
						onRemoveRecent={ids => setState(previous => ({ ...previous, routes: removeRecentRoutes(previous.routes, ids) }))}
						onRestoreRecent={routes => setState(previous => ({ ...previous, routes: restoreRecentRoutes(previous.routes, routes) }))}
						earliestDay={earliestDay}
						latestDay={horizon}
						/>
						// Nothing stands over the scan: its own view carries the Tag head
						// (T3), and once the flow shows, each step names direction, route
						// and date itself (2026-09-05 audit, 1b/9b; Pixel, 2026-09-08).
							: null}

					{scanView && searched && (
						<div className={`scan-view${scanShowsCalendar ? '' : ' is-fixed-day'}`}>
							{/* The same head the Tag step shows once the days are in (T3), so
							    the page keeps its shape from the first request on. */}
							{(
								<DayHead
									origin={progress?.leg === 'inbound' ? searched.destination.name : searched.origin.name}
									destination={progress?.leg === 'inbound' ? searched.origin.name : searched.destination.name}
									direction={searched.returnTrip ? (progress?.leg === 'inbound' ? 'R\u00fcckfahrt' : 'Hinfahrt') : null}
									span={scanWindow ? windowLabel(scanWindow) : null}
									options={searched.options}
									alternative={progress?.leg !== 'inbound' ? (searched.altDestination?.name ?? null) : null}
								/>
							)}
							{(progress || !scanShowsCalendar) && (
								<ScanProgress
									progress={progress ?? { leg: 'outbound', done: 0, total: 1 }}
									returnTrip={searched.returnTrip}
									fixedDay={!scanShowsCalendar}
									// The running best so far, so two seconds in the traveller
									// knows whether waiting pays (2026-09-05 audit, S2).
									cheapest={scanShowsCalendar
										? cheapestOf(progress?.leg === 'inbound' ? inbound.cells : outbound.cells)
										: null}
								/>
							)}
							{scanShowsCalendar && (searched.dayView === 'list' ? <FareDayList
								cells={progress?.leg === 'inbound' ? inbound.cells : outbound.cells}
								readOnly onOpenDay={() => undefined}
							/> : <FareGrid
								cells={progress?.leg === 'inbound' ? inbound.cells : outbound.cells}
								visibleFrom={progress?.leg === 'inbound' ? searched.inbound?.span.from : searched.outbound.span.from}
								visibleUntil={progress?.leg === 'inbound' ? searched.inbound?.span.until : searched.outbound.span.until}
								{...(searched.outbound.day && progress?.leg !== 'inbound' ? { markDay: searched.outbound.day } : {})}
								{...(searched.inbound?.day && progress?.leg === 'inbound' ? { markDay: searched.inbound.day } : {})}
								caption={null}
								readOnly
								onOpenDay={() => undefined}
							/>)}
						</div>
					)}

					{stale && (
						<p className="notice">
							<InfoIcon /> Die Optionen haben sich ge&auml;ndert. Lade die Preise neu,
							bevor du eine Verbindung ausw&auml;hlst.
						</p>
					)}
					{unfilterable > 0 && (
						<p className="notice">
							<InfoIcon /> {unfilterable} {unfilterable === 1 ? 'Tag stammt' : 'Tage stammen'} aus
							dem Zwischenspeicher und {unfilterable === 1 ? 'zeigt' : 'zeigen'} den
							ungefilterten Preis. Tippe oben auf {'\u201e'}1 Suche{'\u201c'} und starte
							die Suche neu, um den Filter auch darauf anzuwenden.
						</p>
					)}
					{status && <p className="summary-line" aria-live="polite">{status}</p>}
					{error && <p className="error" role="alert">{error}</p>}

					{/*
					  * Every search walks the same steps, ending where it is booked: a
					  * day and a train per direction, then the trip itself. Everything
					  * on one screen was correct and unreadable - two calendars and a
					  * pair list all showing dates, with nothing saying which date
					  * belonged to which direction - and the connection list opened
					  * below all of it, a second tap after the day was already chosen.
					  */}
					{showResults && flowLegs.length > 0 && (
						<TripFlow
							sectionRef={flowSectionRef}
							onTrackJourney={startTracking}
							onUntrackJourney={stopTracking}
							onTrackedFare={setTrackedFare}
							// The recorded journey's own first departure - the same value
							// `trackingKey` derives from a connection, so the two sides agree
							// even when the connection opens with a Fussweg.
							trackedKeys={journeys.map(one => one.legs[0]?.departure ?? '')}
							// Remounted per search, so the chosen days and trains cannot
							// outlive the grid they were picked from.
							key={searched.id}
							initialDayView={searched.dayView}
							onDayWeekdays={comparison.setWeekdays}
							onLoadDays={comparison.load}
							dayLoadStatus={comparison.status}
							dayLoadBusy={comparison.busy}
							dayHorizon={horizon}
							legs={flowLegs}
							api={lookupApi}
							vendoApi={vendoApi}
							operators={operators}
							reservationRegistry={enabledReservationRegistry}
							sellerRegistry={enabledSellerRegistry}
							options={searched.options}
							// The live setting, not the value frozen into `searched`: the
							// comparison adds one per-day request when a day is opened, so
							// a Profil change reaches the next opened day without
							// invalidating the scan the way a real option would.
							compareFirstClass={compareFirstClass}
							filters={filters}
							onFilters={setFilters}
							sort={sort}
							onSort={setSort}
							onEditSearch={() => setEditingSearch(true)}
							ownsDeutschlandTicket={state.settings.ownsDeutschlandTicket}
							step={flowStep}
							onStep={setFlowStep}
							reviewMilestoneId={searched.id}
							onReviewMilestone={recordReviewMilestone}
							onUnwatchDay={(leg, isoDay) => unwatchDay({ leg, isoDay })}
							onWatchDay={(leg, isoDay, threshold) => watchDays([{
								leg, isoDay, ...(threshold !== undefined ? { threshold } : {}),
							}])}
							watchFilterNote={watchFilterNote}
							native={native}
							watchOffer={canWatch && offerNamedDays.length > 0
								? (
									<NamedDayWatch
										days={offerNamedDays}
										filterNote={watchFilterNote}
										native={native}
										onWatch={(day, threshold) => watchDays([{
											leg: day.leg,
											isoDay: day.isoDay,
											threshold,
										}])}
										onUnwatch={unwatchDay}
									/>
								)
								: offerThreshold && searched
									? (
										<ThresholdWatch
											filterNote={watchFilterNote}
											native={native}
											routes={flowLegs.map(leg => {
												const span = comparison.ranges[leg.key]
												return {
													leg: leg.key,
													from: leg.origin.name,
													to: leg.destination.name,
													stats: leg.key === 'inbound' ? inboundStats : outboundStats,
													window: { from: span?.from ?? '', to: span?.until ?? '' },
													// The same rule `addWatch` applies when it stores the watch.
													dated: span !== undefined && (span.from > addDays(todayInBerlin(), 1) ||
														comparison.weekdays[leg.key].length !== 7 || span.until !== searched[leg.key]?.span.until),
												}
											})}
											onWatch={addWatch}
										/>
									)
									: null}
						/>
					)}
				</>
			</div>

			{tab === 'alerts' && (
				<section className="hub" aria-labelledby="alerts-title">
					<div className="hub-heading">
						<h2 id="alerts-title">Preisalarme</h2>
						<AddWatchForm
							api={lookupApi}
							vendoApi={vendoApi}
							options={options}
							filters={filters}
							earliestDay={earliestDay}
							latestDay={horizon}
							newId={newId}
							onCreate={next => {
								void (async () => {
									if (permission === 'prompt') setPermission(await requestNotificationPermission())
									const checkedToday = await persistAddedWatches(next)
									setStatus(next.length === 1
										? checkedToday
											? 'Strecke wird beobachtet und wurde sofort gepr\u00fcft.'
											: 'Strecke wird beobachtet.'
										: checkedToday
											? 'Beide Richtungen werden beobachtet; heute wurde sofort gepr\u00fcft.'
											: 'Beide Richtungen werden beobachtet.')
									queueReview()
								})()
							}}
						/>
					</div>
					{permission === 'denied' && (
						<p className="notice is-warn">
							<AlertIcon /> Benachrichtigungen sind deaktiviert. Preisalarme erscheinen
							dann nur in der App.
						</p>
					)}
					<WatchList
						operators={operators}
						watches={watches}
						busy={checking}
						native={native}
						today={todayInBerlin()}
						ownsDeutschlandTicket={state.settings.ownsDeutschlandTicket}
						focus={focus}
						runReport={runReport}
						onSearch={() => { setStatus(''); setError(null); setTab('search') }}
						onCheckNow={() => void checkNow()}
						onBackgroundTest={() => void runBackgroundTest()}
						onClone={id => void cloneWatch(id)}
						onRemove={id => void persistWatches(watches.filter(watch => watch.id !== id))}
						onPatch={(id, part) =>
							void persistWatches(watches.map(watch => (watch.id === id ? { ...watch, ...part } : watch)))}
					/>
					{status && <p className="summary-line" aria-live="polite">{status}</p>}
					{error && <p className="error" role="alert">{error}</p>}
				</section>
			)}

			{tab === 'journeys' && (
				<section className="hub" aria-labelledby="journeys-title">
					<div className="hub-heading">
						<h2 id="journeys-title">Fahrten</h2>
						<AddJourneyForm
							api={lookupApi}
							vendoApi={vendoApi}
							options={options}
							earliestDay={earliestDay}
							latestDay={horizon}
							dbImport={native && dbAccount
								? {
									status: dbStatus,
									existing: journeys,
									prepare: prepareDbImport,
									onCommit: commitDbImport,
									onOpenProfile: () => { setStatus(''); setError(null); setTab('profil') },
								}
								: undefined}
							onTrack={startTracking}
						/>
					</div>
					{journeyImportStatus && <p className="summary-line" aria-live="polite">{journeyImportStatus}</p>}
					{journeyImportError && <p className="error" role="alert">{journeyImportError}</p>}
					<JourneyList
						journeys={visibleJourneys}
						watches={watches}
						now={Date.now()}
						overview={<JourneyOverview journeys={visibleJourneys} now={Date.now()} watches={watches} />}
						liveJourneyId={activeJourney?.id ?? null}
						focusJourneyId={journeyFocusId}
						native={native}
						notificationsBlocked={native && permission !== 'granted'}
						liveArrivals={liveArrivals}
						onEnableNotifications={async () => {
							const next = await requestNotificationPermission()
							setPermission(next)
							return next === 'granted'
						}}
						liveView={activeJourney
							? (
								<JourneyCompanionView
									key={activeJourney.id}
									journeyId={activeJourney.id}
									legs={activeJourneyLegs}
									bookedLegs={activeJourneyBookedLegs}
									vendoApi={vendoApi}
									wagenreihungApi={wagenreihungApi}
									api={lookupApi}
									options={activeJourney.options ?? options}
									title="Live-Begleitung"
									native={native}
									reservations={activeJourney.legs.map(one => one.reservation ?? null)}
									onClose={closeCompanion}
									onRegisterBack={registerCompanionBack}
								onLiveArrival={(arrival, delayMin) => {
									const id = activeJourney.id
									setLiveArrivals(current => (
										current[id]?.arrival === arrival && current[id]?.delayMin === delayMin
											? current
											: { ...current, [id]: { arrival, delayMin } }))
								}}
									onTakeAlternative={(transferIndex, connection) => {
										const current = journeysRef.current.find(journey => journey.id === activeJourney.id)
										if (!current) return
										const updated = takeRescueConnection(current, transferIndex, connection, Date.now())
										if (!updated) return
										void persistJourneys(journeysRef.current.map(journey =>
											journey.id === updated.id ? updated : journey))
									}}
								/>
							)
							: null}
						onOpenLive={journey => setActiveJourneyId(journey.id)}
						onRefresh={refreshJourney}
						onFare={(id, fare) => {
							const fareUpdatedAt = Date.now()
							const next = journeysRef.current.map(one =>
								(one.id === id ? {
									...one,
									farePaidEur: fare,
									fareSource: 'manual' as const,
									fareUpdatedAt,
								} : one))
							void persistJourneys(next)
						}}
						onCompensation={(id, amount) => {
							const compensationUpdatedAt = Date.now()
							const next = journeysRef.current.map(one => one.id === id
								? { ...one, compensationReceivedEur: amount, compensationUpdatedAt }
								: one)
							void persistJourneys(next)
						}}
						onChooseTicketConnection={journey => setTicketJourneyId(journey.id)}
						onRemove={id => {
							// The reminder is OS state, not journey state: it would fire
							// for a journey that no longer exists.
							const removed = journeysRef.current.find(one => one.id === id)
							if (removed) void cancelJourneyArrivalAlarm(removed)
							if (ticketJourneyId === id) setTicketJourneyId(null)
							void persistJourneys(journeysRef.current.filter(one => one.id !== id))
						}}
						onSearch={() => { setStatus(''); setError(null); setTab('search') }}
					/>
					<ExistingTicketPicker
						api={lookupApi}
						journey={ticketJourney}
						options={ticketJourney?.options ?? options}
						onClose={() => setTicketJourneyId(null)}
						onConfirm={connection => {
							if (!ticketJourney) return
							const updated = replaceExistingTicketConnection(ticketJourney, connection, Date.now())
							if (!updated) return
							setTicketJourneyId(null)
							void persistJourneys(journeysRef.current.map(journey =>
								journey.id === updated.id ? updated : journey))
						}}
					/>
				</section>
			)}

			{tab === 'profil' && (
				<section className="hub profile-hub" aria-labelledby="profile-title">
					<h2 id="profile-title">Profil</h2>
					<SettingsView
						operators={OPERATOR_SETTINGS_CATALOG}
						ticketSellers={AUTOMATIC_TICKET_SELLERS}
						reservationProviders={AUTOMATIC_RESERVATION_PROVIDERS}
						settings={state.settings}
						permission={permission}
						background={background}
						now={Date.now()}
						lastCheckedAt={watches.reduce<number | null>(
							(best, watch) => (watch.lastCheckedAt !== null && (best === null || watch.lastCheckedAt > best)
								? watch.lastCheckedAt
								: best),
							null,
						)}
						backgroundTest={native
							? { run: () => void runBackgroundTest(), busy: checking, report: runReport }
							: undefined}
						sync={native ? {
							platform,
							iCloud: {
								...iCloudStatus,
								enabled: iCloudState?.enabled ?? iCloudStatus.enabled,
							},
							db: dbStatus,
							bahnBonus: { load: loadBahnBonus },
							onEnableICloud: () => { void toggleICloud() },
							onRetryICloud: () => { void retryICloud() },
							onDbLogin: () => { void loginDbAccount() },
							onDbRefresh: () => { void refreshDbJourneys() },
							onDbLogout: () => { void logoutDbAccount() },
						} : undefined}
						onChange={patchSettings}
						onRequestPermission={() => void requestNotificationPermission().then(setPermission)}
						onOpenBackgroundSettings={openBackgroundSettings}
						onReplayTour={() => { setTab('search'); setTour(true) }}
						onOpenGuide={anchor => setGuide(anchor ?? '')}
						onOpenCampaign={visibleCampaignPhase === 'active' ? openCampaign : undefined}
						onResetAll={() => { void resetAllData() }}
					/>
				</section>
			)}
			</main>

			{/*
			  * The status line and the error belong to the activity that produced
			  * them, and both tabs render the same slot - so "Hin- und Rueckfahrt
			  * geladen." followed the traveller onto Preise and sat under an
			  * empty watch list as if it described one. Clearing on the way out is
			  * the fix that works in both directions.
			  */}
			<NavBar
				tab={tab}
				watchCount={watches.length}
				journeyCount={journeys.filter(journey =>
					!isCancelledDbBooking(journey) &&
					['gebucht', 'laeuft'].includes(journeyStatus(journey, Date.now()))).length}
				accessibilityHidden={tour || campaignOpen || confirmHideCampaign}
				onChange={next => {
					setStatus('')
					setError(null)
					setActiveJourneyId(null)
					setJourneyFocusId(null)
					setTab(next)
				}}
			/>
		</div>
		</VouchersContext.Provider>
		</AppLanguageProvider>
	)
}
