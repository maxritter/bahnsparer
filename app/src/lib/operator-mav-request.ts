// Build M\u00c1V's offer search for one requested day.

import { MAV_OFFER_ENDPOINT, type MavStationRecord } from './seller-mav.js'
import type { Transport, TransportResponse } from './types.js'

const MAV_ORIGIN = 'https://jegy.mav.hu'
const BROWSER_USER_AGENT =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
	'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const validIsoDay = (value: string): boolean => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		return false
	}
	const parsed = Date.parse(`${value}T00:00:00Z`)
	return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

const lastSunday = (year: number, month: number): number => {
	const lastDay = new Date(Date.UTC(year, month + 1, 0))
	return lastDay.getUTCDate() - lastDay.getUTCDay()
}

const centralEuropeanOffset = (isoDay: string): '+01:00' | '+02:00' => {
	const year = Number(isoDay.slice(0, 4))
	const marchChange = `${year}-03-${String(lastSunday(year, 2)).padStart(2, '0')}`
	const octoberChange = `${year}-10-${String(lastSunday(year, 9)).padStart(2, '0')}`
	return isoDay > marchChange && isoDay <= octoberChange ? '+02:00' : '+01:00'
}

const dayStart = (isoDay: string): string | null =>
	validIsoDay(isoDay) ? `${isoDay}T00:00:00${centralEuropeanOffset(isoDay)}` : null

const requestBody = (
	route: { from: MavStationRecord, to: MavStationRecord },
	isoDay: string,
): Record<string, unknown> | null => {
	const start = dayStart(isoDay)
	if (!start) {
		return null
	}
	return {
		offerkind: '4',
		startStationCode: route.from.code,
		innerStationsCodes: [],
		endStationCode: route.to.code,
		modalities: [100],
		passangers: [{
			passengerCount: 1,
			passengerId: 0,
			customerTypeKey: '44',
			customerDiscountsKeys: [],
		}],
		isOneWayTicket: true,
		isTravelEndTime: false,
		isSupplementaryTicketsOnly: false,
		hasHungaryPass: false,
		travelStartDate: start,
		travelReturnDate: `${isoDay}T00:30:00${centralEuropeanOffset(isoDay)}`,
		selectedServices: [50],
		selectedSearchServices: ['BUDAPESTI_HELYI_KOZLEKEDESSEL'],
		eszkozSzamok: [],
		isOfDetailedSearch: false,
		isFromTimeTable: false,
	}
}

export const searchRequest = async (
	transport: Transport,
	route: { from: MavStationRecord, to: MavStationRecord },
	isoDay: string,
	sessionId: string,
): Promise<TransportResponse> => {
	const body = requestBody(route, isoDay)
	if (!body) {
		throw new Error('M\u00c1V lieferte kein g\u00fcltiges Reisedatum')
	}
	return transport({
		url: MAV_OFFER_ENDPOINT,
		method: 'POST',
		headers: {
			Accept: 'application/json, text/plain, */*',
			'Content-Type': 'application/json; charset=UTF-8',
			Language: 'en',
			Origin: MAV_ORIGIN,
			Referer: `${MAV_ORIGIN}/`,
			'User-Agent': BROWSER_USER_AGENT,
			UserSessionId: JSON.stringify(sessionId),
		},
		body: JSON.stringify(body),
	})
}
