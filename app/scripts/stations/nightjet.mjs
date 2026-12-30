import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { jsString } from './render.mjs'

const APP = resolve(import.meta.dirname, '../..')
const BASE = 'https://www.nightjet.com/nj-booking-ocp'
const UA = 'Bahnsparer operator station refresh (https://bahnsparer.de)'

// All UIC 2-digit country pairs served by ÖBB Nightjet and its EuroNight
// partners, queried across winter and spring/summer timetable dates so
// seasonal trains are captured alongside daily services.
const COUNTRY_PAIRS = [
	['80', '81'], ['81', '80'], ['80', '85'], ['85', '80'], ['80', '83'], ['83', '80'],
	['80', '84'], ['84', '80'], ['80', '88'], ['88', '80'], ['80', '55'], ['55', '80'],
	['80', '78'], ['78', '80'], ['80', '79'], ['79', '80'], ['80', '51'], ['51', '80'],
	['80', '54'], ['54', '80'], ['81', '83'], ['83', '81'], ['81', '85'], ['85', '81'],
	['81', '84'], ['84', '81'], ['81', '88'], ['88', '81'], ['84', '85'], ['85', '84'],
	['81', '81'], ['80', '80'],
]

const json = async path => {
	const response = await fetch(`${BASE}${path}`, {
		headers: {
			Accept: 'application/json',
			'User-Agent': UA,
		},
	})
	if (!response.ok) {
		throw new Error(`${BASE}${path} -> HTTP ${response.status}`)
	}
	return response.json()
}

const isSupportedTrainNumber = value =>
	typeof value === 'string' && /^(?:NJ|EN)\s+\d+$/.test(value.trim())

const isCarTerminal = station => {
	const name = String(station?.name?.de || station?.name?.int || '')
	return /autoreisezug/i.test(name) || String(station?.eva) === '8100004'
}

const validCoords = coords =>
	Array.isArray(coords) && coords.length === 2 &&
	Number.isFinite(Number(coords[0])) && Number.isFinite(Number(coords[1])) &&
	Math.abs(Number(coords[0])) <= 90 && Math.abs(Number(coords[1])) <= 180 &&
	(Number(coords[0]) !== 0 || Number(coords[1]) !== 0)

const probeDates = () => {
	const now = new Date()
	const winter = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 21))
	const summer = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 4, 15))
	return [winter.toISOString().slice(0, 10), summer.toISOString().slice(0, 10)]
}

const discoverTrains = async dates => {
	const trainDates = new Map()
	for (const probeDate of dates) {
		for (let offset = 0; offset < COUNTRY_PAIRS.length; offset += 6) {
			const batch = COUNTRY_PAIRS.slice(offset, offset + 6)
			const lists = await Promise.all(batch.map(([from, to]) =>
				json(`/destinations/country/${from}/country/${to}/${probeDate}`).catch(() => [])))
			for (const list of lists) {
				if (!Array.isArray(list)) {
					continue
				}
				for (const item of list) {
					const trainNumber = typeof item?.trainNumber === 'string' ? item.trainNumber.trim() : ''
					if (!isSupportedTrainNumber(trainNumber) || trainDates.has(trainNumber)) {
						continue
					}
					const date = typeof item?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date)
						? item.date
						: probeDate
					trainDates.set(trainNumber, date)
				}
			}
		}
	}
	return trainDates
}

const aliasNames = (nameDe, nameInt, nameEn) => {
	const aliases = []
	for (const candidate of [nameInt, nameEn]) {
		const trimmed = typeof candidate === 'string' ? candidate.trim() : ''
		if (trimmed && trimmed !== nameDe && !aliases.includes(trimmed)) {
			aliases.push(trimmed)
		}
	}
	return aliases
}

