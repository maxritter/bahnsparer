// Foreground notification handling.
//
// The Background Runner fires its own notifications through CapacitorNotifications
// while the app is closed. This module covers the two things the runner cannot
// do: asking for permission (which needs a UI context) and showing alerts found
// by a manual "check now".

import { Capacitor } from '@capacitor/core'
import { LocalNotifications } from '@capacitor/local-notifications'
import { resolveClaimNotification, type ClaimNotification, type TrackedJourney, type TrackedLeg } from './journeys.js'
import { resolveDelayNotification } from './journey-delay.js'
import { resolvePlanNotification } from './journey-plan-change.js'
import { negativeNotificationId } from './journeys-notification-id.js'
import { alertNotificationId, formatAlertBody, formatAlertTitle, resolveAlertNotification, type FareAlert } from './watch-check.js'
import { translateAppText, type AppLocale } from './i18n-core.js'
import type { WatchConfig } from './types.js'

export type PermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported'

/** Every other OS answer (prompt, prompt-with-rationale) still allows asking. */
const permissionState = (display: string): PermissionState => {
	if (display === 'granted') {
		return 'granted'
	}
	if (display === 'denied') {
		return 'denied'
	}
	return 'prompt'
}

export const notificationPermission = async (): Promise<PermissionState> => {
	if (!Capacitor.isNativePlatform()) {
		return 'unsupported'
	}
	const { display } = await LocalNotifications.checkPermissions()
	return permissionState(display)
}

export const requestNotificationPermission = async (): Promise<PermissionState> => {
	if (!Capacitor.isNativePlatform()) {
		return 'unsupported'
	}
	const { display } = await LocalNotifications.requestPermissions()
	return permissionState(display)
}

/**
 * Calls back when any local notification is tapped, with its stable id.
 *
 * Foreground and runner notifications share stable ids. Resolve those against
 * the loaded watches and journeys: the runner's `CapacitorNotifications`
 * bridge does not reliably carry custom payloads, so routing must work from
 * the id alone, including notifications left over from older builds.
 *
 * Returns a function that removes the listener again.
 */
export const onNotificationTapped = async (handle: (id: number) => void): Promise<() => void> => {
	if (!Capacitor.isNativePlatform()) {
		return () => {}
	}
	const listener = await LocalNotifications.addListener(
		'localNotificationActionPerformed',
		event => handle(event.notification.id),
	)
	return () => { void listener.remove() }
}

export const showAlerts = async (alerts: FareAlert[], locale: AppLocale = 'de'): Promise<void> => {
	if (alerts.length === 0 || !Capacitor.isNativePlatform()) {
		return
	}
	await LocalNotifications.schedule({
		notifications: alerts.map(alert => ({
			id: alertNotificationId(alert.watchId, alert.isoDay, alert.reason),
			title: translateAppText(locale, formatAlertTitle(alert)),
			body: translateAppText(locale, formatAlertBody(alert)),
		})),
	})
}

/** Shows claim-ready arrivals found by the foreground capture path. */
export const showClaimNotifications = async (
	notifications: ClaimNotification[],
	locale: AppLocale = 'de',
): Promise<void> => {
	if (notifications.length === 0 || !Capacitor.isNativePlatform()) {
		return
	}
	await LocalNotifications.schedule({ notifications: notifications.map(notification => ({
		...notification,
		title: translateAppText(locale, notification.title),
		body: translateAppText(locale, notification.body),
	})) })
}

/**
 * A stable, NEGATIVE notification id for one live arrival alarm. Fare alerts use
 * the non-negative range (`alertNotificationId`), so keeping these below zero
 * means the two notification streams can never overwrite each other.
 */
export const arrivalAlarmId = (zuglaufId: string, stopKey: string): number =>
	negativeNotificationId(`${zuglaufId}:${stopKey}`)

/**
 * Schedules a one-shot arrival alarm at `at`. Re-scheduling the same id moves
 * the alarm (Capacitor replaces a pending notification of the same id), which is
 * exactly what a live ETA needs as the delay grows. No-op off a native device.
 */
