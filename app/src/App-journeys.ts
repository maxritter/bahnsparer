import { useMemo, useRef, type RefObject } from 'react'
import type { VendoApi } from './lib/db-vendo.js'
import { refreshTrackedJourney } from './lib/journey-refresh.js'
import {
	replaceExistingTicketConnection, takeRescueConnection, trackJourney, trackingKey,
	type TrackJourneyDetails, type TrackedJourney,
} from './lib/journeys.js'
import { cancelJourneyArrivalAlarm } from './lib/notifications.js'
import { saveJourneys } from './lib/storage.js'
import type { Connection, FareOptions } from './lib/types.js'
import type { AppStore } from './App-core.js'
import { sameRoute, travelledOptions, withRefreshedLegs } from './App-journey-records.js'

interface JourneyContext {
	store: AppStore
	runICloudSync: () => Promise<void>
	optionsRef: RefObject<FareOptions>
	vendoApi: VendoApi
	/**
	 * What the booking summary's switches created in THIS session, and may take
	 * back with the same switch (Entwurf E2, 2026-09-07). Records and alarms
	 * from before the summary opened keep their own removal under Fahrten and
	 * Preise, where their collected data is visible.
	 */
	sessionJourneyIds: RefObject<Set<string>>
}

const persistJourneys = async (context: JourneyContext, next: TrackedJourney[]): Promise<void> => {
	context.store.journeysRef.current = next
	context.store.setJourneys(next)
	await saveJourneys(next)
	void context.runICloudSync()
}

/** Writes a functional update of the list, saves it and syncs it. */
const updateJourneys = (context: JourneyContext, update: (current: TrackedJourney[]) => TrackedJourney[]): void => {
	context.store.setJourneys(current => {
		const next = update(current)
		if (next === current) {
			return current
		}
		context.store.journeysRef.current = next
		void saveJourneys(next)
		void context.runICloudSync()
		return next
	})
}

const startTracking = (context: JourneyContext, connection: Connection, details?: TrackJourneyDetails): void => {
	// `trackingKey`, not `connection.departure`: a recorded journey drops the
	// walking sections, so a connection that opens with a Fussweg has a
	// different first departure than the record made from it - and comparing
	// the two let the same trip be recorded twice, each with its own claim.
	const key = trackingKey(connection)
	if (key === null) {
		return
	}
	const travelled = travelledOptions(connection, context.optionsRef.current)
	updateJourneys(context, current => {
		if (current.some(one => one.legs[0]?.departure === key)) {
			return current
		}
		const created = trackJourney(connection, Date.now(), travelled, details)
		context.sessionJourneyIds.current.add(created.id)
		return [...current, created]
	})
}

// The summary's quiet fare question, right after tracking a priceless
// connection. Guarded on the fare still being unknown, so it can never
// overwrite an amount entered under Fahrten in the meantime.
const setTrackedFare = (context: JourneyContext, connection: Connection, fare: number): void => {
	const key = trackingKey(connection)
	if (key === null) {
		return
	}
	const fareUpdatedAt = Date.now()
	updateJourneys(context, current => current.map(one =>
		one.legs[0]?.departure === key && one.farePaidEur === null
			? { ...one, farePaidEur: fare, fareSource: 'manual' as const, fareUpdatedAt }
			: one))
}

/** The switch's own undo: only a record it made in this session, alarm included. */
const stopTracking = (context: JourneyContext, connection: Connection): void => {
	const key = trackingKey(connection)
	if (key === null) {
		return
	}
	const { journeysRef } = context.store
	const removed = journeysRef.current.filter(one =>
		one.legs[0]?.departure === key && context.sessionJourneyIds.current.has(one.id))
	if (removed.length === 0) {
		return
	}
	for (const one of removed) {
		context.sessionJourneyIds.current.delete(one.id)
		void cancelJourneyArrivalAlarm(one)
	}
	void persistJourneys(context, journeysRef.current.filter(one => !removed.includes(one)))
}

