export const ARRIVAL_REMINDER_MINUTES = [5, 10, 15] as const
export type ArrivalReminderMinutes = typeof ARRIVAL_REMINDER_MINUTES[number]
const KEY = 'bahnsparer.arrival-reminder-minutes'

const preferences = (): Record<string, ArrivalReminderMinutes> => {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return {}
		}
		return Object.fromEntries(Object.entries(parsed).filter(([, value]) =>
			ARRIVAL_REMINDER_MINUTES.includes(value as ArrivalReminderMinutes)))
	} catch { return {} }
}

export const arrivalReminderMinutes = (id: number | string): ArrivalReminderMinutes => preferences()[String(id)] ?? 5

export const rememberArrivalReminderMinutes = (id: number | string, minutes: ArrivalReminderMinutes): void => {
	try {
		const entries = Object.entries(preferences()).filter(([key]) => key !== String(id))
		localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...entries, [String(id), minutes]].slice(-50))))
	} catch { /* The current screen still honours the chosen lead time. */ }
}

export const clearArrivalReminderPreferences = (): void => { try { localStorage.removeItem(KEY) } catch { /* Best effort. */ } }
