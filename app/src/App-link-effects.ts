import { useEffect, type RefObject } from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import { todayInBerlin } from './lib/calendar.js'
import type { DbApi } from './lib/db-api.js'
import { travelDayCompanionJourney, type TrackJourneyDetails, type TrackedJourney } from './lib/journeys.js'
import { onNotificationTapped, resolveNotificationDestination, type NotificationDestination } from './lib/notifications.js'
import { importUrlLink, sharedJourneyId } from './lib/share-import.js'
import { sharedSearchFromUrl } from './lib/share-link.js'
import type { Connection, FareOptions, Watch } from './lib/types.js'
import type { JourneyView } from './App-journey-view.js'
import { native } from './App-platform.js'
import type { SearchState } from './App-search-state.js'
import type { AppUi } from './App-ui.js'

interface NotificationTargets {
	ui: AppUi
	view: JourneyView
	journeys: TrackedJourney[]
	openAlert: (watchId: string, isoDay: string) => void
	queueReview: () => void
}

const openJourneyDestination = (
	{ ui, view, journeys }: NotificationTargets, destination: Exclude<NotificationDestination, { kind: 'fare' | 'alerts' }>,
): void => {
	if (destination.kind === 'claim' || destination.kind === 'plan') {
		view.setJourneyFocusId(destination.journeyId)
		view.setActiveJourneyId(null)
	} else if (destination.kind === 'live') {
		view.setJourneyFocusId(null)
		view.setActiveJourneyId(destination.journeyId)
	} else {
		view.setJourneyFocusId(null)
		view.setActiveJourneyId(null)
		// A stale tap must not auto-open a different train on the travel day.
		view.setCompanionDismissedId(travelDayCompanionJourney(journeys, Date.now())?.id ?? null)
	}
	ui.setTab('journeys')
}

const openNotification = (targets: NotificationTargets, destination: NotificationDestination): void => {
	targets.view.setTicketJourneyId(null)
	if (destination.kind === 'alerts') {
		targets.ui.setTab('alerts')
		return
	}
	if (destination.kind !== 'fare') {
		openJourneyDestination(targets, destination)
		return
	}
	targets.openAlert(destination.watchId, destination.isoDay)
	// A tapped drop is the app at its best; a rise is not the moment to
	// ask for a rating (11a). Every limit lives in `requestReviewAtPeak`.
	if (destination.reason !== 'rise') {
		targets.queueReview()
	}
}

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
export const useNotificationTaps = (ready: boolean, watches: Watch[], targets: NotificationTargets): void => {
	const { journeys, openAlert, queueReview } = targets
	useEffect(() => {
		if (!ready) {
			return
		}
		let dispose: (() => void) | null = null
		let cancelled = false
		void onNotificationTapped(id => {
			openNotification(targets, resolveNotificationDestination(id, journeys, watches, todayInBerlin()))
		}).then(remove => {
			if (cancelled) {
				remove()
			} else {
				dispose = remove
			}
		})
		return () => {
			cancelled = true
			dispose?.()
		}
	}, [ready, watches, journeys, openAlert, queueReview])
}

interface SharedLinkTargets {
	ui: AppUi
	search: SearchState
	lookupApi: DbApi
	optionsRef: RefObject<FareOptions>
	importLink: (link: string) => void
	startTracking: (connection: Connection, details?: TrackJourneyDetails) => void
}

const importSharedJourney = async ({ ui, lookupApi, optionsRef, startTracking }: SharedLinkTargets, link: string) => {
	ui.setTab('journeys')
	ui.setJourneyImportStatus('')
	ui.setJourneyImportError(null)
	try {
		const connection = await lookupApi.journeyFromShare(link, optionsRef.current)
		if (!connection) {
			ui.setJourneyImportError('Die geteilte Verbindung konnte nicht gefunden werden.')
			return
		}
		startTracking(connection)
		ui.setJourneyImportStatus('Fahrt aus dem DB Navigator \u00fcbernommen.')
	} catch {
		ui.setJourneyImportError('Die geteilte Verbindung konnte nicht geladen werden.')
	}
}

const openSharedUrl = async (targets: SharedLinkTargets, url: string): Promise<void> => {
	const { ui, search } = targets
	const sharedSearch = sharedSearchFromUrl(url)
	if (sharedSearch) {
		search.setOrigin(sharedSearch.origin)
		search.setDestination(sharedSearch.destination)
		search.setOutboundWindow({ kind: 'day', day: sharedSearch.isoDay })
		search.setReturnTrip(false)
		search.setEditingSearch(true)
		ui.setTab('search')
		ui.setStatus('Route und Reisetag \u00fcbernommen. Suche jetzt die Preise.')
		return
	}
	const link = importUrlLink(url)
	if (!link) {
		return
	}
	if (sharedJourneyId(link)) {
		await importSharedJourney(targets, link)
		return
	}
	ui.setTab('search')
	targets.importLink(link)
}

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
export const useSharedLinks = (ready: boolean, targets: SharedLinkTargets): void => {
	const { importLink, lookupApi, startTracking } = targets
	useEffect(() => {
		// A cold-start share must wait until stored journeys are restored. Starting
		// earlier lets hydration replace the newly tracked trip with its older list.
		if (!native || !ready) {
			return
		}
		void CapacitorApp.getLaunchUrl().then(launch => {
			if (launch?.url) {
				void openSharedUrl(targets, launch.url)
			}
		})
		const handle = CapacitorApp.addListener('appUrlOpen', ({ url }) => {
			void openSharedUrl(targets, url)
		})
		return () => {
			void handle.then(one => one.remove())
		}
	}, [importLink, lookupApi, ready, startTracking])
}
