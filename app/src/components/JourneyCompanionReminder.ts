// The companion's arrival reminder: one local notification before the final
// stop, armed on the phone by default and remembered per train when switched off.

import { useCallback, useEffect, useRef, useState } from 'react'
import { rememberArrivalReminderMinutes, type ArrivalReminderMinutes } from '../lib/arrival-reminder.js'
import type { AppLocale } from '../lib/i18n.js'
import { arrivalAlarmAt } from '../lib/live-trip.js'
import { arrivalAlarmIdForLeg } from '../lib/notifications.js'
import type { Leg } from '../lib/types.js'
import {
	type AlarmRef, armAlarm, cancelAlarms, type ChosenLead, readBackAlarm, rememberAlarmOptOut, reminderLead,
} from './JourneyCompanionAlarm.js'

export type ArrivalReminder = {
	alarmId: number | null
	alarmOn: boolean
	alarmHint: string | null
	alarmLead: ArrivalReminderMinutes
	toggleAlarm: () => void
	chooseLead: (minutes: ArrivalReminderMinutes) => void
}

/*
 * The reminder outlives this screen: Fahrten unmounts on every tab change
 * and the app may restart, while the OS keeps the alarm. Read it back, or
 * the box shows "off" for an alarm that will still fire - and a later "on"
 * from here could never cancel it.
 */
const useAlarmReadBack = ({ alarmId, finalCancelled, touched, armed, setAlarmOn }: {
	alarmId: number | null
	finalCancelled: boolean
	touched: { current: boolean }
	armed: AlarmRef
	setAlarmOn: (on: boolean) => void
}): void => {
	useEffect(() => {
		if (alarmId === null || finalCancelled || touched.current) {
			return
		}
		return readBackAlarm({ alarmId, touched, armed, setAlarmOn })
	}, [alarmId, finalCancelled])
}

/** Keeps the OS alarm in step with the switch, the lead time and the live arrival. */
const useAlarmSchedule = ({
	alarmId, alarmOn, alarmLead, finalArrival, finalCancelled, armed, title, body, locale, setAlarmHint,
}: {
	alarmId: number | null
	alarmOn: boolean
	alarmLead: ArrivalReminderMinutes
	finalArrival: string | null
	finalCancelled: boolean
	armed: AlarmRef
	title: string
	body: string
	locale: AppLocale
	setAlarmHint: (hint: string | null) => void
}): void => {
	useEffect(() => {
		if (alarmId === null) {
			return
		}
		const at = alarmOn && !finalCancelled ? arrivalAlarmAt(finalArrival, alarmLead, Date.now()) : null
		if (at === null) {
			cancelAlarms(alarmId, armed)
			return
		}
		return armAlarm({ alarmId, at, armed, title, body, locale, setAlarmHint })
	}, [alarmOn, alarmId, alarmLead, finalArrival, finalCancelled, title, body, locale])
}

/*
 * The arrival reminder arms itself on the phone (store review, 2026-09-08):
 * a traveller who follows a journey wants to be told before the stop, and
 * a box to ask for that was one tap and two lines too many. "Aus" is
 * remembered per train, so a re-opened screen does not arm it again.
 */
export const useArrivalReminder = ({
	native, finalLeg, journeyId, finalArrival, finalCancelled, alarmTitle, alarmBody, locale,
}: {
	native: boolean
	finalLeg: Leg | undefined
	journeyId: string | undefined
	finalArrival: string | null
	finalCancelled: boolean
	alarmTitle: string
	alarmBody: string
	locale: AppLocale
}): ArrivalReminder => {
	const [alarmOn, setAlarmOn] = useState(native)
	const [alarmHint, setAlarmHint] = useState<string | null>(null)
	const [chosenLead, setChosenLead] = useState<ChosenLead | null>(null)
	const armedAlarmRef = useRef<number | null>(null)
	/** Set once the traveller decided here; the OS read-back below may not override that. */
	const alarmTouchedRef = useRef(false)
	/*
	 * Stable per train and stop and independent of live data, so a re-schedule
	 * replaces the pending alarm rather than stacking a second one, and the id
	 * is the same on every open of this screen. An adopted alternative changes
	 * the leg, so the alarm follows the new train at once, not one poll later.
	 */
	const alarmId = finalLeg ? arrivalAlarmIdForLeg(finalLeg) : null
	const reminderKey = journeyId ? `journey:${journeyId}` : alarmId
	const alarmLead = reminderLead(alarmId, reminderKey, chosenLead)

	useAlarmReadBack({ alarmId, finalCancelled, touched: alarmTouchedRef, armed: armedAlarmRef, setAlarmOn })

	const toggleAlarm = useCallback(() => {
		alarmTouchedRef.current = true
		if (alarmId !== null) {
			rememberAlarmOptOut(alarmId, alarmOn)
		}
		setAlarmHint(null)
		setAlarmOn(!alarmOn)
	}, [alarmOn, alarmId])

	const chooseLead = (minutes: ArrivalReminderMinutes): void => {
		if (alarmId === null || reminderKey === null) {
			return
		}
		alarmTouchedRef.current = true
		setChosenLead({ id: alarmId, minutes })
		rememberArrivalReminderMinutes(reminderKey, minutes)
	}

	useAlarmSchedule({
		alarmId, alarmOn, alarmLead, finalArrival, finalCancelled, armed: armedAlarmRef,
		title: alarmTitle, body: alarmBody, locale, setAlarmHint,
	})

	return { alarmId, alarmOn, alarmHint, alarmLead, toggleAlarm, chooseLead }
}