const collectTrainDetails = async trainDates => {
	const stations = new Map()
	const trains = []
	const entries = [...trainDates.entries()].sort(([left], [right]) => left.localeCompare(right, 'en'))
	for (let offset = 0; offset < entries.length; offset += 6) {
		const batch = entries.slice(offset, offset + 6)
		const details = await Promise.all(batch.map(async ([trainNumber, date]) => {
			const detail = await json(`/destinations/train/${encodeURIComponent(trainNumber)}/${date}`)
			return { trainNumber, detail }
		}))
		for (const { trainNumber, detail } of details) {
			const rawStops = detail?.route?.stops
			if (!Array.isArray(rawStops) || rawStops.length < 2) {
				continue
			}
			const stops = []
			for (const stop of rawStops) {
				const station = stop?.station
				const eva = typeof station?.eva === 'string' ? station.eva.trim() : String(station?.eva ?? '').trim()
				if (!/^\d{7}$/.test(eva) || isCarTerminal(station) || !validCoords(station.coords)) {
					continue
				}
				const nameDe = String(station.name?.de || station.name?.int || '').trim()
				if (!nameDe) {
					continue
				}
				const pickup = stop.pickup !== false
				const dropoff = stop.dropoff !== false
				if (!pickup && !dropoff) {
					continue
				}
				if (!stations.has(eva)) {
					stations.set(eva, {
						id: eva,
						name: nameDe,
						lat: Number(station.coords[0]),
						lon: Number(station.coords[1]),
						aliases: aliasNames(nameDe, station.name?.int, station.name?.en),
					})
				}
				stops.push({ eva, pickup, dropoff })
			}
			if (stops.length >= 2) {
				trains.push({
					trainNumber,
					partner: detail?.partnerTrain === true,
					stops,
				})
			}
		}
	}
	return { stations, trains }
}

const formatStop = stop => {
	const flags = (stop.pickup ? 'p' : '') + (stop.dropoff ? 'd' : '')
	return flags === 'pd' ? jsString(stop.eva) : jsString(`${stop.eva}:${flags}`)
}

export const refreshNightjet = async () => {
	const dates = probeDates()
	const trainDates = await discoverTrains(dates)
	if (trainDates.size === 0) {
		throw new Error('Nightjet refresh discovered no trains')
	}
	const { stations, trains } = await collectTrainDetails(trainDates)
	const sortedStations = [...stations.values()]
		.sort((left, right) => left.name.localeCompare(right.name, 'de') || left.id.localeCompare(right.id))
	const refreshed = new Date().toISOString().slice(0, 10)
	const output = `// GENERATED by scripts/fetch-operator-stations.mjs - do not edit by hand.\n` +
		`// Sources: ${BASE}/destinations/country/{from}/{to}/{date}, ${BASE}/destinations/train/{train}/{date}\n` +
		`// Refreshed: ${refreshed}\n\n` +
		`import type { ProviderStation } from './operator-route.js'\n\n` +
		`export interface NightjetStationRecord extends ProviderStation {\n` +
		`\taliases?: readonly string[]\n` +
		`}\n\n` +
		`export interface NightjetTrainRecord {\n` +
		`\ttrainNumber: string\n` +
		`\tpartner: boolean\n` +
		`\t/** Ordered EVA ids; optional ':p' or ':d' suffix marks pickup-only or dropoff-only stops. */\n` +
		`\tstops: readonly string[]\n` +
		`}\n\n` +
		`export const NIGHTJET_STATIONS: readonly NightjetStationRecord[] = [\n` +
		sortedStations.map(station => {
			const aliases = station.aliases.length > 0
				? `, aliases: [${station.aliases.map(jsString).join(', ')}]`
				: ''
			return `\t{ id: ${jsString(station.id)}, name: ${jsString(station.name)}, ` +
				`lat: ${station.lat}, lon: ${station.lon}${aliases} },`
		}).join('\n') +
		`\n]\n\n` +
		`export const NIGHTJET_TRAINS: readonly NightjetTrainRecord[] = [\n` +
		trains.map(train =>
			`\t{ trainNumber: ${jsString(train.trainNumber)}, partner: ${train.partner}, ` +
			`stops: [${train.stops.map(formatStop).join(', ')}] },`
		).join('\n') +
		`\n]\n`
	writeFileSync(resolve(APP, 'src/lib/operator-nightjet-stations.generated.ts'), output)
	return { stations: sortedStations.length, trains: trains.length }
}