const refreshJourney = async (context: JourneyContext, journey: TrackedJourney): Promise<void> => {
	const { journeysRef } = context.store
	const current = journeysRef.current.find(one => one.id === journey.id)
	if (!current) {
		return
	}
	const refreshed = await refreshTrackedJourney(context.vendoApi, current, Date.now())
	const latest = journeysRef.current.find(one => one.id === journey.id)
	if (!latest || !sameRoute(latest, current)) {
		return
	}
	const merged = withRefreshedLegs(latest, refreshed)
	const next = journeysRef.current.map(one => one.id === merged.id ? merged : one)
	await persistJourneys(context, next)
}

/** Replaces one journey by its updated copy; false when there is none. */
const replaceJourney = (context: JourneyContext, updated: TrackedJourney | null): boolean => {
	if (!updated) {
		return false
	}
	void persistJourneys(context, context.store.journeysRef.current.map(journey =>
		journey.id === updated.id ? updated : journey))
	return true
}

const takeAlternative = (
	context: JourneyContext, journeyId: string, transferIndex: number, connection: Connection,
): void => {
	const current = context.store.journeysRef.current.find(journey => journey.id === journeyId)
	if (!current) {
		return
	}
	replaceJourney(context, takeRescueConnection(current, transferIndex, connection, Date.now()))
}

const setFare = (context: JourneyContext, id: string, fare: number | null): void => {
	const fareUpdatedAt = Date.now()
	const next = context.store.journeysRef.current.map(one =>
		(one.id === id ? {
			...one,
			farePaidEur: fare,
			fareSource: 'manual' as const,
			fareUpdatedAt,
		} : one))
	void persistJourneys(context, next)
}

const setCompensation = (context: JourneyContext, id: string, amount: number | null): void => {
	const compensationUpdatedAt = Date.now()
	const next = context.store.journeysRef.current.map(one => one.id === id
		? { ...one, compensationReceivedEur: amount, compensationUpdatedAt }
		: one)
	void persistJourneys(context, next)
}

const removeJourney = (context: JourneyContext, id: string): void => {
	// The reminder is OS state, not journey state: it would fire
	// for a journey that no longer exists.
	const removed = context.store.journeysRef.current.find(one => one.id === id)
	if (removed) {
		void cancelJourneyArrivalAlarm(removed)
	}
	void persistJourneys(context, context.store.journeysRef.current.filter(one => one.id !== id))
}

/** Every change to the tracked journeys. All actions are stable for the app's lifetime. */
export const useJourneyActions = (
	store: AppStore,
	runICloudSync: () => Promise<void>,
	optionsRef: RefObject<FareOptions>,
	vendoApi: VendoApi,
) => {
	const sessionJourneyIds = useRef<Set<string>>(new Set())
	return useMemo(() => {
		const context: JourneyContext = { store, runICloudSync, optionsRef, vendoApi, sessionJourneyIds }
		return {
			persistJourneys: (next: TrackedJourney[]) => persistJourneys(context, next),
			startTracking: (connection: Connection, details?: TrackJourneyDetails) =>
				startTracking(context, connection, details),
			setTrackedFare: (connection: Connection, fare: number) => setTrackedFare(context, connection, fare),
			stopTracking: (connection: Connection) => stopTracking(context, connection),
			refreshJourney: (journey: TrackedJourney) => refreshJourney(context, journey),
			takeAlternative: (journeyId: string, transferIndex: number, connection: Connection) =>
				takeAlternative(context, journeyId, transferIndex, connection),
			confirmTicketConnection: (journey: TrackedJourney, connection: Connection) =>
				replaceJourney(context, replaceExistingTicketConnection(journey, connection, Date.now())),
			setFare: (id: string, fare: number | null) => setFare(context, id, fare),
			setCompensation: (id: string, amount: number | null) => setCompensation(context, id, amount),
			removeJourney: (id: string) => removeJourney(context, id),
		}
	}, [store, runICloudSync, optionsRef, vendoApi])
}

export type JourneyActions = ReturnType<typeof useJourneyActions>
