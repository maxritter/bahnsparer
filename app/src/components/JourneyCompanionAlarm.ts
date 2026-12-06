// The arrival alarm's storage and OS calls: the per-train opt-out, the chosen
// lead time, reading a pending alarm back, and arming or cancelling it.

import { arrivalReminderMinutes, type ArrivalReminderMinutes } from '../lib/arrival-reminder.js'
import type { AppLocale } from '../lib/i18n.js'
import {
	cancelArrivalAlarm, isArrivalAlarmPending, notificationPermission, requestNotificationPermission,
	scheduleArrivalAlarm,
} from '../lib/notifications.js'
export type AlarmRef = { current: number | null }
export type ChosenLead = { id: number, minutes: ArrivalReminderMinutes }

/** "Aus" for one train's reminder, kept across screens and restarts. */
const ALARM_OPT_OUT_KEY = 'bahnsparer.alarm-off'
const optOuts = (): number[] => {
	try {
		const raw = localStorage.getItem(ALARM_OPT_OUT_KEY)
		const parsed: unknown = raw ? JSON.parse(raw) : []
		return Array.isArray(parsed) ? parsed.filter((id): id is number => typeof id === 'number') : []
	} catch {
		return []
	}
}
const alarmOptedOut = (id: number): boolean => optOuts().includes(id)
export const rememberAlarmOptOut = (id: number, off: boolean): void => {
	try {
		const rest = optOuts().filter(other => other !== id)
		localStorage.setItem(ALARM_OPT_OUT_KEY, JSON.stringify(off ? [...rest, id].slice(-50) : rest))
	} catch {
		/* Private mode or a full store: the switch still works for this screen. */
	}
}

export const reminderLead = (
	alarmId: number | null,
	reminderKey: string | number | null,
	chosenLead: ChosenLead | null,
): ArrivalReminderMinutes => {
	if (alarmId === null || reminderKey === null) {
		return 5
	}
	return chosenLead?.id === alarmId ? chosenLead.minutes : arrivalReminderMinutes(reminderKey)
}

/** The permission after asking once, where the platform still may ask. */
const notificationPermissionAfterAsking = async () => {
	const permission = await notificationPermission()
	return permission === 'prompt' ? requestNotificationPermission() : permission
}

/**
 * Reads a still-pending OS alarm back. Returns the effect's cleanup, or
 * nothing when the traveller switched this train's reminder off.
 */
export const readBackAlarm = ({ alarmId, touched, armed, setAlarmOn }: {
	alarmId: number
	touched: { current: boolean }
	armed: AlarmRef
	setAlarmOn: (on: boolean) => void
}): (() => void) | undefined => {
	if (alarmOptedOut(alarmId)) {
		setAlarmOn(false)
		return undefined
	}
	let stale = false
	void isArrivalAlarmPending(alarmId).then(pending => {
		if (stale || !pending || touched.current) {
			return
		}
		armed.current = alarmId
		setAlarmOn(true)
	})
	return () => {
		stale = true
	}
}

/** Cancels this train's alarm and whichever one was armed before it. */
export const cancelAlarms = (alarmId: number, armed: AlarmRef): void => {
	const ids = new Set([alarmId, armed.current])
	armed.current = null
	for (const id of ids) {
		if (id !== null) {
			void cancelArrivalAlarm(id)
		}
	}
}

const blocksNotifications = (permission: string): boolean =>
	permission === 'denied' || permission === 'prompt'

/** Schedules the alarm once the permission allows it. Returns the effect's cleanup. */
export const armAlarm = ({ alarmId, at, armed, title, body, locale, setAlarmHint }: {
	alarmId: number
	at: number
	armed: AlarmRef
	title: string
	body: string
	locale: AppLocale
	setAlarmHint: (hint: string | null) => void
}): (() => void) => {
	let stale = false
	// Fail-open: without the permission the card still shows the live
	// arrival, and one line says why no reminder will come.
	void notificationPermissionAfterAsking().then(permission => {
		if (stale) {
			return
		}
		// 'unsupported' is the browser build (fixtures, desktop with native
		// props): the line stays, the schedule call itself is a no-op there.
		if (blocksNotifications(permission)) {
			setAlarmHint('Ohne Mitteilungen keine Erinnerung \u2013 einschalten in den Systemeinstellungen.')
			return
		}
		setAlarmHint(null)
		// A new train or stop gets a new id; the alarm for the old one must go,
		// or the traveller is woken for a train they are no longer on.
		if (armed.current !== null && armed.current !== alarmId) {
			void cancelArrivalAlarm(armed.current)
		}
		armed.current = alarmId
		void scheduleArrivalAlarm(alarmId, title, body, new Date(at), locale)
	})
	return () => {
		stale = true
	}
}
