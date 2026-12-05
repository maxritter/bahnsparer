import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	arrivalAlarmIdForLeg, cancelJourneyArrivalAlarm, isArrivalAlarmPending, resolveNotificationDestination, scheduleArrivalAlarm,
} from '../../src/lib/notifications.js'
import { claimNotificationId, type TrackedJourney } from '../../src/lib/journeys.js'
import { delayNotificationId } from '../../src/lib/journey-delay.js'
import { alertNotificationId } from '../../src/lib/watch-check.js'
import { defaultFareOptions, noFilters } from '../../src/lib/types.js'

const { native, pending } = vi.hoisted(() => ({
	native: { value: true },
	pending: new Map<number, { id: number }>(),
}))

vi.mock('@capacitor/core', () => ({
	Capacitor: { isNativePlatform: () => native.value },
}))
vi.mock('@capacitor/local-notifications', () => ({
	LocalNotifications: {
		schedule: vi.fn(async ({ notifications }: { notifications: Array<{ id: number }> }) => {
			for (const one of notifications) pending.set(one.id, one)
		}),
		cancel: vi.fn(async ({ notifications }: { notifications: Array<{ id: number }> }) => {
			for (const one of notifications) pending.delete(one.id)
		}),
		getPending: vi.fn(async () => ({ notifications: [...pending.values()] })),
	},
}))

const leg = (over: Partial<Parameters<typeof arrivalAlarmIdForLeg>[0]> = {}) => ({
	line: 'ICE 691', departure: '2026-09-05T16:00:00+02:00', to: 'München Hbf', toExtId: '8000261', ...over,
})

const journey = {
	legs: [
		leg({ line: 'RB 50', departure: '2026-09-05T14:00:00+02:00', to: 'Dortmund Hbf', toExtId: '8000080' }),
		leg(),
	],
}

afterEach(() => {
	pending.clear()
	native.value = true
})

describe('the arrival reminder on the device', () => {
	it('is read back as pending only while its own alarm is scheduled', async () => {
		const id = arrivalAlarmIdForLeg(journey.legs[1])
		expect(await isArrivalAlarmPending(id)).toBe(false)

		await scheduleArrivalAlarm(id, 'Bald in München Hbf', 'ICE 691 kommt gegen 16:47 an.', new Date(Date.now() + 60_000))

		expect(await isArrivalAlarmPending(id)).toBe(true)
		expect(await isArrivalAlarmPending(arrivalAlarmIdForLeg(journey.legs[0]))).toBe(false)
	})

	it('leaves with the journey it belongs to', async () => {
		const id = arrivalAlarmIdForLeg(journey.legs[1])
		await scheduleArrivalAlarm(id, 'Bald in München Hbf', 'ICE 691 kommt gegen 16:47 an.', new Date(Date.now() + 60_000))

		await cancelJourneyArrivalAlarm(journey)

		expect(await isArrivalAlarmPending(id)).toBe(false)
	})

	it('is never pending off a native device', async () => {
		const id = arrivalAlarmIdForLeg(journey.legs[1])
		pending.set(id, { id })
		native.value = false

		expect(await isArrivalAlarmPending(id)).toBe(false)
	})
})

describe('notification destinations', () => {
	const ride: TrackedJourney = {
		id: 'ride', createdAt: 0, farePaidEur: null, lastCheckedAt: null,
		legs: journey.legs.map(one => ({
			...one, category: 'ICE', number: '691', from: 'Berlin Hbf', fromExtId: null,
			arrival: '2026-09-05T18:00:00+02:00', actualArrival: null, cancelled: false,
		})),
	}
	const watch = {
		id: 'watch', createdAt: 0, threshold: null, days: 1, dates: ['2026-09-05'],
		origin: { id: 'berlin', extId: '8011160', name: 'Berlin Hbf' },
		destination: { id: 'munich', extId: '8000261', name: 'Muenchen Hbf' },
		options: defaultFareOptions(), filters: noFilters(),
	}
	const resolve = (id: number, rides = [ride]) =>
		resolveNotificationDestination(id, rides, [watch], '2026-09-05')

	it.each(['drop', 'rise', 'operator', 'flix'])('opens the quoted watch day for a %s fare', reason => {
		expect(resolve(alertNotificationId(watch.id, '2026-09-05', reason)))
			.toEqual({ kind: 'fare', watchId: watch.id, isoDay: '2026-09-05', reason })
	})

	it('opens the exact journey live for arrival reminders and announced delays', () => {
		const other = { ...ride, id: 'other', legs: [ride.legs[0]] }
		for (const id of [arrivalAlarmIdForLeg(ride.legs[1]), delayNotificationId(ride.id)]) {
			expect(resolve(id, [other, ride])).toEqual({ kind: 'live', journeyId: ride.id })
		}
	})

	it('resolves arrival reminders without a station id and after an ETA update', () => {
		const last = { ...ride.legs[1], toExtId: null }
		const id = arrivalAlarmIdForLeg(last)
		expect(resolve(id, [{ ...ride, legs: [{ ...last, arrival: '2026-09-05T18:20:00+02:00' }] }]))
			.toEqual({ kind: 'live', journeyId: ride.id })
	})

	it('opens recorded journey details for compensation and captured-arrival notices', () => {
		expect(resolve(claimNotificationId(ride.id))).toEqual({ kind: 'claim', journeyId: ride.id })
	})

	it('keeps a deleted or replaced journey notification in Fahrten', () => {
		for (const id of [arrivalAlarmIdForLeg(ride.legs[1]), delayNotificationId(ride.id), claimNotificationId(ride.id)]) {
			expect(resolve(id, [])).toEqual({ kind: 'journeys' })
		}
	})

	it('keeps missing fares and the Android fare summary in Preise', () => {
		expect(resolve(alertNotificationId('deleted', '2026-09-05', 'drop'))).toEqual({ kind: 'alerts' })
		expect(resolve(0)).toEqual({ kind: 'alerts' })
	})
})
