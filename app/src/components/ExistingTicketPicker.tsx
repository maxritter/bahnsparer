import { useEffect, useState } from 'react'
import { todayInBerlin } from '../lib/calendar.js'
import type { DbApi } from '../lib/db-api.js'
import type { ExistingTicket, TrackedJourney } from '../lib/journeys.js'
import { longDate } from '../lib/labels.js'
import { noFilters, type CalendarCell, type Connection, type FareOptions, type Station } from '../lib/types.js'
import { ConnectionPicker } from './ConnectionPicker.js'
import { AlertIcon } from './Icons.js'
import { Sheet } from './Sheet.js'

const ticketDay = (isoDay: string): CalendarCell => ({
	isoDay,
	past: isoDay < todayInBerlin(),
	fromCache: true,
})

const normalized = (value: string): string => value
	.toLowerCase()
	.replace(/\u00e4/g, 'ae')
	.replace(/\u00f6/g, 'oe')
	.replace(/\u00fc/g, 'ue')
	.replace(/\u00df/g, 'ss')
	.normalize('NFKD')
	.replace(/[\u0300-\u036f]/g, '')
	.replace(/[^a-z0-9]+/g, ' ')
	.trim()

/** Resolve a stored journey endpoint back to the location id DB's day search needs. */
const resolveStation = async (
	api: DbApi,
	name: string,
	extId: string | null,
): Promise<Station | null> => {
	const queries = Array.from(new Set([extId, name].filter((value): value is string => Boolean(value))))
	let fallback: Station | null = null
	for (const query of queries) {
		const candidates = await api.locations(query, { limit: 10 })
		const exact = candidates.find(candidate => extId !== null && candidate.extId === extId)
			?? candidates.find(candidate => normalized(candidate.name) === normalized(name))
		if (exact) return exact
		fallback ??= candidates.length === 1 ? candidates[0] : null
	}
	return fallback
}

const selectedTrain = (connection: Connection): string =>
	connection.legs.find(leg => leg.product !== 'WALK')?.line ?? 'die gew\u00e4hlte Verbindung'

export const ExistingTicketConnectionPicker = ({
	api, origin, destination, day, options, ticket, submitLabel, onConfirm, onEdit,
}: {
	api: DbApi
	origin: Station
	destination: Station
	day: string
	options: FareOptions
	ticket: ExistingTicket
	submitLabel: string
	onConfirm: (connection: Connection) => void
	onEdit?: () => void
}) => {
	const [selected, setSelected] = useState<Connection | null>(null)
	const [confirmed, setConfirmed] = useState(ticket.validity === 'db-booking')
	const select = (connection: Connection | null): void => {
		setSelected(connection)
		setConfirmed(ticket.validity === 'db-booking')
	}
	const canSubmit = selected !== null && (ticket.validity === 'db-booking' || confirmed)
	const searchOptions = {
		...options,
		deutschlandTicketOnly: false,
	}

	return (
		<div className="existing-ticket-picker">
			<div className="add-route-summary existing-ticket-route">
				<div>
					<strong>{origin.name} {'\u2192'} {destination.name}</strong>
					<span>{longDate(day)}</span>
				</div>
				{onEdit && <button type="button" onClick={onEdit}>&Auml;ndern</button>}
			</div>
			<div className="existing-ticket-mode">
				<strong>
					{ticket.validity === 'db-booking'
						? 'Ticket gilt laut DB-Buchung'
						: 'Fahrschein manuell eingetragen'}
				</strong>
				<span className="caption">
					{options.firstClass ? '1. Klasse' : '2. Klasse'}
					{' \u00b7 '}{ticket.validity === 'db-booking'
						? 'ohne neuen Fahrpreis'
						: 'G\u00fcltigkeit selbst im Ticket pr\u00fcfen'}
				</span>
			</div>

			<ConnectionPicker
				key={`${origin.id}-${destination.id}-${day}`}
				cell={ticketDay(day)}
				api={api}
				operators={[]}
				origin={origin}
				destination={destination}
				filters={noFilters()}
				options={searchOptions}
				compareFirstClass={false}
				ownsDeutschlandTicket={false}
				existingTicket={ticket}
				selected={selected}
				selectedTrip={null}
				watched={false}
				offerWatch={false}
				onSelect={select}
				onSelectTrip={() => {}}
				onWatchDay={() => {}}
			/>

			{ticket.validity === 'self-confirmed' && selected && (
				<label className="existing-ticket-confirm">
					<input
						type="checkbox"
						checked={confirmed}
						onChange={event => setConfirmed(event.target.checked)}
					/>
					<span>Mein Ticket gilt f&uuml;r {selectedTrain(selected)}.</span>
				</label>
			)}
			{ticket.validity === 'self-confirmed' && (
				<p className="notice">
					<AlertIcon /> Bahnsparer kann die Tarifg&uuml;ltigkeit eines manuell eingetragenen
					Tickets nicht bei der DB pr&uuml;fen.
				</p>
			)}
			<button
				type="button"
				className="is-primary existing-ticket-submit"
				disabled={!canSubmit}
				onClick={() => { if (selected && canSubmit) onConfirm(selected) }}
			>
				{submitLabel}
			</button>
		</div>
	)
}

