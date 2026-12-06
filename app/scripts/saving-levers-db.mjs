// DB requests for saving-levers.mjs: station lookup and every through-fare a
// day offers.

import { curl, getJson } from './saving-levers-http.mjs'

export const station = name => {
	const rows = getJson(`https://int.bahn.de/web/api/reiseloesung/orte?suchbegriff=${encodeURIComponent(name)}&typ=ALL&limit=1`)
	const row = rows[0]
	return { id: row.id.split('@p=')[0] + '@', name: row.name, lat: row.lat, lon: row.lon }
}

const fareBody = (from, to, day) => JSON.stringify({
	abfahrtsHalt: from, anfrageZeitpunkt: `${day}T00:00:00`, ankunftsHalt: to,
	ankunftSuche: 'ABFAHRT', klasse: 'KLASSE_2',
	produktgattungen: ['ICE', 'EC_IC', 'IR', 'REGIONAL', 'SBAHN', 'BUS', 'SCHIFF', 'UBAHN', 'TRAM', 'ANRUFPFLICHTIG'],
	reisende: [{ typ: 'ERWACHSENER', ermaessigungen: [{ art: 'KEINE_ERMAESSIGUNG', klasse: 'KLASSENLOS' }], alter: [], anzahl: 1 }],
	schnelleVerbindungen: true, autonomeReservierungOnly: false, bikeCarriage: false,
	reservierungsKontingenteVorhanden: false, nurDeutschlandTicketVerbindungen: false,
	deutschlandTicketVorhanden: false,
})

const departureHour = interval => {
	// `abfahrt` is an object, not a string: { sollzeit: '2026-08-20T06:36:00' }.
	const leg = interval.verbindungen?.[0]?.verbindung?.verbindungsAbschnitte?.[0]
	const sollzeit = leg?.abfahrt?.sollzeit
	const departs = typeof sollzeit === 'string' ? Number(sollzeit.slice(11, 13)) : Number.NaN
	return Number.isInteger(departs) ? departs : null
}

/**
 * Every through-fare a day offers, one per time-of-day window, with the hour the
 * train carrying it actually leaves.
 *
 * The first study kept only the minimum and threw five sixths of each response
 * away - which is exactly the lever a traveller with a fixed date can still
 * pull. The departure hour comes with it because the cheapest window of a day is
 * routinely the overnight one, and a saving that is only available to someone
 * willing to leave at 23:40 has to say so.
 *
 * The hour is read off the FIRST leg of the connection behind the fare, not off
 * the window label: one measured window runs 00:00-07:00 and its cheapest train
 * left at 06:36, which is an early train and not a night train.
 *
 * Returns `[]` for a day DB genuinely does not sell and `null` when the request
 * failed. Those are different facts and the study counts them separately: an
 * empty day is data, a failed one is a hole.
 */
export const dayWindows = (from, to, day) => {
	let data
	try {
		data = JSON.parse(curl(['https://int.bahn.de/web/api/angebote/tagesbestpreis',
			'-H', 'Content-Type: application/json', '--data-binary', fareBody(from, to, day)]))
	} catch {
		return null
	}
	return (data.intervalle ?? [])
		.filter(interval => !interval.teilpreis && typeof interval.preis?.betrag === 'number')
		.map(interval => ({ price: interval.preis.betrag, hour: departureHour(interval) }))
}