export const scheduleArrivalAlarm = async (
	id: number, title: string, body: string, at: Date, locale: AppLocale = 'de',
): Promise<void> => {
	if (!Capacitor.isNativePlatform()) {
		return
	}
	await LocalNotifications.schedule({ notifications: [{
		id,
		title: translateAppText(locale, title),
		body: translateAppText(locale, body),
		schedule: { at },
	}] })
}

/** Cancels a scheduled arrival alarm. Safe when none is pending. */
export const cancelArrivalAlarm = async (id: number): Promise<void> => {
	if (!Capacitor.isNativePlatform()) {
		return
	}
	await LocalNotifications.cancel({ notifications: [{ id }] })
}

/** The leg facts an arrival alarm is keyed on; `Leg` and `TrackedLeg` both carry them. */
export type ArrivalAlarmLeg = Pick<TrackedLeg, 'line' | 'departure' | 'to' | 'toExtId'>

/**
 * The arrival-alarm id of a journey's last leg, from the booked leg alone.
 *
 * ⛔ It must not depend on live data. The companion screen is unmounted on
 * every tab change and reads the armed alarm back by this id before any run
 * has resolved (`isArrivalAlarmPending`), and the journey list cancels by it
 * when the journey is removed. A new train (an adopted alternative) changes
 * the leg and so the id; a delay does not.
 */
export const arrivalAlarmIdForLeg = (leg: ArrivalAlarmLeg): number =>
	arrivalAlarmId(`${leg.line}:${leg.departure}`, leg.toExtId ?? leg.to)

export type NotificationDestination =
	| { kind: 'live', journeyId: string }
	| { kind: 'claim', journeyId: string }
	/** A plan change before the travel day: the card in Fahrten carries the hint. */
	| { kind: 'plan', journeyId: string }
	| { kind: 'fare', watchId: string, isoDay: string, reason: string }
	| { kind: 'journeys' }
	| { kind: 'alerts' }

/** Shared by Android and iOS, including notifications posted by older builds. */
export const resolveNotificationDestination = (
	id: number, journeys: TrackedJourney[], watches: WatchConfig[], today: string,
): NotificationDestination => {
	if (id < 0) {
		return journeyNotificationDestination(id, journeys)
	}
	const fare = resolveAlertNotification(id, watches, today)
	return fare ? { kind: 'fare', ...fare } : { kind: 'alerts' }
}

/** Negative ids belong to journeys: claims, announced delays and arrival alarms. */
const journeyNotificationDestination = (id: number, journeys: TrackedJourney[]): NotificationDestination => {
	const claim = resolveClaimNotification(id, journeys)
	if (claim) {
		return { kind: 'claim', journeyId: claim }
	}
	const delay = resolveDelayNotification(id, journeys)
	if (delay) {
		return { kind: 'live', journeyId: delay }
	}
	const plan = resolvePlanNotification(id, journeys)
	if (plan) {
		return { kind: 'plan', journeyId: plan }
	}
	const arrival = journeys.find(journey => {
		const last = journey.legs.at(-1)
		return last && arrivalAlarmIdForLeg(last) === id
	})
	// Deleted/replaced journeys still belong to Fahrten, never Preisalarme.
	return arrival ? { kind: 'live', journeyId: arrival.id } : { kind: 'journeys' }
}

/**
 * Whether the alarm `id` is still pending on this device. The OS list is the
 * truth for an armed reminder: it outlives the screen and the app process.
 * False off a native device, where no alarm can be armed.
 */
export const isArrivalAlarmPending = async (id: number): Promise<boolean> => {
	if (!Capacitor.isNativePlatform()) {
		return false
	}
	const { notifications } = await LocalNotifications.getPending()
	return notifications.some(one => one.id === id)
}

/** Drops the reminder a journey may still hold on this device, e.g. when it is removed. */
export const cancelJourneyArrivalAlarm = async (
	journey: { legs: ReadonlyArray<ArrivalAlarmLeg> },
): Promise<void> => {
	const last = journey.legs.at(-1)
	if (last) {
		await cancelArrivalAlarm(arrivalAlarmIdForLeg(last))
	}
}