type ResolvedRoute = { origin: Station, destination: Station }

/** Resolve and choose a current train for a Flex journey already in Fahrten. */
export const ExistingTicketPicker = ({
	api, journey, options, onConfirm, onClose,
}: {
	api: DbApi
	journey: TrackedJourney | null
	options: FareOptions
	onConfirm: (connection: Connection) => void
	onClose: () => void
}) => {
	const [route, setRoute] = useState<ResolvedRoute | null>(null)
	const [loading, setLoading] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [attempt, setAttempt] = useState(0)

	useEffect(() => {
		let cancelled = false
		setRoute(null)
		setError(null)
		if (!journey) { setLoading(false); return }
		const first = journey.legs[0]
		const last = journey.legs[journey.legs.length - 1]
		setLoading(true)
		void Promise.all([
			resolveStation(api, first.from, first.fromExtId),
			resolveStation(api, last.to, last.toExtId),
		]).then(([origin, destination]) => {
			if (cancelled) return
			if (!origin || !destination) {
				setError('Start oder Ziel konnte nicht f\u00fcr die Zugwahl aufgel\u00f6st werden.')
				return
			}
			setRoute({ origin, destination })
		}).catch(() => {
			if (!cancelled) setError('Die Bahnh\u00f6fe konnten nicht geladen werden.')
		}).finally(() => {
			if (!cancelled) setLoading(false)
		})
		return () => { cancelled = true }
	}, [api, attempt, journey])

	if (!journey?.existingTicket) return null
	const firstClass = journey.booking?.travelClass === 'first'
		? true
		: journey.booking?.travelClass === 'second' ? false : options.firstClass
	const journeyOptions = { ...options, firstClass, deutschlandTicketOnly: false }

	return (
		<Sheet open title={'Passenden Zug w\u00e4hlen'} onClose={onClose}>
			{loading && <p role="status">{'Bahnh\u00f6fe werden geladen.'}</p>}
			{error && (
				<div className="existing-ticket-load-error">
					<p className="error" role="alert">{error}</p>
					<button type="button" className="is-quiet" onClick={() => setAttempt(current => current + 1)}>
						Erneut versuchen
					</button>
				</div>
			)}
			{route && (
				<ExistingTicketConnectionPicker
					key={`${journey.id}-${attempt}`}
					api={api}
					origin={route.origin}
					destination={route.destination}
					day={journey.legs[0].departure.slice(0, 10)}
					options={journeyOptions}
					ticket={journey.existingTicket}
					submitLabel="Diesen Zug begleiten"
					onConfirm={onConfirm}
				/>
			)}
		</Sheet>
	)
}
