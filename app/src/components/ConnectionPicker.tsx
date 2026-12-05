import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { foregroundPool } from '../lib/throttle.js'
import { invalidateFareLadder, peekFareLadder } from '../lib/first-class-fares.js'
import {
	filterConnections, formatClock, formatDurationCompact, formatEuro, sortConnections, windowLabel,
	type ConnectionSort, type SearchSort,
} from '../lib/filters.js'
import {
	recommendConnection, recommendExistingTicketConnection, slowCoveredConnection,
} from '../lib/recommend.js'
import { bestOfMarks } from '../lib/best-of.js'
import { longDate, shortDate } from '../lib/labels.js'
import { dayShopLink } from '../lib/shop-link.js'
import {
	canConfirmDeutschlandTicketCoverage, canRetainDeutschlandTicketCoverage, deutschlandTicketCanCover,
	samePhysicalConnection,
} from '../lib/dticket.js'
import type { DbApi } from '../lib/db-api.js'
import type { DelayTable } from '../lib/delay-table.js'
import type { ExistingTicket } from '../lib/journeys.js'
import {
	activeOperators, allTrips, blockedOperators, connectionMatchesHiddenOperator,
	filterHiddenOperatorIntervals,
} from '../lib/operator-registry.js'
import type { OperatorProvider, OperatorTrip } from '../lib/operators.js'
import {
	LONG_DISTANCE_PRODUCTS, allTravellersHaveDeutschlandTicket, hasActiveFilters,
	hasDeutschlandTicket, noFilters,
} from '../lib/types.js'
import type {
	CalendarCell, Connection, FareFilters, FareInterval, FareOffer, FareOptions, Station,
} from '../lib/types.js'
import { legTransferProbabilities, scoreConnection, type ConnectionScore } from '../lib/score.js'
import {
	ConnectionRow, weakestLeg,
} from './ConnectionRow.js'
import {
	Async, FareLadder, errorOf, operatorOmissionMessage, useScoreSource,
} from './TripPanels.js'
import { FilterFields, activeFilterEntries } from './FilterBar.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'
import { ConfirmationDialog } from './ConfirmationDialog.js'
import { Sheet } from './Sheet.js'
import { AlertIcon, CheckIcon, ChevronIcon, CloseIcon, InfoIcon, PencilIcon, SlidersIcon, TicketIcon } from './Icons.js'

export type PickerSort = SearchSort

export type SortChoice = { value: PickerSort, label: string, hint: string }

/**
 * Every order the list can take, each with the half sentence the sort sheet
 * shows under it. One menu button names the current one; the sheet lists the
 * eight in three groups under the recommendation (2026-09-05 audit, 7b): one
 * criterion, reliability, comfort. "Sp\u00e4t" exists for the commuter who
 * wants the latest train that still works; before, only the time filter
 * could answer that.
 */
export const SORT_GROUPS: Array<{ label: string | null, sorts: SortChoice[] }> = [
	{
		label: null,
		sorts: [
			{ value: 'recommended', label: 'Empfohlen', hint: 'Preis, Fahrzeit und Zuverl\u00e4ssigkeit zusammen' },
		],
	},
	{
		label: 'Ein Kriterium',
		sorts: [
			{ value: 'price', label: 'G\u00fcnstig', hint: 'niedrigster Preis zuerst' },
			{ value: 'flexpreis', label: 'Flexpreis', hint: 'flexibles Ticket zuerst \u2013 eine Preisabfrage je Zug' },
			{ value: 'duration', label: 'Schnell', hint: 'k\u00fcrzeste Fahrzeit zuerst' },
			{ value: 'departure', label: 'Fr\u00fch', hint: 'fr\u00fcheste Abfahrt zuerst' },
			{ value: 'late', label: 'Sp\u00e4t', hint: 'sp\u00e4teste Abfahrt zuerst' },
		],
	},
	{
		label: 'Zuverl\u00e4ssigkeit',
		sorts: [
			{ value: 'score', label: 'Zuverl\u00e4ssig', hint: 'P\u00fcnktlichkeit, Ausf\u00e4lle und Anschl\u00fcsse zusammen' },
			{ value: 'punctual', label: 'P\u00fcnktlicher Zug', hint: 'beste historische P\u00fcnktlichkeit zuerst' },
			{ value: 'connection', label: 'Sicherer Anschluss', hint: 'h\u00f6chste Anschlusschance, k\u00fcrzeste Wartezeit' },
		],
	},
	{
		label: 'Komfort',
		sorts: [
			{ value: 'occupancy', label: 'Wenig ausgelastet', hint: 'leerste Z\u00fcge zuerst' },
		],
	},
]
const SORTS: SortChoice[] = SORT_GROUPS.flatMap(group => group.sorts)
const PRIMARY_SORT_VALUES: PickerSort[] = ['recommended', 'price', 'duration', 'score']
const PRIMARY_SORTS = SORTS.filter(choice => PRIMARY_SORT_VALUES.includes(choice.value))
const MORE_SORTS = SORTS.filter(choice => !PRIMARY_SORT_VALUES.includes(choice.value))

/**
 * A D-Ticket-only day still carries DB's regular ticket prices.
 *
 * Keep only rows whose train products independently confirm the restricted
 * response, then replace that inapplicable fare only when every traveller
 * explicitly owns a Deutschlandticket. An ignored endpoint flag must never
 * turn an ICE or an unknown train into a free journey.
 */
const confirmedDeutschlandTicketIntervals = (
	intervals: FareInterval[],
	freeForParty: boolean,
	firstClass: boolean,
): FareInterval[] => {
	if (firstClass) return []
	return intervals.flatMap(interval => {
		const connections = interval.connections
			.filter(connection => canConfirmDeutschlandTicketCoverage(connection, null))
			.map(connection => ({
				...connection,
				price: freeForParty ? 0 : null,
				hasPartialPrice: false,
				deutschlandTicketCovered: true,
				deutschlandTicketReferencePrice: connection.price,
			}))
		if (connections.length === 0) return []
		return [{
			...interval,
			price: freeForParty ? 0 : null,
			isBest: freeForParty,
			partial: false,
			connections,
		}]
	})
}

/**
 * The trains of one day, to choose one from.
 *
 * This used to be a panel that opened somewhere below the calendar after a
 * second tap on "Verbindungen ansehen", and every row carried its own link to
 * bahn.de. Both were wrong. A day in the grid IS a question about trains, so the
 * list belongs directly under the grid that was tapped; and booking one leg from
 * a list is how a traveller ends up buying half a round trip and starting again
 * for the other half. So the row now CHOOSES, and the hand-off happens once, on
 * the last step, for the whole trip.
 *
 * The list itself costs no request - the calendar scan already stored the
 * intervals. The one exception is a day restored from the stored summary, which
 * kept prices but no trains; that costs exactly one request instead of the
 * twenty-eight a rescan would.
 */
const IntervalStrip = ({ intervals, matching, filtered, active, onPick }: {
	intervals: FareInterval[]
	/** The connections actually listed below, already filtered. */
	matching: Connection[]
	/** Whether any filter is on, and the headline therefore has to be re-derived. */
	filtered: boolean
	/** The window currently narrowing the list, if any. */
	active: string | null
	onPick: (from: string) => void
}) => {
	// Unfiltered, DB's own per-window best is the right number and is left alone.
	// Filtered, it is a promise the list below cannot keep - it would advertise
	// 27,99 EUR for a window whose only fare at that price was just hidden. So
	// the headline is re-derived from what the traveller can actually see.
	const priced = intervals
		.map(interval => {
			if (!filtered) return { from: interval.from, to: interval.to, price: interval.price }
			const inWindow = matching.filter(
				connection => connection.departure >= interval.from && connection.departure < interval.to,
			)
			const prices = inWindow
				.map(connection => connection.price)
				.filter((price): price is number => typeof price === 'number')
			return { from: interval.from, to: interval.to, price: prices.length ? Math.min(...prices) : null }
		})
		.filter(interval => interval.price !== null)
	if (priced.length === 0) return null
	const cheapest = Math.min(...priced.map(interval => interval.price as number))

	return (
		<div className="interval-strip" role="group" aria-label="Preise nach Tageszeit">
			{priced.map(interval => (
				<button
					key={interval.from}
					type="button"
					className={`interval${interval.price === cheapest ? ' is-cheapest' : ''}${
						interval.from === active ? ' is-active' : ''}`}
					aria-pressed={interval.from === active}
					onClick={() => onPick(interval.from)}
				>
					<span className="caption">{windowLabel(interval.from, interval.to)}</span>
					<span className="num">{formatEuro(interval.price as number)}</span>
				</button>
			))}
		</div>
	)
}

/** Whether a departure falls inside the picked time-of-day window. */
const inWindow = (connection: Connection, window: FareInterval | null): boolean =>
	window === null ||
	(connection.departure >= window.from && connection.departure < window.to)

/** Identity of one competing departure, stable across re-renders. */
const tripKey = (trip: OperatorTrip): string => `${trip.providerId}:${trip.id}`

const operatorOriginalMoney = (trip: OperatorTrip): string | null => {
	if (!trip.originalPrice) return null
	const amount = Number.isInteger(trip.originalPrice.amount)
		? String(trip.originalPrice.amount)
		: trip.originalPrice.amount.toFixed(2).replace('.', ',')
	return `${amount} ${trip.originalPrice.currency}`
}

/** One physical provider departure that DB also lists under the operator's name. */
const comparableStationName = (value: string): string => value
	.toLowerCase()
	.replace(/\u00e4/g, 'ae')
	.replace(/\u00f6/g, 'oe')
	.replace(/\u00fc/g, 'ue')
	.replace(/\u00df/g, 'ss')
	.normalize('NFKD')
	.replace(/[\u0300-\u036f]/g, '')
	.replace(/[^a-z0-9]+/g, ' ')
	.trim()

const providerTripMatchesConnection = (
	trip: OperatorTrip,
	provider: OperatorProvider,
	connection: Connection,
): boolean => {
	if (new Date(connection.departure).getTime() !== new Date(trip.departure).getTime() ||
		new Date(connection.arrival).getTime() !== new Date(trip.arrival).getTime()) return false
	if (provider.role === 'journey-seller') {
		const rail = connection.legs.filter(leg => leg.product !== 'WALK')
		const first = rail[0]
		const last = rail.at(-1)
		return connection.changes === trip.changes && Boolean(first && last) &&
			comparableStationName(first?.from ?? '') === comparableStationName(trip.departureStation) &&
			comparableStationName(last?.to ?? '') === comparableStationName(trip.arrivalStation)
	}
	return provider.matchesLeg !== undefined &&
		connection.legs.some(leg => provider.matchesLeg?.(leg) === true)
}

/**
 * One competing departure, in the same list as the DB ones and chosen the same
 * way.
 *
 * It is selectable because a traveller comparing prices is choosing a journey,
 * not reading a footnote - but the summary then has to hand off to THIS
 * provider's checkout rather than to bahn.de, which is why the trip carries its
 * provider with it.
 */
export const OperatorRow = ({ trip, providerName, dbCheapest, selected, onSelect }: {
	trip: OperatorTrip
	/** The provider whose checkout sells this trip. */
	providerName: string
	/** The cheapest DB fare of the same day, when there is one. */
	dbCheapest: number | null
	selected: boolean
	onSelect: () => void
}) => {
	const beats = dbCheapest !== null && dbCheapest - trip.price > 0.01
	const originalMoney = operatorOriginalMoney(trip)
	const transferLabel = trip.changes === 0
		? 'Direkt'
		: `${trip.changes} ${trip.changes === 1 ? 'Umstieg' : 'Umstiege'}`
	return (
		<li className={`connection is-alt${selected ? ' is-selected' : ''}`}>
			{/*
			  * The same anchors as a DB row - clock, duration, price - so both
			  * inherit one stylesheet and line up column for column; the dashed
			  * frame says this one is bought elsewhere. The footer states only
			  * facts the provider supplied: no empty reliability or occupancy.
			  */}
			<div className="connection-head">
				<span className="connection-clock num">
					<span className="connection-clock-part">{formatClock(trip.departure)}</span>
					<span className="connection-clock-separator">{'\u2013'}</span>
					<span className="connection-clock-part">{formatClock(trip.arrival)}</span>
				</span>
				<span className="connection-duration num">{formatDurationCompact(trip.durationMs)}</span>
				<span className="connection-price num">
					{trip.priceApproximation ? 'ca. ' : ''}{formatEuro(trip.price)} {'\u20ac'}
				</span>
				<span className="connection-trains caption">
					<span className="operator-tag">{providerName}</span>
					{trip.operator !== providerName && <> {'\u00b7'} f&auml;hrt als {trip.operator}</>}
					{trip.className && <> {'\u00b7'} {trip.className}</>}
				</span>
				<span className="connection-transfer caption">{transferLabel}</span>
				{beats && dbCheapest !== null && (
					<span className="connection-price-source caption">
						{trip.priceApproximation ? 'ca. ' : ''}{formatEuro(dbCheapest - trip.price)} {'\u20ac'} g&uuml;nstiger als DB
					</span>
				)}
			</div>
			<div className="connection-foot">
				<span className="caption operator-meta">
					<span>Buchung bei {providerName} {'\u00b7'} keine DB-Messwerte</span>
					{trip.departureStation.length > 0 && <span>ab {trip.departureStation}</span>}
					{originalMoney && trip.priceApproximation && (
						<span>{originalMoney} &middot; EZB-Kurs vom {longDate(trip.priceApproximation.observedOn)}</span>
					)}
				</span>
				<span className="connection-actions">
					<button
						type="button"
						className={`chip-button${selected ? ' is-chosen' : ''}`}
						aria-pressed={selected}
						onClick={onSelect}
					>
						{selected ? 'Gew\u00e4hlt' : 'W\u00e4hlen'}
					</button>
				</span>
			</div>
		</li>
	)
}

/**
 * What a first-class fare that is only a supplement actually costs the
 * traveller, said the same way wherever it is said.
 *
 * Regional tariffs sell first class as an UPGRADE to a second-class fare, and
 * `tagesbestpreis` marks it in no way at all - verified again against
 * int.bahn.de on 2026-08-20, where Bochum Hbf -> Muenster(Westf)Hbf answered
 * 12,90 EUR in first class with `{abPreis, klasse: KLASSE_1, teilpreis: false}`,
 * byte for byte the shape a genuine 37,99 EUR first-class ICE fare arrives in.
 * So the row cannot be read off the day's response; only the fare ladder says
 * it (`bahnsparer-db-api.md`).
 */
const UPGRADE_NOTE = (
	<>Ein Ticket der 2. Klasse ist zus&auml;tzlich n&ouml;tig.</>
)

/**
 * What the DB fare cannot see on a Deutschlandticket-covered day.
 *
 * Measured by a tester on the VVS (Bondorf -> Stuttgart Hbf, 2026-08-20): DB
 * quoted 33,99 EUR for first class while the Verbund sells a first-class
 * supplement to the Deutschlandticket for 5,30 EUR. The app cannot price any
 * Verbund tariff, so the row names the gap instead of staying silent - and
 * makes no promise, because the supplement, its zones and its price are the
 * Verbund's alone.
 */
const VERBUND_NOTE = (
	<>Verkehrsverb&uuml;nde k&ouml;nnen g&uuml;nstigere Aufpreise zum D-Ticket anbieten;
	diese kennt die App nicht.</>
)

/**
 * Whether this row's price buys a ticket or only the upgrade to first class.
 *
 * Null while the ladder is loading, after it failed, and when the ladder
 * describes a different fare than the one on the row - an unproven "this is only
 * a supplement" is as wrong as the silence it would replace, so the row states
 * neither until the answer is in.
 */
const matchingFirstClassOffer = (
	ladder: Async<FareOffer[]> | undefined,
	connection: Connection,
	hasBahnCard: boolean,
): FareOffer | null => {
	if (ladder?.kind !== 'ready') return null
	const matches = ladder.value
		.filter(offer => offer.firstClass && !offer.partial && !offer.isBahnCardOffer &&
			(hasBahnCard || offer.bahncardSaving === null) &&
			typeof (connection.fareQuotedPrice ?? connection.price) === 'number' &&
			Math.abs(offer.price - (connection.fareQuotedPrice ?? connection.price as number)) < 0.01)
		.sort((left, right) => hasBahnCard
			? Number(right.bahncardSaving !== null) - Number(left.bahncardSaving !== null)
			: 0)
	return matches[0] ?? null
}

const upgradeOnlyFrom = (
	ladder: Async<FareOffer[]> | undefined,
	connection: Connection,
	hasBahnCard: boolean,
): boolean | null => matchingFirstClassOffer(ladder, connection, hasBahnCard)?.requiresSecondClassTicket ?? null

const upgradeOfferFrom = (
	ladder: Async<FareOffer[]> | undefined,
	connection: Connection,
	hasBahnCard: boolean,
): FareOffer | null => {
	const offer = matchingFirstClassOffer(ladder, connection, hasBahnCard)
	return offer?.requiresSecondClassTicket ? offer : null
}

/** The cheapest whole ticket in one class, as the row's price anchor understands "price". */
const cheapestCompleteFare = (offers: FareOffer[], firstClass: boolean, hasBahnCard: boolean): number | null => {
	const ticket = offers
		.filter(offer => offer.firstClass === firstClass && !offer.partial && !offer.isBahnCardOffer &&
			(hasBahnCard || offer.bahncardSaving === null) && !offer.requiresSecondClassTicket)
		.sort((left, right) => left.price - right.price)[0]
	return ticket?.price ?? null
}

/**
 * The cheapest whole Flexpreis in one class, or null when DB sells none for
 * this train - a Play reviewer (1.16.2) wanted the day's cheapest flexible
 * ticket, which the Sparpreis anchor cannot show.
 */
const flexpreisOf = (offers: FareOffer[], firstClass: boolean, hasBahnCard: boolean): number | null => {
	const ticket = offers
		.filter(offer => /flexpreis/i.test(offer.name) && offer.firstClass === firstClass &&
			!offer.partial && !offer.isBahnCardOffer && (hasBahnCard || offer.bahncardSaving === null) &&
			!offer.requiresSecondClassTicket)
		.sort((left, right) => left.price - right.price)[0]
	return ticket?.price ?? null
}

const cheapestCompleteSecondClassFare = (offers: FareOffer[], hasBahnCard: boolean): number | null =>
	cheapestCompleteFare(offers, false, hasBahnCard)

/**
 * The key under which a journey DB listed without a fare waits for its price.
 *
 * DB answers some journeys - night trains above all - with no `abPreis` in the
 * day response and prices them only through `angebote/recon` (measured
 * 2026-09-07, Stuttgart Hbf -> Zagreb, EN 40237: no fare in the 19-24
 * interval, 49,90 from recon). The recon token is the identity, the class the
 * fare is asked in. A Deutschlandticket row has its own pricing path.
 */
const deferredFareKey = (connection: Connection): string | null =>
	connection.price === null && connection.deutschlandTicketCovered !== true && connection.refreshToken
		? `${connection.refreshToken}|${connection.firstClass === true ? '1' : '2'}`
		: null

/**
 * The day's intervals with every deferred fare in the state it is in: priced
 * once recon answered, pending while it is asked, and left unpriced - which the
 * filters then hide - once DB had no whole ticket for it.
 */
const withDeferredFares = (
	intervals: FareInterval[],
	fares: Record<string, Async<number>>,
): FareInterval[] => intervals.map(interval => {
	let changed = false
	const connections = interval.connections.map(connection => {
		const key = deferredFareKey(connection)
		if (key === null) return connection
		changed = true
		const state = fares[key]
		if (state?.kind === 'ready') return { ...connection, price: state.value }
		if (state?.kind === 'none' || state?.kind === 'error') return connection
		return { ...connection, pricePending: true }
	})
	return changed ? { ...interval, connections } : interval
})

const NO_INTERVALS: FareInterval[] = []

const verifiedOrNextCompleteFirstClass = (
	candidates: Connection[],
	ladders: Record<string, Async<FareOffer[]>>,
	keyOf: (connection: Connection) => string,
	hasBahnCard: boolean,
): { verified: Connection | null, next: Connection | null } => {
	for (const candidate of candidates) {
		const state = ladders[keyOf(candidate)]
		const verification = upgradeOnlyFrom(state, candidate, hasBahnCard)
		if (verification === false) return { verified: candidate, next: null }
		if (!state) return { verified: null, next: candidate }
		if (state.kind === 'loading') return { verified: null, next: null }
	}
	return { verified: null, next: null }
}

/**
 * The one extra connection the optional first-class request contributes.
 *
 * Choosing it takes THIS connection into the trip - it does not re-run the
 * search in first class. A re-run spent a whole second calendar (14 requests one
 * way, 28 for a round trip) to answer a question the traveller had already had
 * answered for the day in front of them, and threw away the second-class prices
 * they were comparing against.
 */
const FirstClassComparisonRow = ({
	connection, secondClassPrice, reference, upgradeOnly, upgradePrice, basePrice, baseLoading,
	usesDeutschlandTicket, replacesUpgrade, replacesUnknownUpgrade, outsideDeutschlandTicketFilter, verbundHint,
	expanded, selected, checking, delays, score,
	onToggle, onSelect, onRetry,
}: {
	connection: Connection
	secondClassPrice: number | null
	/**
	 * What `secondClassPrice` is: the same physical train in second class, the
	 * train the traveller chose, or the day's cheapest second-class fare.
	 */
	reference: 'same-train' | 'selection' | 'cheapest'
	/**
	 * DB sells this fare only as a supplement to a second-class ticket.
	 *
	 * Null while the fare ladder that answers it is still loading, or when it
	 * could not be loaded - in which case the price comparison is withheld rather
	 * than guessed at.
	 */
	upgradeOnly: boolean | null
	/** The supplement itself, before a required base fare is added. */
	upgradePrice: number | null
	/** Required second-class ticket, or null when unavailable/not needed. */
	basePrice: number | null
	baseLoading: boolean
	usesDeutschlandTicket: boolean
	replacesUpgrade: boolean
	replacesUnknownUpgrade: boolean
	outsideDeutschlandTicketFilter: boolean
	/**
	 * The day is Deutschlandticket-covered, so a Verkehrsverbund may sell a
	 * first-class supplement DB's fare cannot see (VERBUND_NOTE above).
	 */
	verbundHint: boolean
	expanded: boolean
	selected: boolean
	checking: boolean
	delays: DelayTable | null
	score: ConnectionScore | null
	onToggle: () => void
	onSelect: () => void
	onRetry: () => void
}) => {
	const difference = secondClassPrice === null ? null : (connection.price as number) - secondClassPrice
	const sameTrain = reference === 'same-train'
	const against = reference === 'same-train'
		? 'diesem Zug in der 2. Klasse'
		: reference === 'selection' ? 'deiner Auswahl' : 'der g\u00fcnstigsten Verbindung in der 2. Klasse'
	const comparison = difference === null
		? null
		: Math.abs(difference) < 0.01
			? `Gleicher Preis wie ${reference === 'same-train' ? 'dieser Zug in der 2. Klasse' : reference === 'selection' ? 'deine Auswahl' : 'die g\u00fcnstigste Verbindung in der 2. Klasse'}.`
			: difference > 0
				? reference === 'cheapest'
					? `${formatEuro(difference)} \u20ac mehr als die g\u00fcnstigste Verbindung in der 2. Klasse.`
					: `+${formatEuro(difference)} \u20ac gegen\u00fcber ${against}.`
				: reference === 'cheapest'
					? `${formatEuro(Math.abs(difference))} \u20ac g\u00fcnstiger als die g\u00fcnstigste Verbindung in der 2. Klasse.`
					: `${formatEuro(Math.abs(difference))} \u20ac g\u00fcnstiger als ${against.replace('diesem Zug', 'dieser Zug').replace('deiner Auswahl', 'deine Auswahl')}.`

	// An upgrade is not a ticket, so it has nothing to compare with: the traveller
	// pays this ON TOP of a second-class fare. Saying "5,09 EUR guenstiger" beside
	// it is the wrong number by the whole second-class ticket.
	const upgradeTotalKnown = upgradeOnly === false || (upgradeOnly === true &&
		(usesDeutschlandTicket || basePrice !== null))
	const totalChecking = checking || baseLoading
	const upgradeNote: React.ReactNode = upgradeOnly !== true || upgradePrice === null
		? upgradeOnly === null
			? checking
				? <>Die Tarifdetails werden gepr&uuml;ft.</>
				: <>DB konnte nicht best&auml;tigen, dass der angezeigte Betrag der Gesamtpreis ist.</>
			: null
		: usesDeutschlandTicket
			? <>D-Ticket + <span className="num">{formatEuro(upgradePrice)} {'\u20ac'}</span> Aufpreis.</>
			: basePrice !== null
				? <><span className="num">{formatEuro(basePrice)} {'\u20ac'}</span> Ticket der 2. Klasse
					{' + '}<span className="num">{formatEuro(upgradePrice)} {'\u20ac'}</span> Aufpreis.</>
				: baseLoading
					? <>Der Gesamtpreis wird gepr&uuml;ft.</>
					: <>Der Gesamtpreis konnte nicht ermittelt werden. {UPGRADE_NOTE}</>
	const base: React.ReactNode = upgradeOnly === true
		? upgradeNote
		: upgradeOnly === null
			? upgradeNote
			: <>{comparison}{comparison && upgradeOnly === false && ' Kompletter Fahrpreis, kein Aufpreis.'}</>
	// The search carries no comparison switch of its own any more (2026-08
	// redesign), so the row itself says where the setting lives - and that
	// choosing it takes this one connection rather than re-running the search.
	const note: React.ReactNode = (
		<>
			{base}
			{base !== null && ' '}
			{replacesUpgrade && <>Vollst&auml;ndiges Ticket; g&uuml;nstiger als Aufpreis plus Basisticket. </>}
			{replacesUnknownUpgrade && <>Vollst&auml;ndiges Ticket; der Gesamtpreis des Aufpreises ist unbekannt. </>}
			{outsideDeutschlandTicketFilter && <>Au&szlig;erhalb des D-Ticket-Filters. </>}
			{verbundHint && <>{VERBUND_NOTE}{' '}</>}
			{upgradeOnly !== null && <>
				Die Auswahl gilt nur f&uuml;r diese Verbindung. Den Vergleich &auml;nderst du im Profil.
			</>}
		</>
	)

	return (
		<ConnectionRow
			connection={connection}
			expanded={expanded}
			selected={selected}
			firstClass
			showClass
			className={`is-first-class-comparison${!upgradeTotalKnown ? ' is-upgrade-only' : ''}`}
			eyebrow={(
				<span className="best-mark is-first-class">
					{upgradeOnly === null
						? totalChecking ? 'Wird gepr\u00fcft' : 'Nicht best\u00e4tigt'
						: upgradeOnly === true
						? usesDeutschlandTicket
							? 'Aufpreis zum D-Ticket'
							: basePrice !== null
								? '1. Klasse gesamt'
								: baseLoading ? 'Wird gepr\u00fcft' : 'Nur Aufpreis'
						: sameTrain ? 'Gleicher Zug \u00b7 1. Klasse' : 'G\u00fcnstigste 1.-Klasse-Verbindung'}
				</span>
			)}
			delays={delays}
			score={score}
			{...(note ? { note } : {})}
			action={(
				<button
					type="button"
					className="chip-button"
					aria-pressed={selected}
					disabled={!upgradeTotalKnown && totalChecking}
					onClick={upgradeTotalKnown ? onSelect : onRetry}
				>
					{selected
						? 'Gew\u00e4hlt'
						: upgradeTotalKnown ? 'W\u00e4hlen' : totalChecking ? 'Wird gepr\u00fcft' : 'Erneut pr\u00fcfen'}
				</button>
			)}
			onToggle={onToggle}
		/>
	)
}

const DeutschlandTicketAlternativeRow = ({
	connection, expanded, selected, delays, score, onToggle, onSelect,
}: {
	connection: Connection
	expanded: boolean
	selected: boolean
	delays: DelayTable | null
	score: ConnectionScore | null
	onToggle: () => void
	onSelect: () => void
}) => (
	<ConnectionRow
		connection={connection}
		expanded={expanded}
		selected={selected}
		firstClass={false}
		className="is-station-comparison is-dticket-alternative"
		eyebrow={<span className="best-mark is-first-class">Alternative ohne D-Ticket</span>}
		note={<>Au&szlig;erhalb des D-Ticket-Filters. Der Preis gilt f&uuml;r die ganze Verbindung.</>}
		delays={delays}
		score={score}
		action={(
			<button
				type="button"
				className="chip-button"
				aria-pressed={selected}
				onClick={onSelect}
			>
				{selected ? 'Gew\u00e4hlt' : 'W\u00e4hlen'}
			</button>
		)}
		onToggle={onToggle}
	/>
)

/**
 * The cheapest connection to or from the SECOND station the traveller named.
 *
 * Deliberately the same anatomy as the first-class comparison above: a tinted
 * surface and a named heading, never a coloured left edge, and it SELECTS
 * rather than linking out - booking one leg straight from the list is how a
 * traveller buys half a round trip.
 *
 * Unlike the first-class row this comparison needs no fare ladder: both fares
 * are complete tickets to two different places, so the difference between them
 * is real money rather than a supplement. The one thing that could make it a
 * lie is a partial fare, and `alternativeBest` refuses those.
 */
const StationComparisonRow = ({
	connection, stop, namedStop, arrival, namedPrice, firstClass, expanded, selected,
	deutschlandTicketUnchecked, delays, score, onToggle, onSelect,
}: {
	connection: Connection
	/** The second station, as the traveller typed it. */
	stop: Station
	/** The station the search named, which this is compared against. */
	namedStop: Station
	/** True when the second station is where the journey ENDS, false when it starts. */
	arrival: boolean
	/**
	 * The day's cheapest complete fare on the named route.
	 *
	 * Null when the day's own cheapest is partial, and then no comparison is
	 * made - the same rule the grid follows.
	 */
	namedPrice: number | null
	/** The class the SEARCH used; this row never changes it. */
	firstClass: boolean
	/** The shown fare has not yet been checked against the traveller's D-Ticket. */
	deutschlandTicketUnchecked: boolean
	expanded: boolean
	selected: boolean
	delays: DelayTable | null
	score: ConnectionScore | null
	onToggle: () => void
	onSelect: () => void
}) => {
	const preposition = arrival ? 'nach' : 'ab'
	const difference = namedPrice === null ? null : (connection.price as number) - namedPrice
	const differenceNote = difference === null
		? null
		: Math.abs(difference) < 0.01
			? `Gleicher Preis wie ${preposition} ${namedStop.name}.`
			: difference > 0
				? `${formatEuro(difference)} \u20ac mehr als ${preposition} ${namedStop.name}.`
				: `${formatEuro(Math.abs(difference))} \u20ac weniger als ${preposition} ${namedStop.name}.`
	const note: React.ReactNode = (
		<>
			G&uuml;nstigste {arrival ? 'zum zweiten Ziel' : 'vom zweiten Start'}.
			{differenceNote && <> {differenceNote}</>}
			{deutschlandTicketUnchecked && <> Preis ohne D-Ticket. Pr&uuml;fe die Abdeckung nach der Auswahl in der &Uuml;bersicht.</>}
		</>
	)

	return (
		<ConnectionRow
			connection={connection}
			expanded={expanded}
			selected={selected}
			firstClass={firstClass}
			className="is-station-comparison"
			eyebrow={(
				<span className="best-mark is-first-class">
					{/* The station itself stands in the train line ("nach Lueneburg"); the
					    chip stays one short label so it never wraps (2026-09 audit, C2). */}
					{arrival ? 'Zweites Ziel' : 'Zweiter Start'}
				</span>
			)}
			trainNote={<>{preposition} {stop.name}</>}
			delays={delays}
			score={score}
			note={note}
			action={(
				<button
					type="button"
					className="chip-button"
					aria-pressed={selected}
					onClick={onSelect}
				>
					{selected ? 'Gew\u00e4hlt' : 'W\u00e4hlen'}
				</button>
			)}
			onToggle={onToggle}
		/>
	)
}

export const ConnectionPicker = ({
	cell, api, operators, origin, destination, alternative, filters, options, compareFirstClass,
	selected, selectedTrip, watched, offerWatch, notBefore, hideTitle, onAvailability,
	existingTicket,
	sort: sortProp, onSort,
	onSelect, onSelectTrip, onWatchDay, onFilters, onEditDay, editDayLabel = 'Tag \u00e4ndern', direction,
}: {
	cell: CalendarCell
	api: DbApi
	/** Competing operators to offer alongside DB. Empty disables the feature. */
	operators: OperatorProvider[]
	origin: Station
	destination: Station
	/**
	 * The same day to or from the SECOND station the traveller named, when they
	 * named one.
	 *
	 * One day request, spent when a day is opened rather than once per day of the
	 * grid - the same trade the first-class comparison makes below. Absent for
	 * the overwhelming majority of searches, which name one station.
	 */
	alternative?: { origin: Station, destination: Station }
	filters: FareFilters
	options: FareOptions
	/** Add one day request for the cheapest first-class connection. */
	compareFirstClass: boolean
	ownsDeutschlandTicket: boolean
	/** The connection currently chosen for this leg, if the traveller has one. */
	selected: Connection | null
	/** Existing-ticket mode removes fare decisions from this train choice. */
	existingTicket?: ExistingTicket
	/** The competing departure chosen for this leg, when one was. */
	selectedTrip: OperatorTrip | null
	/** This exact day already has a watch on this route. */
	watched: boolean
	/**
	 * Whether to offer watching this day at all.
	 *
	 * False for a day the traveller NAMED in the search: the card below the flow
	 * already offers exactly that, and for a round trip it offers both named days
	 * in one tap. Two buttons a screen apart doing the same thing is not twice
	 * the affordance, it is a question about whether they differ.
	 */
	offerWatch: boolean
	/**
	 * The instant this leg may not leave before - the outbound's ARRIVAL, when a
	 * return has been put on the same day.
	 *
	 * Applies to the list, recommendations, provider rows and counts. A return
	 * before this instant cannot be chosen and must not appear as an option.
	 */
	notBefore?: string
	/** Whether the loaded, filtered list offers any connection for this leg. */
	onAvailability?: (available: boolean) => void
	/** The Zug step renders its own day heading; the picker then repeats none. */
	hideTitle?: boolean
	/** `null` when the current choice stopped being valid and nothing replaces it. */
	onSelect: (connection: Connection | null) => void
	onSelectTrip: (trip: OperatorTrip | null) => void
	onWatchDay: (isoDay: string) => void
	/**
	 * Lets the picker own the Filter action in its day heading and the filter
	 * sheet behind it. The filters act HERE - they narrow the list on screen
	 * without another request - which is why the control moved in from the flow.
	 * Absent (manual journey add), no filter surface renders at all.
	 */
	onFilters?: (next: FareFilters) => void
	/** "Tag aendern" in the day heading; the flow decides where back leads. */
	onEditDay?: () => void
	/** Fixed dates edit the form; flexible ranges edit the selected day. */
	editDayLabel?: string
	/** Which way a round trip is going, named once in the day head. */
	direction?: 'outbound' | 'inbound'
	/** The order to list in, when the caller keeps one across days and searches. */
	sort?: PickerSort
	onSort?: (next: PickerSort) => void
}) => {
	/*
	 * The order is the caller's when the caller keeps one, exactly as the filters
	 * are. This picker is remounted for every opened day (`key` in TripFlow), so
	 * an order held here alone was forgotten on the way to the next day, let
	 * alone the next search: "Wenn man nicht die empfohlene Sortierung will, muss
	 * man manuell jedes mal wieder umstellen" (Play review, 1.15.0).
	 */
	const [ownSort, setOwnSort] = useState<PickerSort>(sortProp ?? 'recommended')
	const sort = existingTicket ? 'recommended' : sortProp ?? ownSort
	const setSort = (next: PickerSort): void => {
		setOwnSort(next)
		onSort?.(next)
	}
	const [sortOpen, setSortOpen] = useState(false)
	/**
	 * The filter sheet's own copy of the filters (2026-08 design). The list
	 * changes when "n Verbindungen zeigen" is tapped, not on every keystroke,
	 * and the count in that button is what the draft would show - so closing
	 * the sheet any other way throws the draft away.
	 */
	const [draftFilters, setDraftFilters] = useState<FareFilters | null>(null)
	const [draftFiltersValid, setDraftFiltersValid] = useState(true)
	// Six rows first; the rest is one tap away rather than silently cut. Six is
	// a screen's worth - twelve made the reveal button unreachable in practice.
	const [openKey, setOpenKey] = useState<string | null>(null)
	const [ladders, setLadders] = useState<Record<string, Async<FareOffer[]>>>({})
	const [fromTime, setFromTime] = useState<string | null>(null)
	// Two fast taps both read the same state snapshot, so a state check cannot
	// stop the second request. A ref is mutated synchronously and can.
	const inFlight = useRef<Record<string, true>>({})
	// A day restored from the stored summary knows its prices but not its trains.
	const [loaded, setLoaded] = useState<FareInterval[] | null>(null)
	const [loading, setLoading] = useState(false)
	const [loadError, setLoadError] = useState<string | null>(null)
	const [firstClassIntervals, setFirstClassIntervals] = useState<FareInterval[] | null>(null)
	const [firstClassLoading, setFirstClassLoading] = useState(false)
	const [firstClassError, setFirstClassError] = useState(false)
	const [firstClassAttempt, setFirstClassAttempt] = useState(0)
	const [firstClassBaseFares, setFirstClassBaseFares] = useState<Record<string, Async<number>>>({})
	const [upgradeBaseFares, setUpgradeBaseFares] = useState<Record<string, Async<number>>>({})
	const [baseFareAttempt, setBaseFareAttempt] = useState(0)
	/** Fares DB delivers only on request, by `deferredFareKey`; see `withDeferredFares`. */
	const [deferredFares, setDeferredFares] = useState<Record<string, Async<number>>>({})
	const [paidIntervals, setPaidIntervals] = useState<FareInterval[] | null>(null)
	const [paidLoading, setPaidLoading] = useState(false)
	const [paidError, setPaidError] = useState(false)
	const [paidAttempt, setPaidAttempt] = useState(0)
	const [alternativeIntervals, setAlternativeIntervals] = useState<FareInterval[] | null>(null)
	const [alternativeLoading, setAlternativeLoading] = useState(false)
	const [alternativeError, setAlternativeError] = useState(false)
	const [alternativeAttempt, setAlternativeAttempt] = useState(0)
	const anyDeutschlandTicket = hasDeutschlandTicket(options.travellers)
	const allDeutschlandTicket = allTravellersHaveDeutschlandTicket(options.travellers)
	const hasBahnCard = options.travellers.some(traveller => traveller.bahncard !== null)
	/*
	 * An ICE-only search probes only the verified Rostock-Stralsund section.
	 *
	 * DB does not honour `nurDeutschlandTicketVerbindungen` against a product
	 * selection with nothing covered in it - it answers the same unpriced ICEs -
	 * and the guard below rejects every one. Sending it anyway was one wasted
	 * request per opened day, against the budget in `bahnsparer-db-api.md`.
	 */
	const probeDeutschlandTicket = !existingTicket && anyDeutschlandTicket &&
		deutschlandTicketCanCover(options.products, origin.id, destination.id)
	const [dticketIntervals, setDticketIntervals] = useState<FareInterval[] | null>(null)
	// True from the FIRST render whenever the probe will run: effects fire after
	// paint, so starting at false let the ordinary fares render for a frame and
	// then flip to 0,00 once the probe answered - the flicker a tester reported
	// on 2026-08-20. The strip and the list below hold back while this is true.
	const [dticketLoading, setDticketLoading] = useState(
		probeDeutschlandTicket && !options.deutschlandTicketOnly,
	)

	/*
	 * The day's competing departures.
	 *
	 * One request, on the same terms as the DB day detail: only where the
	 * corridor resolves from the shipped list, and only for a party this can
	 * express. A route Flix does not serve costs nothing and shows nothing.
	 */
	const [operatorTrips, setOperatorTrips] = useState<OperatorTrip[]>([])
	const [operatorsLoading, setOperatorsLoading] = useState(false)
	const active = useMemo(
		() => activeOperators(operators, origin, destination, options, filters.hiddenOperators, 'dayList'),
		[operators, origin, destination, options, filters.hiddenOperators],
	)
	const omittedOperators = useMemo(
		() => blockedOperators(operators, origin, destination, options, filters.hiddenOperators, 'dayList')
			.map(entry => operatorOmissionMessage(entry.name, entry.blocker, entry.reason)),
		[operators, origin, destination, options, filters.hiddenOperators],
	)
	const passesOperatorFilter = useMemo(
		() => (connection: Connection): boolean =>
			!connectionMatchesHiddenOperator(connection, operators, filters.hiddenOperators),
		[filters.hiddenOperators, operators],
	)

	useEffect(() => {
		let cancelled = false
		setOperatorTrips([])
		if (active.length === 0) { setOperatorsLoading(false); return }
		setOperatorsLoading(true)
		void allTrips(active, cell.isoDay, options)
			.then(trips => { if (!cancelled) setOperatorTrips(trips) })
			// Silence is right here: the DB list is the answer the traveller asked
			// for, and it must not carry an error about a second operator.
			.catch(() => { if (!cancelled) setOperatorTrips([]) })
			.finally(() => { if (!cancelled) setOperatorsLoading(false) })
		return () => { cancelled = true }
	}, [active, cell.isoDay, options])

	const needsDetail = cell.fromCache === true && loaded === null
	// Compare instants across midnight and Berlin's repeated hour at DST end.
	const earliest = notBefore === undefined ? null : new Date(notBefore).getTime()
	const usable = useMemo(() => (connection: { departure: string }): boolean =>
		earliest === null || new Date(connection.departure).getTime() >= earliest,
	[earliest])
	useEffect(() => {
		if (selectedTrip !== null && !usable(selectedTrip)) onSelectTrip(null)
	}, [onSelectTrip, selectedTrip, usable])
	const suppliedIntervals = loaded ?? cell.intervals ?? NO_INTERVALS
	// An unknown calendar total must not remove the journey from the opened
	// day's existing tariff-verification flow. Its original amount remains an
	// explicitly unconfirmed quote until that flow establishes the whole ticket.
	const baseIntervals = useMemo(() => options.firstClass ? suppliedIntervals.map(interval => ({
		...interval,
		connections: interval.connections.map(connection => connection.price === null &&
			typeof connection.fareQuotedPrice === 'number'
			? { ...connection, price: connection.fareQuotedPrice, firstClassFareChecked: false } : connection),
	})) : suppliedIntervals, [suppliedIntervals, options.firstClass])
	/*
	 * The day as DB answered it, plus the fares DB only delivers on request.
	 * Everything below - the D-Ticket merge, filters, counts, marks - reads
	 * this list, so a night train that arrived without a price is one row
	 * throughout: "Preis wird geprueft" first, its fare once recon answered.
	 * A Deutschlandticket-only day prices nothing here; it has its own path.
	 */
	const intervals = useMemo(
		() => (options.deutschlandTicketOnly ? baseIntervals : withDeferredFares(baseIntervals, deferredFares)),
		[baseIntervals, deferredFares, options.deutschlandTicketOnly],
	)
	const { table: delays, model, arrivalWindowModel } = useScoreSource()

	useEffect(() => {
		let cancelled = false
		setDticketIntervals(null)
		if (!probeDeutschlandTicket || options.deutschlandTicketOnly) {
			setDticketLoading(false)
			return
		}
		setDticketLoading(true)
		// Through the session pool, like every other foreground request. These
		// three - the D-Ticket probe, the day detail and the first-class
		// comparison - used to go straight at DB, so opening a handful of days
		// spent requests the calendar's own backoff never saw.
		void foregroundPool().run(() => api.bestPriceForDay(origin.id, destination.id, cell.isoDay, {
			...options,
			deutschlandTicketOnly: true,
		}))
			.then(day => { if (!cancelled) setDticketIntervals(day.intervals) })
			.catch(() => { if (!cancelled) setDticketIntervals([]) })
			.finally(() => { if (!cancelled) setDticketLoading(false) })
		return () => { cancelled = true }
	}, [probeDeutschlandTicket, api, cell.isoDay, destination.id, options, origin.id])

	const combinedIntervals = useMemo(() => {
		if (options.deutschlandTicketOnly) {
			return confirmedDeutschlandTicketIntervals(intervals, allDeutschlandTicket, options.firstClass)
		}
		if (!dticketIntervals) {
			/*
			 * Returning from the overview remounts this picker and starts the
			 * D-Ticket request again. Keep the explicit covered choice in the
			 * candidate set while that request is pending; the normal day response
			 * cannot contain its null-price row and would otherwise replace it.
			 */
			if (!anyDeutschlandTicket || selected?.deutschlandTicketCovered !== true ||
				!canRetainDeutschlandTicketCoverage(selected)) return intervals
			const withoutSelected = intervals.map(interval => ({
				...interval,
				connections: interval.connections.filter(connection =>
					!samePhysicalConnection(connection, selected)),
			}))
			return [...withoutSelected, {
				from: selected.departure,
				to: selected.arrival,
				price: selected.price,
				isBest: selected.price === 0,
				partial: selected.hasPartialPrice,
				connections: [selected],
			}]
		}
		const ordinary = intervals.flatMap(interval => interval.connections)
		const covered: Connection[] = []
		for (const found of dticketIntervals.flatMap(interval => interval.connections)) {
			if (covered.some(existing => samePhysicalConnection(existing, found))) continue
			const ordinaryMatch = ordinary.find(existing => samePhysicalConnection(existing, found))
			// The endpoint flag is necessary but not sufficient evidence. A stale,
			// mirrored or malformed response must never relabel an unreleased ICE
			// or unknown product as a zero-euro Deutschlandticket connection.
			if (!canConfirmDeutschlandTicketCoverage(found, ordinaryMatch ?? null)) continue
			covered.push({
				...(ordinaryMatch ?? found),
				price: allDeutschlandTicket ? 0 : null,
				hasPartialPrice: false,
				deutschlandTicketCovered: true,
				deutschlandTicketReferencePrice: ordinaryMatch?.price ?? null,
			})
		}
		if (covered.length === 0) return intervals
		const withoutCoveredDuplicates = intervals.map(interval => ({
			...interval,
			connections: interval.connections.filter(connection =>
				!covered.some(found => samePhysicalConnection(found, connection))),
		}))
		return [...withoutCoveredDuplicates, {
			from: `${cell.isoDay}T00:00:00`,
			to: `${cell.isoDay}T24:00:00`,
			price: allDeutschlandTicket ? 0 : null,
			isBest: allDeutschlandTicket,
			partial: false,
			connections: covered,
		}]
	}, [
		allDeutschlandTicket, anyDeutschlandTicket, cell.isoDay, dticketIntervals, intervals,
		options.deutschlandTicketOnly, options.firstClass, selected,
	])
	const listIntervals = useMemo(() => earliest === null ? combinedIntervals :
		combinedIntervals.map(interval => ({
			...interval,
			connections: interval.connections.filter(usable),
		})),
	[combinedIntervals, earliest, usable])

	/**
	 * Whether the probe confirmed cover anywhere on this day.
	 *
	 * This is what makes a Verkehrsverbund first-class supplement even possible,
	 * so it is what gates VERBUND_NOTE on the comparison row - a day with no
	 * covered connection has nothing the supplement could ride on.
	 */
	const dayCoveredByDeutschlandTicket = useMemo(
		() => listIntervals.some(interval =>
			interval.connections.some(connection => connection.deutschlandTicketCovered === true)),
		[listIntervals],
	)

	useEffect(() => {
		if (cell.fromCache !== true) return
		let cancelled = false
		setLoading(true)
		setLoadError(null)
		void foregroundPool().run(() => api.bestPriceForDay(origin.id, destination.id, cell.isoDay, options))
			.then(day => { if (!cancelled) setLoaded(day.intervals) })
			.catch(error => { if (!cancelled) setLoadError(errorOf(error)) })
			.finally(() => { if (!cancelled) setLoading(false) })
		return () => { cancelled = true }
	}, [api, cell.isoDay, cell.fromCache, origin.id, destination.id, options])

	useEffect(() => {
		let cancelled = false
		setFirstClassIntervals(null)
		setFirstClassError(false)
		if (!compareFirstClass || options.firstClass) {
			setFirstClassLoading(false)
			return
		}
		setFirstClassLoading(true)
		void foregroundPool()
			.run(() => api.bestPriceForDay(origin.id, destination.id, cell.isoDay, {
				...options,
				firstClass: true,
				deutschlandTicketOnly: false,
			}))
			.then(day => { if (!cancelled) setFirstClassIntervals(day.intervals) })
			.catch(() => { if (!cancelled) setFirstClassError(true) })
			.finally(() => { if (!cancelled) setFirstClassLoading(false) })
		return () => { cancelled = true }
	}, [api, cell.isoDay, compareFirstClass, destination.id, firstClassAttempt, options, origin.id])

	useEffect(() => {
		let cancelled = false
		setPaidIntervals(null)
		setPaidError(false)
		if (!options.deutschlandTicketOnly) {
			setPaidLoading(false)
			return
		}
		setPaidLoading(true)
		void foregroundPool()
			.run(() => api.bestPriceForDay(origin.id, destination.id, cell.isoDay, {
				...options,
				firstClass: false,
				deutschlandTicketOnly: false,
			}))
			.then(day => { if (!cancelled) setPaidIntervals(day.intervals) })
			.catch(() => { if (!cancelled) setPaidError(true) })
			.finally(() => { if (!cancelled) setPaidLoading(false) })
		return () => { cancelled = true }
	}, [api, cell.isoDay, destination.id, options, origin.id, paidAttempt])

	/*
	 * The second station's own day, and the whole cost of the feature.
	 *
	 * ONE request, spent here rather than in the calendar. Scanning both stations
	 * doubles the leg count, and a 14-day round trip then asks ~57 questions in
	 * one burst - the measured point where DB's token bucket empties and answers
	 * 429 (bahnsparer-db-api.md). Asked when a day is OPENED, the same trade the
	 * first-class comparison above makes, the traveller pays for the comparison
	 * only on the days they are actually considering.
	 */
	const alternativeOriginId = alternative?.origin.id
	const alternativeDestinationId = alternative?.destination.id
	/*
	 * What has already been asked, so the question is asked ONCE.
	 *
	 * A ref, for the same reason the fare ladder above uses one: a state check
	 * cannot stop a second run that reads the same snapshot, and React's own
	 * development double-invocation is exactly that. The whole case for pricing
	 * the second station per opened day rather than per calendar day is a
	 * request budget, so spending two requests where the design promises one
	 * would give the promise away.
	 */
	const alternativeAsked = useRef<string | null>(null)
	useEffect(() => {
		/*
		 * This one ordinary request cannot prove what a Deutschlandticket covers.
		 * The comparison row therefore qualifies its fare as "ohne D-Ticket" and
		 * sends the traveller to the existing coverage check after selection.
		 */
		if (!alternativeOriginId || !alternativeDestinationId) {
			alternativeAsked.current = null
			setAlternativeIntervals(null)
			setAlternativeError(false)
			setAlternativeLoading(false)
			return
		}
		const asking = JSON.stringify([
			alternativeOriginId, alternativeDestinationId, cell.isoDay, alternativeAttempt, options,
		])
		if (alternativeAsked.current === asking) return
		alternativeAsked.current = asking

		setAlternativeIntervals(null)
		setAlternativeError(false)
		setAlternativeLoading(true)
		/*
		 * The answer is claimed by the ref rather than by a per-run `cancelled`
		 * flag. A teardown flag would be set by the very re-run the guard above
		 * suppresses, and would then throw away the one request in flight - the
		 * row rendered empty for a day it had already paid for.
		 */
		void foregroundPool()
			.run(() => api.bestPriceForDay(alternativeOriginId, alternativeDestinationId, cell.isoDay, options))
			.then(day => { if (alternativeAsked.current === asking) setAlternativeIntervals(day.intervals) })
			.catch(() => { if (alternativeAsked.current === asking) setAlternativeError(true) })
			.finally(() => { if (alternativeAsked.current === asking) setAlternativeLoading(false) })
		// The two ids rather than the object: a parent that rebuilds the pair each
		// render would otherwise re-ask for the same day on every keystroke.
	}, [api, cell.isoDay, alternativeAttempt, alternativeOriginId, alternativeDestinationId, options])

	// The shortest journey offered this day, which the comfort score's Reisezeit
	// term is measured against. Against the day's own best rather than against
	// the clock: four hours is a good Berlin-Muenchen and a terrible
	// Berlin-Potsdam, and only the day's list knows which this is.
	const fastest = useMemo(() => {
		const durations = intervals
			.flatMap(interval => interval.connections)
			.map(connection => connection.durationMs)
			.filter(duration => duration > 0)
		return durations.length ? Math.min(...durations) : undefined
	}, [intervals])

	// One lookup, shared by the filter, the sort and the rows, so the three can
	// never disagree about how punctual a connection is. It is `weakestLeg`
	// itself rather than a copy of it: the same figure used to be derived in two
	// places, and two derivations of one number drift.
	const punctualOf = useMemo(
		() => (connection: Connection) => weakestLeg(connection, delays),
		[delays],
	)

	// The scores, once per CONNECTION, not once per call. The score sort and the
	// minScore filter both call this inside comparators and predicates, so
	// without the cache one render evaluates the tree model O(n log n) times -
	// invisible on a laptop, a visible stall on an older phone. The WeakMap
	// lives inside the memo, so any change to the table, the model or the list
	// context drops the whole cache with the closure.
	const scoreOf = useMemo(
		() => {
			const cache = new WeakMap<Connection, ConnectionScore | null>()
			return (connection: Connection): ConnectionScore | null => {
				if (!delays || !model) return null
				const hit = cache.get(connection)
				if (hit !== undefined) return hit
				const value = scoreConnection(connection, delays, model, arrivalWindowModel ?? undefined)
				cache.set(connection, value)
				return value
			}
		},
		[delays, model, arrivalWindowModel, options.firstClass, fastest],
	)

	const scoreValueOf = useMemo(
		() => (connection: Connection): number | null => scoreOf(connection)?.reliability ?? null,
		[scoreOf],
	)
	const transferValueOf = useMemo(
		() => {
			const cache = new WeakMap<Connection, number | null>()
			return (connection: Connection): number | null => {
				if (connection.changes === 0) return 1
				const hit = cache.get(connection)
				if (hit !== undefined) return hit
				if (!delays || !model) return null
				const probabilities = legTransferProbabilities(connection.legs, delays, model)
				let value: number | null = probabilities.length > 0 ? 1 : null
				for (const probability of probabilities) {
					if (probability === null) { value = null; break }
					value = Math.min(value ?? probability, probability)
				}
				cache.set(connection, value)
				return value
			}
		},
		[delays, model],
	)
	const selectionLoadedSeparately = selected !== null && (
		(selected.firstClass === true && !options.firstClass) ||
		selected.endpoints !== undefined ||
		(options.deutschlandTicketOnly && selected.deutschlandTicketCovered !== true)
	)
	/**
	 * A connection priced in the class the search did NOT ask for.
	 *
	 * Normally the one the traveller chose from the comparison row. Such a fare
	 * must never be ranked as a second-class answer or tagged "2. Klasse" just
	 * because the search was.
	 *
	 * The booking link has read the class off the CONNECTION since the comparison
	 * row existed (`legHref` in TripSummary); this is the same rule, at the sites
	 * that display and match rather than the one that books.
	 */
	const comparisonClass = (connection: Connection): boolean =>
		connection.firstClass === true && !options.firstClass

	// DB can expose one physical journey under two product aliases, for example
	// IC 184 and RE 50184 with the same times, changes and fare. The train labels
	// therefore belong to the UI identity as well: otherwise React reuses the
	// removed alias row and can leave its old "Gewaehlt" state on screen.
	const keyOf = (connection: Connection): string => JSON.stringify([
		connection.departure,
		connection.arrival,
		connection.changes,
		connection.price,
		connection.firstClass,
		connection.legs.map(item => [
			item.from,
			item.to,
			item.departure,
			item.arrival,
			item.line,
			item.product,
			item.category,
			item.number,
		]),
	])

	const operatorFilteredIntervals = useMemo(
		() => filterHiddenOperatorIntervals(listIntervals, operators, filters.hiddenOperators),
		[filters.hiddenOperators, listIntervals, operators],
	)
	const filteredConnections = filterConnections(
		operatorFilteredIntervals, filters, options.firstClass, punctualOf, scoreValueOf,
	)
	// Tagesbestpreis can repeat the exact same connection in several fare
	// intervals. Rendering those copies with the same React key leaves stale rows
	// behind after a sort, so the visible percentages no longer follow the order
	// the comparator produced. One UI identity must become exactly one row.
	const all = [...new Map(filteredConnections.map(connection => [keyOf(connection), connection])).values()]

	/*
	 * Ask DB for the fares it withheld from the day response - one recon per
	 * unpriced journey, for the opened day only, through the session pool like
	 * every other foreground request (`bahnsparer-db-api.md`). The ladder recon
	 * returns is the one the row's "Alle Tarife" and the booking step would ask
	 * for again, so it is kept under the row's priced key.
	 */
	useEffect(() => {
		if (existingTicket || options.deutschlandTicketOnly) return
		for (const connection of baseIntervals.flatMap(interval => interval.connections)) {
			if (!usable(connection)) continue
			const key = deferredFareKey(connection)
			if (key === null || deferredFares[key] || inFlight.current[`deferred:${key}`]) continue
			inFlight.current[`deferred:${key}`] = true
			setDeferredFares(current => ({ ...current, [key]: { kind: 'loading' } }))
			const firstClass = connection.firstClass ?? options.firstClass
			void foregroundPool().run(() => api.fareLadder(
				connection.refreshToken as string,
				connection.departure,
				{ ...options, firstClass, deutschlandTicketOnly: false },
			))
				.then(offers => {
					const price = cheapestCompleteFare(offers, firstClass, hasBahnCard)
					setDeferredFares(current => ({
						...current,
						[key]: price === null ? { kind: 'none' } : { kind: 'ready', value: price },
					}))
					if (price !== null) {
						setLadders(current => ({
							...current,
							[keyOf({ ...connection, price })]: { kind: 'ready', value: offers },
						}))
					}
				})
				.catch(error => {
					setDeferredFares(current => ({ ...current, [key]: { kind: 'error', message: errorOf(error) } }))
				})
				.finally(() => { delete inFlight.current[`deferred:${key}`] })
		}
		// `keyOf` is recreated each render and only formats the row identity.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [api, baseIntervals, deferredFares, existingTicket, hasBahnCard, options, usable])
	/*
	 * The list's own answer to a missed change (2026-09-05 audit, 6b): the
	 * earliest train in this day's list leaving the change station after the
	 * booked one, and when that connection arrives. No request - every row here
	 * is already loaded.
	 */
	const onwardAfterMiss = (station: string, afterDeparture: string): { departure: string, arrival: string } | null => {
		let best: { departure: string, arrival: string } | null = null
		for (const candidate of all) {
			for (const leg of candidate.legs) {
				if (leg.product === 'WALK' || leg.from !== station || leg.departure <= afterDeparture) continue
				if (!best || leg.departure < best.departure) best = { departure: leg.departure, arrival: candidate.arrival }
			}
		}
		return best
	}
	const pricedAll = all.filter((connection): connection is Connection & { price: number } =>
		typeof connection.price === 'number')
	/*
	 * The window the strip is showing as picked.
	 *
	 * The chip is labelled with a range and now filters like one. It used to keep
	 * every departure from that minute to the end of the day, which made the
	 * earliest chip change nothing at all and left the list looking untouched -
	 * "Wenn ich auf einen klicke, passiert nichts" (Play review, 1.15.0).
	 */
	const pickedWindow = useMemo(
		() => (fromTime ? intervals.find(interval => interval.from === fromTime) ?? null : null),
		[fromTime, intervals],
	)
	const timeFiltered = pickedWindow
		? all.filter(connection => inWindow(connection, pickedWindow))
		: all

	const selectedKey = selected ? keyOf(selected) : null
	const matchesSelected = (candidate: Connection): boolean =>
		selectedKey !== null && (
			keyOf(candidate) === selectedKey ||
			(selected?.firstClass === true && candidate.firstClass === true &&
				samePhysicalConnection(candidate, selected)) ||
			(selected?.deutschlandTicketCovered === true &&
				candidate.deutschlandTicketCovered === true &&
				samePhysicalConnection(candidate, selected))
		)
	const selectedListKey = selected
		? keyOf(all.find(matchesSelected) ?? selected)
		: null
	const selectedTripKey = selectedTrip ? tripKey(selectedTrip) : null

	/*
	 * Where the competing departures sit in the list.
	 *
	 * Price and departure are questions an operator trip can answer, so it is
	 * ranked among the DB rows on those - which is the whole point of putting it
	 * in this list rather than beside it. Duration likewise.
	 *
	 * Occupancy, waiting time and punctuality are DB data this app does not have
	 * for another operator. Ranking a trip by a figure it does not carry would
	 * be an invented position, so under those sorts the trips keep the list but
	 * follow the DB rows, under a line that says why.
	 */
	const RANKABLE: PickerSort[] = ['price', 'departure', 'duration']
	const interleaved = RANKABLE.includes(sort)
	const tripRank = (trip: OperatorTrip): number => {
		if (sort === 'departure') return new Date(trip.departure).getTime()
		if (sort === 'duration') return trip.durationMs
		return trip.price
	}
	const connectionRank = (connection: Connection): number => {
		if (sort === 'departure') return new Date(connection.departure).getTime()
		if (sort === 'duration') return connection.durationMs
		return connection.price ?? Number.POSITIVE_INFINITY
	}
	const firstClassCandidates = useMemo(() => {
		if (firstClassIntervals === null) return []
		return filterConnections(firstClassIntervals, filters, true, punctualOf, scoreValueOf)
			.filter(connection =>
				passesOperatorFilter(connection) &&
				connection.hasPartialPrice === false &&
				(earliest === null || new Date(connection.departure).getTime() >= earliest) &&
				inWindow(connection, pickedWindow))
			.map(connection => ({ ...connection, firstClass: true }))
	}, [earliest, filters, firstClassIntervals, pickedWindow, passesOperatorFilter, punctualOf, scoreValueOf])
	const firstClassBest = useMemo(() => {
		const best = recommendConnection(firstClassCandidates, scoreValueOf)?.cheapest ?? null
		// A partial fare cannot be compared with the complete 2nd-class fare. The
		// optional request may still return one, but the overview deliberately omits it.
		// Tagged here rather than trusted from the response: this row exists
		// BECAUSE the request asked for first class, and the flag is what carries
		// that fact into the fare ladder below and into the booking link if the
		// traveller chooses it.
		return best
	}, [firstClassCandidates, scoreValueOf])
	const firstClassLongDistanceCandidates = useMemo(() => {
		if (!firstClassBest) return []
		return firstClassCandidates.filter(connection =>
			!samePhysicalConnection(connection, firstClassBest) &&
			connection.legs.some(leg => LONG_DISTANCE_PRODUCTS.some(product => product === leg.product)))
			.sort((left, right) => ((left.price ?? Number.POSITIVE_INFINITY) -
				(right.price ?? Number.POSITIVE_INFINITY)) || (left.durationMs - right.durationMs))
	}, [firstClassBest, firstClassCandidates])
	const firstClassKey = firstClassBest ? `first-class:${keyOf(firstClassBest)}` : ''
	const paidCandidates = useMemo(() => {
		if (paidIntervals === null) return null
		const coveredConnections = listIntervals.flatMap(interval => interval.connections)
			.filter(connection => connection.deutschlandTicketCovered === true)
		return filterConnections(paidIntervals, filters, false, punctualOf, scoreValueOf)
			.filter(connection =>
				passesOperatorFilter(connection) &&
				connection.hasPartialPrice === false &&
				!coveredConnections.some(covered => samePhysicalConnection(covered, connection)) &&
				(earliest === null || new Date(connection.departure).getTime() >= earliest) &&
				inWindow(connection, pickedWindow))
	}, [
		earliest, filters, pickedWindow, listIntervals, paidIntervals, passesOperatorFilter,
		punctualOf, scoreValueOf,
	])
	const paidBest = useMemo(() => {
		const best = paidCandidates === null
			? null
			: recommendConnection(paidCandidates, scoreValueOf)?.cheapest ?? null
		return best ? { ...best, firstClass: false } : null
	}, [paidCandidates, scoreValueOf])
	const paidKey = paidBest ? `paid:${keyOf(paidBest)}` : ''
	const operatorTripsWithoutDbDuplicates = useMemo(() => operatorTrips.filter(trip => {
		if (!usable(trip)) return false
		const provider = operators.find(candidate => candidate.id === trip.providerId)
		if (!provider) return true
		const matchingDbConnections = all.filter(connection =>
			providerTripMatchesConnection(trip, provider, connection))
		// A railway shop can rediscover the same physical DB row. Keep the DB row
		// in the journey list and offer that shop later as an optional cheaper
		// seller; otherwise one connection appears twice and the DB choice vanishes.
		if (provider.role === 'journey-seller') return matchingDbConnections.length === 0
		if (!provider.matchesLeg) return true
		// Keep only one row for the physical train, but keep the source with the
		// cheapest COMPLETE price. DB may mirror a Flix departure with a dearer or
		// partial fare; suppressing the direct provider in that case defeats the
		// comparison the provider integration exists to make.
		return !matchingDbConnections.some(connection =>
			connection.hasPartialPrice === false && typeof connection.price === 'number' &&
			connection.price <= trip.price + 0.005)
	}), [all, operatorTrips, operators, usable])

	/**
	 * The second station, and which end of the journey it is.
	 *
	 * An outbound varies its DESTINATION and a return varies its ORIGIN, because
	 * a round trip's two legs are the same pair reversed. Reading it off the pair
	 * rather than off a flag keeps the row honest whichever direction it renders
	 * in, and is why `Connection.endpoints` carries both ends.
	 */
	const alternativeStop = alternative
		? (alternative.destination.id === destination.id ? alternative.origin : alternative.destination)
		: null
	const alternativeIsArrival = alternative !== undefined &&
		alternative.destination.id !== destination.id
	/** The station the comparison is made against - the one the search named. */
	const namedStop = alternativeIsArrival ? destination : origin

	const alternativeCandidates = useMemo(() => {
		if (alternativeIntervals === null || !alternative) return null
		const comparableIntervals = options.deutschlandTicketOnly
			? confirmedDeutschlandTicketIntervals(
				alternativeIntervals, allDeutschlandTicket, options.firstClass,
			)
			: alternativeIntervals
		return filterConnections(
			comparableIntervals, filters, options.firstClass === true, punctualOf, scoreValueOf,
		)
			.filter(connection =>
				passesOperatorFilter(connection) &&
				(earliest === null || new Date(connection.departure).getTime() >= earliest) &&
				inWindow(connection, pickedWindow))
	}, [
		allDeutschlandTicket, alternative, alternativeIntervals, earliest, filters, pickedWindow,
		options.deutschlandTicketOnly, options.firstClass, passesOperatorFilter, punctualOf, scoreValueOf,
	])
	const alternativeBest = useMemo(() => {
		if (!alternative) return null
		const best = alternativeCandidates === null
			? null
			: recommendConnection(alternativeCandidates, scoreValueOf)?.cheapest ?? null
		// Fail-closed, exactly as the first-class row is: a partial fare covers
		// only part of the route, so setting it beside a complete one is wrong by
		// whatever DB is not selling. The endpoints are tagged HERE because this
		// request is what makes them true, and they have to survive into the
		// summary and the booking link.
		return best?.hasPartialPrice === false
			? { ...best, endpoints: { origin: alternative.origin, destination: alternative.destination } }
			: null
	}, [alternative, alternativeCandidates, scoreValueOf])
	const alternativeKey = alternativeBest ? `alternative:${keyOf(alternativeBest)}` : ''
	const alternativeListedAsSelection = alternativeBest !== null &&
		selected?.endpoints !== undefined && selectedKey === keyOf(alternativeBest)

	/*
	 * One fare ladder for the comparison row, fetched without being asked for.
	 *
	 * `tagesbestpreis` carries no marker for a first-class fare that is really a
	 * class UPGRADE - measured 2026-08-18, Bochum Hbf -> Muenster(Westf)Hbf came
	 * back at 12.90 EUR in first class against 17.99 EUR in second, and the fare
	 * behind it was `NRWupgrade1.KlasseFahrt`, which is only valid alongside a
	 * second-class ticket. Recon is the only endpoint that says so. This row is
	 * the one place in the app that makes a cross-class price claim, so it is
	 * worth one request per opened day to make the claim true - and it replaces
	 * the whole second calendar the old "switch to first class" button spent.
	 */
	useEffect(() => {
		if (firstClassBest) void loadLadder(firstClassBest)
		// `loadLadder` guards against a repeat itself, and is recreated every
		// render, so the connection is what this depends on.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [firstClassBest])

	/**
	 * Whether the row's price buys a ticket or only an upgrade.
	 *
	 * Null while the ladder is loading or after it failed: an unproven "this is
	 * only a supplement" is as wrong as the comparison it would replace, so the
	 * row states neither until the answer is in.
	 */
	const firstClassUpgradeOnly = useMemo(
		(): boolean | null => (firstClassBest
			? upgradeOnlyFrom(ladders[keyOf(firstClassBest)], firstClassBest, hasBahnCard)
			: null),
		[firstClassBest, ladders],
	)
	const firstClassUpgradeOffer = useMemo(
		(): FareOffer | null => (firstClassBest
			? upgradeOfferFrom(ladders[keyOf(firstClassBest)], firstClassBest, hasBahnCard)
			: null),
		[firstClassBest, ladders],
	)
	const firstClassLongDistanceResolution = useMemo(
		() => verifiedOrNextCompleteFirstClass(
			firstClassLongDistanceCandidates, ladders, keyOf, hasBahnCard,
		),
		[firstClassLongDistanceCandidates, ladders, hasBahnCard],
	)
	useEffect(() => {
		if (firstClassUpgradeOffer && firstClassLongDistanceResolution.next) {
			void loadLadder(firstClassLongDistanceResolution.next)
		}
		// `loadLadder` owns duplicate suppression and is recreated each render.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [firstClassLongDistanceResolution.next, firstClassUpgradeOffer])
	const firstClassCoveredByDeutschlandTicket = firstClassBest !== null &&
		allDeutschlandTicket && listIntervals.some(interval => interval.connections.some(connection =>
			connection.deutschlandTicketCovered === true &&
			samePhysicalConnection(connection, firstClassBest)))
	const firstClassUsesDeutschlandTicket = firstClassUpgradeOffer !== null &&
		firstClassUpgradeOffer.acceptsDeutschlandTicketAsBase === true &&
		firstClassCoveredByDeutschlandTicket
	const includedSecondClassFare = useMemo(() => {
		if (!firstClassBest) return null
		const ladder = ladders[keyOf(firstClassBest)]
		return ladder?.kind === 'ready' ? cheapestCompleteSecondClassFare(ladder.value, hasBahnCard) : null
	}, [firstClassBest, ladders])
	const firstClassBaseKey = firstClassBest ? keyOf(firstClassBest) : ''

	useEffect(() => {
		if (!firstClassBest || !firstClassUpgradeOffer || firstClassUsesDeutschlandTicket ||
			includedSecondClassFare !== null || !firstClassBest.refreshToken) return
		const requestKey = `first-class-base:${keyOf(firstClassBest)}`
		if (inFlight.current[requestKey] || firstClassBaseFares[firstClassBaseKey]) return
		inFlight.current[requestKey] = true
		setFirstClassBaseFares(current => ({ ...current, [firstClassBaseKey]: { kind: 'loading' } }))
		const query = { ...options, firstClass: false, deutschlandTicketOnly: false }
		void (peekFareLadder(api, firstClassBest.refreshToken, firstClassBest.departure, query) ?? foregroundPool().run(() => api.fareLadder(
			firstClassBest.refreshToken as string,
			firstClassBest.departure,
			query,
		)))
			.then(offers => {
				const price = cheapestCompleteSecondClassFare(offers, hasBahnCard)
				setFirstClassBaseFares(current => ({
					...current,
					[firstClassBaseKey]: price === null ? { kind: 'none' } : { kind: 'ready', value: price },
				}))
			})
			.catch(error => {
				setFirstClassBaseFares(current => ({
					...current,
					[firstClassBaseKey]: { kind: 'error', message: errorOf(error) },
				}))
			})
			.finally(() => { delete inFlight.current[requestKey] })
	}, [
		api, firstClassBest, firstClassUpgradeOffer, firstClassUsesDeutschlandTicket,
		baseFareAttempt, firstClassBaseFares, firstClassBaseKey, hasBahnCard,
		includedSecondClassFare, options,
	])

	const firstClassBaseFare = firstClassBaseFares[firstClassBaseKey] ?? { kind: 'idle' }
	const firstClassBasePrice = includedSecondClassFare ?? (
		firstClassBaseFare.kind === 'ready' ? firstClassBaseFare.value : null
	)
	const firstClassConnection = firstClassBest && firstClassUpgradeOffer && !firstClassUsesDeutschlandTicket &&
		firstClassBasePrice !== null
		? { ...firstClassBest, price: firstClassUpgradeOffer.price + firstClassBasePrice }
		: firstClassBest
	const firstClassLongDistanceVerified = firstClassLongDistanceResolution.verified
	const completeFirstClassIsProvenCheaper = firstClassUpgradeOffer !== null &&
		firstClassLongDistanceVerified !== null && firstClassConnection?.price !== null &&
		firstClassConnection?.price !== undefined && firstClassLongDistanceVerified.price !== null &&
		firstClassConnection.price > firstClassLongDistanceVerified.price
	const usesCheaperCompleteFirstClass = firstClassUpgradeOffer !== null &&
		firstClassLongDistanceVerified !== null && (
			(!firstClassUsesDeutschlandTicket && firstClassBasePrice === null) ||
			completeFirstClassIsProvenCheaper
		)
	const displayedFirstClassConnection = usesCheaperCompleteFirstClass
		? firstClassLongDistanceVerified
		: firstClassConnection
	/**
	 * Already on screen as the comparison row above the list.
	 *
	 * The list and the count below share this one predicate so the caption can
	 * never disagree with the rows it is counting. Deliberately narrower than
	 * `comparisonClass`: it drops only the connection the row is actually
	 * showing, so a first-class fare arriving in a second-class day response by
	 * some other route stays listed, counted and tagged for what it is.
	 */
	const shownAsComparison = (connection: Connection): boolean =>
		displayedFirstClassConnection !== null && comparisonClass(connection) &&
		samePhysicalConnection(connection, displayedFirstClassConnection)

	useEffect(() => {
		if (existingTicket || !options.firstClass) return
		const connection = all.find(candidate => {
			const key = keyOf(candidate)
			if (upgradeBaseFares[key] || !candidate.refreshToken) return false
			const offer = upgradeOfferFrom(ladders[key], candidate, hasBahnCard)
			if (!offer) return false
			const covered = allDeutschlandTicket && offer.acceptsDeutschlandTicketAsBase === true &&
				listIntervals.some(interval => interval.connections.some(found =>
					found.deutschlandTicketCovered === true &&
					samePhysicalConnection(found, candidate)))
			if (covered) return false
			const ladder = ladders[key]
			return ladder?.kind !== 'ready' ||
				cheapestCompleteSecondClassFare(ladder.value, hasBahnCard) === null
		})
		if (!connection?.refreshToken) return
		const key = keyOf(connection)
		const requestKey = `upgrade-base:${key}`
		if (inFlight.current[requestKey]) return
		inFlight.current[requestKey] = true
		setUpgradeBaseFares(current => ({ ...current, [key]: { kind: 'loading' } }))
		const query = { ...options, firstClass: false, deutschlandTicketOnly: false }
		void (peekFareLadder(api, connection.refreshToken, connection.departure, query) ?? foregroundPool().run(() => api.fareLadder(
			connection.refreshToken as string,
			connection.departure,
			query,
		)))
			.then(offers => {
				const price = cheapestCompleteSecondClassFare(offers, hasBahnCard)
				setUpgradeBaseFares(current => ({
					...current,
					[key]: price === null ? { kind: 'none' } : { kind: 'ready', value: price },
				}))
			})
			.catch(error => {
				setUpgradeBaseFares(current => ({
					...current,
					[key]: { kind: 'error', message: errorOf(error) },
				}))
			})
			.finally(() => { delete inFlight.current[requestKey] })
	}, [
		all, allDeutschlandTicket, api, baseFareAttempt, hasBahnCard, ladders, listIntervals,
		existingTicket, options, upgradeBaseFares,
	])

	/**
	 * Which train the day opens on, and why.
	 *
	 * Derived from the very rows this list renders - the traveller's filters,
	 * punctuality and the outbound's arrival all already applied - so a
	 * recommendation can never reach for a train the traveller cannot see or
	 * cannot take.
	 */
	const rawRecommended = useMemo(
		() => {
			if (!existingTicket) {
				const complete = pricedAll.filter(candidate => usable(candidate) && candidate.firstClassFareChecked !== false)
				// Restored supplements keep their warning reachable, but cannot displace
				// the complete ticket the automatic calendar pass already established.
				return recommendConnection(complete.length ? complete : pricedAll.filter(usable), scoreValueOf)
			}
			const answer = recommendExistingTicketConnection(all.filter(usable), scoreValueOf)
			return answer ? {
				connection: answer.connection,
				cheapest: answer.baseline,
				reason: answer.reason,
			} : null
		},
		// `all` is rebuilt every render, so the INPUTS are what memoises this: the
		// same intervals under the same filters produce the same list.
		[listIntervals, filters, options.firstClass, delays, model, notBefore, existingTicket],
	)
	const firstClassSearchPrimary = options.firstClass && !existingTicket ? rawRecommended?.cheapest ?? null : null
	const firstClassSearchPrimaryKey = firstClassSearchPrimary ? keyOf(firstClassSearchPrimary) : ''
	const firstClassSearchVerification = firstClassSearchPrimary
		? upgradeOnlyFrom(ladders[firstClassSearchPrimaryKey], firstClassSearchPrimary, hasBahnCard)
		: null
	const firstClassSearchUpgradeOffer = firstClassSearchPrimary && firstClassSearchVerification === true
		? upgradeOfferFrom(ladders[firstClassSearchPrimaryKey], firstClassSearchPrimary, hasBahnCard)
		: null
	const firstClassSearchUsesDeutschlandTicket = firstClassSearchUpgradeOffer !== null &&
		allDeutschlandTicket && firstClassSearchUpgradeOffer.acceptsDeutschlandTicketAsBase === true &&
		listIntervals.some(interval => interval.connections.some(connection =>
			connection.deutschlandTicketCovered === true && firstClassSearchPrimary &&
			samePhysicalConnection(connection, firstClassSearchPrimary)))
	const firstClassSearchIncludedBase = firstClassSearchPrimary &&
		ladders[firstClassSearchPrimaryKey]?.kind === 'ready'
		? cheapestCompleteSecondClassFare(ladders[firstClassSearchPrimaryKey].value, hasBahnCard)
		: null
	const firstClassSearchBaseState = upgradeBaseFares[firstClassSearchPrimaryKey]
	const firstClassSearchBasePrice = firstClassSearchIncludedBase ?? (
		firstClassSearchBaseState?.kind === 'ready' ? firstClassSearchBaseState.value : null
	)
	const firstClassSearchLongDistanceCandidates = useMemo(() => {
		if (!firstClassSearchUpgradeOffer || !firstClassSearchPrimary) return []
		return all.filter(connection =>
			connection.hasPartialPrice === false && typeof connection.price === 'number' &&
			!samePhysicalConnection(connection, firstClassSearchPrimary) &&
			connection.legs.some(leg => LONG_DISTANCE_PRODUCTS.some(product => product === leg.product)))
			.sort((left, right) => ((left.price as number) - (right.price as number)) ||
				(left.durationMs - right.durationMs))
	}, [all, firstClassSearchPrimary, firstClassSearchUpgradeOffer])
	const firstClassSearchLongDistanceResolution = useMemo(
		() => verifiedOrNextCompleteFirstClass(
			firstClassSearchLongDistanceCandidates, ladders, keyOf, hasBahnCard,
		),
		[firstClassSearchLongDistanceCandidates, ladders, hasBahnCard],
	)
	useEffect(() => {
		if (firstClassSearchLongDistanceResolution.next) {
			void loadLadder(firstClassSearchLongDistanceResolution.next)
		}
		// `loadLadder` owns duplicate suppression and is recreated each render.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [firstClassSearchLongDistanceResolution.next])
	const firstClassSearchLongDistanceVerified = firstClassSearchLongDistanceResolution.verified
	const firstClassSearchPrimaryPrice = firstClassSearchUpgradeOffer === null
		? firstClassSearchPrimary?.price ?? null
		: firstClassSearchUsesDeutschlandTicket
			? firstClassSearchUpgradeOffer.price
			: firstClassSearchBasePrice === null
				? null
				: firstClassSearchUpgradeOffer.price + firstClassSearchBasePrice
	const effectiveRecommendationCandidates = useMemo(() => {
		// A first-class fare is not a second-class answer, so it may not win the
		// second-class recommendation: the NRW upgrade at 12,90 EUR against
		// 17,99 EUR would take the "Guenstigste" chip and leave the comparison row
		// comparing that fare against itself. Broader than `shownAsComparison` on
		// purpose - the chip is a claim about the searched class, whichever first-
		// class fare is standing in front of it.
		const rankable = all.filter(candidate =>
			!(candidate.firstClass === true && !options.firstClass) && candidate.firstClassFareChecked !== false)
		if (!options.firstClass || !firstClassSearchPrimary) return rankable
		const primaryLadder = ladders[firstClassSearchPrimaryKey]
		if (primaryLadder?.kind !== 'ready' || firstClassSearchVerification === null) return []
		if (firstClassSearchVerification === false) return rankable
		const candidates: Connection[] = []
		if (firstClassSearchPrimaryPrice !== null) {
			candidates.push({ ...firstClassSearchPrimary, price: firstClassSearchPrimaryPrice })
		}
		if (firstClassSearchLongDistanceVerified) candidates.push(firstClassSearchLongDistanceVerified)
		return candidates
	}, [
		all, firstClassSearchLongDistanceVerified, firstClassSearchPrimary,
		firstClassSearchPrimaryKey, firstClassSearchPrimaryPrice, firstClassSearchUpgradeOffer,
		firstClassSearchVerification, ladders, options.firstClass,
	])
	// Inside the picked window too: a recommendation pinned above a narrowed list
	// while departing outside it is the clearest way to make the chip look broken.
	const recommended = useMemo(() => {
		const candidates = effectiveRecommendationCandidates.filter(
			candidate => usable(candidate) && inWindow(candidate, pickedWindow))
		if (!existingTicket) return recommendConnection(candidates, scoreValueOf)
		const answer = recommendExistingTicketConnection(candidates, scoreValueOf)
		return answer ? {
			connection: answer.connection,
			cheapest: answer.baseline,
			reason: answer.reason,
		} : null
	}, [effectiveRecommendationCandidates, existingTicket, notBefore, pickedWindow, scoreValueOf])
	const effectiveSearchPrice = (connection: Connection): number | null => {
		if (!options.firstClass || !firstClassSearchPrimary) {
			return connection.price
		}
		if (firstClassSearchVerification === null) return null
		if (firstClassSearchVerification === false) return connection.firstClassFareChecked === false ? null : connection.price
		if (samePhysicalConnection(connection, firstClassSearchPrimary)) return firstClassSearchPrimaryPrice
		if (firstClassSearchLongDistanceVerified &&
			samePhysicalConnection(connection, firstClassSearchLongDistanceVerified)) {
			return firstClassSearchLongDistanceVerified.price
		}
		return null
	}
	/** The row's Flexpreis once its ladder answered; the sort and the anchor read it. */
	const flexOf = (connection: Connection): number | null => {
		const state = ladders[keyOf(connection)]
		return state?.kind === 'ready'
			? flexpreisOf(state.value, connection.firstClass ?? options.firstClass, hasBahnCard)
			: null
	}
	const baseSort: ConnectionSort = existingTicket
		? 'duration'
		: sort === 'recommended' ? 'price' : sort
	const ordered = baseSort === 'price' && options.firstClass && firstClassSearchPrimary &&
		firstClassSearchVerification !== false
		? [...timeFiltered].sort((left, right) =>
			(effectiveSearchPrice(left) ?? Number.POSITIVE_INFINITY) -
			(effectiveSearchPrice(right) ?? Number.POSITIVE_INFINITY))
		: sortConnections(timeFiltered, baseSort, {
			firstClass: options.firstClass,
			punctualOf,
			scoreOf: scoreValueOf,
			transferOf: transferValueOf,
			flexOf,
		})
	const recommendedListConnection = recommended && options.firstClass
		? timeFiltered.find(connection => samePhysicalConnection(connection, recommended.connection)) ??
			recommended.connection
		: recommended?.connection ?? null
	const ranked = sort === 'recommended' && recommended && recommendedListConnection
		? [recommendedListConnection, ...ordered.filter(connection =>
			!(options.firstClass
				? samePhysicalConnection(connection, recommended.connection)
				: keyOf(connection) === keyOf(recommended.connection)))]
		: ordered
	/*
	 * Under Empfohlen the covered 0-EUR chains too slow to stand among the paid
	 * trains follow them as one named group, quickest first (Entwurf E6,
	 * 2026-09-07). "Guenstig" still sorts them to the top - that is what the
	 * sort says. A fast covered row keeps its place among the paid ones.
	 */
	const coveredTail = new Set(sort === 'recommended'
		? ranked.filter(connection => slowCoveredConnection(connection, ranked))
		: [])
	// The whole day, no fold: the traveller asked for the complete list and
	// the sort menu makes any order one tap away.
	const listed = coveredTail.size === 0
		? ranked
		: [
			...ranked.filter(connection => !coveredTail.has(connection)),
			...ranked.filter(connection => coveredTail.has(connection))
				.sort((left, right) => left.durationMs - right.durationMs),
		]

	/** Every active filter as a removable chip above the list, and the Filter count. */
	const filterEntries = activeFilterEntries(filters, operators)
	/** What the count caption describes: the rows the list can show, DB and operators together. */
	const paidSelectionIsInMainList = paidBest && selected !== null &&
		selected.deutschlandTicketCovered !== true && samePhysicalConnection(selected, paidBest)
	const countedDbConnections = timeFiltered.filter(connection => {
		// The comparison row is not one of the rows this caption counts - it sits
		// above the list with its own heading.
		if (shownAsComparison(connection)) return false
		if (paidSelectionIsInMainList && paidBest && samePhysicalConnection(connection, paidBest)) return false
		return !operatorTripsWithoutDbDuplicates.some(trip => {
			const provider = operators.find(candidate => candidate.id === trip.providerId)
			return provider !== undefined && providerTripMatchesConnection(trip, provider, connection)
		})
	})
	const listCount = countedDbConnections.length + operatorTripsWithoutDbDuplicates.length
	/** Connections the traveller's filters removed, said rather than implied. */
	const hiddenCount = hasActiveFilters(filters)
		? Math.max(0, filterConnections(
			listIntervals, noFilters(), options.firstClass, punctualOf, scoreValueOf,
		).length - all.length)
		: 0
	/** The interval behind the active time window, for the reset action's label. */

	/**
	 * The train the calendar was quoting, chosen for the traveller - and kept
	 * honest when the ground moves under it.
	 *
	 * The grid cell said "27,99 EUR on the 14th"; the default is the connection
	 * that costs it, picked by the same rule the cell used, so a complete fare
	 * beats a cheaper partial one. Without it the traveller would have to re-make
	 * a choice the calendar already presented as made.
	 *
	 * The same effect re-picks when a filter, or the outbound train, rules the
	 * current choice out. Carrying it silently would let the summary book a train
	 * the traveller's own filters exclude, or a return that leaves before they
	 * arrive.
	 */
	/**
	 * Selections from comparison requests do not belong in the searched-class
	 * list. Validate each against the filtered result of its own request instead;
	 * mixing it into `all` would rank, count and filter a first-class fare as if it
	 * were second class.
	 */
	const separateSelectionPending = selectionLoadedSeparately && selected !== null && (
		comparisonClass(selected)
			? compareFirstClass && firstClassIntervals === null && !firstClassError
			: selected.endpoints !== undefined
				? alternative !== undefined && alternativeIntervals === null && !alternativeError
				: options.deutschlandTicketOnly && paidIntervals === null && !paidError
	)
	const separateSelectionAvailable = selectionLoadedSeparately && selected !== null && (
		comparisonClass(selected)
			? firstClassCandidates.some(candidate => samePhysicalConnection(candidate, selected))
			: selected.endpoints !== undefined
				? alternative !== undefined && alternativeCandidates !== null &&
					selected.endpoints.origin.id === alternative.origin.id &&
					selected.endpoints.destination.id === alternative.destination.id &&
					alternativeCandidates.some(candidate =>
						candidate.hasPartialPrice === false && samePhysicalConnection(candidate, selected))
				: paidCandidates !== null &&
					paidCandidates.some(candidate => samePhysicalConnection(candidate, selected))
	)
	const selectionAvailable = selected !== null && (selectionLoadedSeparately
		? separateSelectionPending || separateSelectionAvailable
		: all.some(matchesSelected))
	const stale = selected !== null && (!selectionAvailable || !usable(selected))
	const selectedRawConnection = !existingTicket && options.firstClass && selected !== null
		? all.find(matchesSelected) ?? null
		: null
	const selectedRawKey = selectedRawConnection ? keyOf(selectedRawConnection) : ''
	const selectedFareVerification = selectedRawConnection
		? upgradeOnlyFrom(ladders[selectedRawKey], selectedRawConnection, hasBahnCard)
		: false
	const selectedUpgradeOffer = selectedRawConnection && selectedFareVerification === true
		? upgradeOfferFrom(ladders[selectedRawKey], selectedRawConnection, hasBahnCard)
		: null
	const selectedUsesDeutschlandTicket = selectedUpgradeOffer !== null && allDeutschlandTicket &&
		selectedUpgradeOffer.acceptsDeutschlandTicketAsBase === true &&
		listIntervals.some(interval => interval.connections.some(connection =>
			connection.deutschlandTicketCovered === true && selectedRawConnection &&
			samePhysicalConnection(connection, selectedRawConnection)))
	const selectedIncludedBase = selectedRawConnection && ladders[selectedRawKey]?.kind === 'ready'
		? cheapestCompleteSecondClassFare(ladders[selectedRawKey].value, hasBahnCard)
		: null
	const selectedBaseState = upgradeBaseFares[selectedRawKey]
	const selectedBasePrice = selectedIncludedBase ?? (
		selectedBaseState?.kind === 'ready' ? selectedBaseState.value : null
	)
	const selectedEffectivePrice = selectedUpgradeOffer === null
		? selectedFareVerification === false ? selectedRawConnection?.price ?? null : null
		: selectedUsesDeutschlandTicket
			? selectedUpgradeOffer.price
			: selectedBasePrice === null ? null : selectedUpgradeOffer.price + selectedBasePrice
	const selectedRefreshConnection = selected !== null && selectedRawConnection !== null &&
		selectedEffectivePrice !== null && selected.price !== selectedEffectivePrice
		? { ...selectedRawConnection, price: selectedEffectivePrice }
		: null
	const selectedFareCannotRemain = !existingTicket && selectedRawConnection !== null && selectedEffectivePrice === null
	const selectedPrimaryNeedsReplacement = selected !== null && selected.firstClass === true &&
		firstClassSearchUpgradeOffer !== null && firstClassSearchPrimary !== null && recommended !== null &&
		samePhysicalConnection(selected, firstClassSearchPrimary) && (
			!samePhysicalConnection(selected, recommended.connection) ||
			selected.price !== recommended.connection.price)
	const selectedReplacementTrip = selected === null ? null : operatorTripsWithoutDbDuplicates.find(trip => {
		const provider = operators.find(candidate => candidate.id === trip.providerId)
		return provider !== undefined && providerTripMatchesConnection(trip, provider, selected)
	}) ?? null

	useEffect(() => {
		if (!selectedReplacementTrip || selectedTrip !== null) return
		// Provider results arrive after the DB calendar. If the same physical train
		// is cheaper direct, move the default/previous DB selection to the one row
		// that remains visible. TripFlow clears the competing DB choice atomically.
		onSelectTrip(selectedReplacementTrip)
	}, [onSelectTrip, selectedReplacementTrip, selectedTrip])

	useEffect(() => {
		if (selectedFareCannotRemain) { onSelect(null); return }
		if (selectedRefreshConnection) { onSelect(selectedRefreshConnection); return }
		if (selected !== null && !stale && !selectedPrimaryNeedsReplacement) return
		/*
		 * A chosen competing departure counts as a choice.
		 *
		 * Without this the two selections fight: picking an operator row clears
		 * the DB one, this effect sees "nothing chosen" and re-picks a DB train,
		 * and re-picking a DB train clears the operator row. The tap then appears
		 * to do nothing at all - which is exactly what it did before this line.
		 */
		if (selectedTrip !== null) return
		if (intervals.length === 0) return
		if (recommended) onSelect(recommended.connection)
		// Nothing left to fall back on - better an empty choice the summary can
		// name than a train that is no longer on offer.
		else if (stale) onSelect(null)
	}, [
		selected, selectedFareCannotRemain, selectedPrimaryNeedsReplacement, selectedRefreshConnection,
		selectedTrip, stale, intervals, recommended, onSelect,
	])

	/*
	 * The chosen train's own fare ladder, but only in a first-class search.
	 *
	 * Nothing in a `tagesbestpreis` answer separates a first-class TICKET from a
	 * first-class UPGRADE - measured again on 2026-08-20, both arrive as
	 * `{abPreis, klasse: KLASSE_1, teilpreis: false}` and nothing else. Without
	 * this the whole day reads as a run of unusually cheap first-class fares, and
	 * the traveller is short a second-class ticket at the checkout: on the
	 * measured route that is 6,99-17,99 EUR on top of the 12,90 EUR on screen.
	 *
	 * One request, for the row the trip will actually be BOOKED with - the same
	 * one-per-opened-day the comparison row above already spends, never one per
	 * row. Every other row stays unflagged rather than guessed at, and a row the
	 * traveller opens is flagged from the ladder that opening it already fetched.
	 *
	 * A second-class search needs none of this: the comparison row runs its own
	 * load, and there is no such thing as an upgrade to the class you are in.
	 */
	useEffect(() => {
		if (existingTicket || !options.firstClass) return
		const chosen = selectedRawConnection ?? rawRecommended?.cheapest ?? null
		if (chosen) void loadLadder(chosen)
		// `loadLadder` guards against a repeat itself, and is recreated every
		// render, so the connection is what this depends on.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [existingTicket, options.firstClass, selectedListKey, selectedRawConnection, rawRecommended?.cheapest])

	// The chosen train stays on screen even when the sort, the time window or the
	// twelve-row cap would drop it: a "Gewaehlt" state nobody can see is not a
	// state, and the summary would then name a departure the list denies.
	const pinned = selected && !stale && !listed.some(matchesSelected)
		? [selected, ...listed]
		: listed
	/**
	 * The cheapest fare is pinned for the same reason, and it is the stronger
	 * case: the traveller came here for that figure. Preselecting a dearer train
	 * is only defensible while the cheapest one is on screen and one tap away -
	 * otherwise the swap reads as the app quietly upselling.
	 */
	const cheapestConnection = recommended && options.firstClass
		? all.find(connection => samePhysicalConnection(connection, recommended.cheapest)) ?? recommended.cheapest
		: recommended?.cheapest ?? null
	const cheapestKey = cheapestConnection ? keyOf(cheapestConnection) : null
	const cheapestIsPinned = cheapestConnection !== null && pinned.some(candidate => options.firstClass
		? samePhysicalConnection(candidate, cheapestConnection)
		: keyOf(candidate) === cheapestKey)
	const visible = cheapestConnection !== null && !cheapestIsPinned
		? [...pinned, cheapestConnection]
		: pinned
	/*
	 * Exactly as `paidBest` does below: the comparison row above already renders
	 * this connection, so the list must not render it again - once tagged
	 * "1. Klasse" and once "2. Klasse", both saying "Gewaehlt", is what made a
	 * working tap read as a broken one.
	 *
	 * Kept in the list when the comparison row has since moved to a different
	 * train: a choice nothing shows is worse than one shown twice.
	 */
	const withoutDuplicatedComparison = visible.filter(connection => !shownAsComparison(connection))
	const displayedVisibleBeforeOperatorDedupe = paidBest && selected !== null &&
		selected.deutschlandTicketCovered !== true &&
		samePhysicalConnection(selected, paidBest)
		? withoutDuplicatedComparison.filter(connection => !samePhysicalConnection(connection, paidBest))
		: withoutDuplicatedComparison
	const displayedVisible = displayedVisibleBeforeOperatorDedupe.filter(connection =>
		!operatorTripsWithoutDbDuplicates.some(trip => {
			const provider = operators.find(candidate => candidate.id === trip.providerId)
			return provider !== undefined && providerTripMatchesConnection(trip, provider, connection)
		}))

	// Best-of marks share the list's arrival cutoff and price eligibility.
	const recommendationForMarks = recommended ? {
		...recommended,
		connection: displayedVisible.find(connection => options.firstClass
			? samePhysicalConnection(connection, recommended.connection)
			: keyOf(connection) === keyOf(recommended.connection)) ?? recommended.connection,
		cheapest: displayedVisible.find(connection => options.firstClass
			? samePhysicalConnection(connection, recommended.cheapest)
			: keyOf(connection) === keyOf(recommended.cheapest)) ?? recommended.cheapest,
	} : null
	/**
	 * Under the Flexpreis order the anchor says the flexible fare and a chip
	 * names it; the best-of marks stay off, they rank the Sparpreis. A train
	 * DB sells no Flexpreis for keeps its Sparpreis anchor and says so.
	 */
	const flexpreisProps = (connection: Connection): {
		priceSlot?: React.ReactNode, eyebrow?: React.ReactNode, note?: React.ReactNode,
	} => {
		if (existingTicket || sort !== 'flexpreis' || connection.deutschlandTicketCovered === true) return {}
		const flex = flexOf(connection)
		if (flex !== null) {
			// Built outside the object so the copy gate reads the class as a class.
			const flexMark = <span className="best-mark is-flexpreis">Flexpreis</span>
			return { priceSlot: <>{formatEuro(flex)} {'\u20ac'}</>, eyebrow: flexMark }
		}
		const state = ladders[keyOf(connection)]
		if (connection.refreshToken && (!state || state.kind === 'loading')) {
			return { priceSlot: 'Flexpreis wird gepr\u00fcft' }
		}
		return { note: 'kein Flexpreis f\u00fcr diesen Zug \u2013 Sparpreis gezeigt' }
	}
	const bestMarks = bestOfMarks(
		displayedVisible.filter((connection): connection is Connection & { price: number } =>
			usable(connection) && typeof connection.price === 'number'),
		scoreValueOf,
		recommendationForMarks,
	)
	if (options.firstClass && firstClassSearchPrimary && firstClassSearchVerification !== false) {
		for (const [connection, marks] of bestMarks) {
			const withoutCheapest = marks.filter(mark => mark !== 'cheapest')
			if (withoutCheapest.length > 0) bestMarks.set(connection, withoutCheapest)
			else bestMarks.delete(connection)
		}
		if (recommendationForMarks) {
			const winner = recommendationForMarks.cheapest
			const marks = bestMarks.get(winner) ?? []
			if (!marks.includes('cheapest')) bestMarks.set(winner, [...marks, 'cheapest'])
		}
	}

	/**
	 * The one list the traveller chooses from.
	 *
	 * Under a sort both sides can answer, the two are ranked together - that is
	 * the point of a comparison. Under a DB-only sort the operator rows follow,
	 * because dropping them would hide a cheaper train and ranking them by a
	 * figure they do not carry would invent one.
	 */
	type Row =
		| { kind: 'db', connection: Connection, groupHead?: boolean }
		| { kind: 'operator', trip: OperatorTrip }
	// The covered group closes the list, after the operator rows too: a
	// FlixTrain under "Mit deinem Deutschlandticket" would read as covered.
	const coveredRows = displayedVisible.filter(connection => coveredTail.has(connection))
		.map((connection, index): Row => ({ kind: 'db', connection, groupHead: index === 0 }))
	const merged: Row[] = interleaved
		? [
			...displayedVisible.map((connection): Row => ({ kind: 'db', connection })),
			...operatorTripsWithoutDbDuplicates.map((trip): Row => ({ kind: 'operator', trip })),
		].sort((a, b) => (
			(a.kind === 'db'
				? sort === 'price' ? effectiveSearchPrice(a.connection) ?? Number.POSITIVE_INFINITY
					: connectionRank(a.connection)
				: tripRank(a.trip)) -
			(b.kind === 'db'
				? sort === 'price' ? effectiveSearchPrice(b.connection) ?? Number.POSITIVE_INFINITY
					: connectionRank(b.connection)
				: tripRank(b.trip))
		))
		: [
			...displayedVisible.filter(connection => !coveredTail.has(connection))
				.map((connection): Row => ({ kind: 'db', connection })),
			...operatorTripsWithoutDbDuplicates.map((trip): Row => ({ kind: 'operator', trip })),
			...coveredRows,
		]
	const hasConnections = merged.length > 0 || firstClassBest !== null ||
		paidBest !== null || alternativeBest !== null
	useEffect(() => {
		onAvailability?.(hasConnections)
	}, [hasConnections, onAvailability])

	/** The distinct operator names on offer, for the sort note below the control. */
	const operatorNames = [...new Set(operatorTripsWithoutDbDuplicates.map(trip => trip.operator))]
	// An empty first-class comparison is a few words in the caption, not a
	// paragraph above the trains (Entwurf "Zug heute" 2a, 2026-09-29).
	const firstClassNone = firstClassIntervals !== null && firstClassBest === null
		? <> {'·'} <span className="caption-segment">1. Klasse: keine passende</span></>
		: null
	const pendingComparisons = [
		// Today's later departures arrive page by page after the first hour
		// (Entwurf "Zug heute" 1a, 2026-09-29).
		cell.laterPending ? 'Spätere Abfahrten bis Tagesende' : null,
		dticketLoading ? 'D-Ticket' : null,
		firstClassLoading ? '1. Klasse' : null,
		firstClassBaseFare.kind === 'loading' ? '1. Klasse gesamt' : null,
		paidLoading ? 'Alternative ohne D-Ticket' : null,
		alternativeLoading && alternativeStop ? alternativeStop.name : null,
		operatorsLoading ? 'zus\u00e4tzliche Verbindungen' : null,
	].filter((label): label is string => label !== null)

	/**
	 * The cheapest COMPLETE DB fare of this day, for the "guenstiger als DB" note.
	 *
	 * A partial fare is not a DB price the traveller could pay instead, so it
	 * cannot be what a provider is measured against (bahnsparer-db-api.md).
	 */
	const dbCheapest = displayedVisible.reduce<number | null>((low, connection) => (
		!connection.hasPartialPrice && typeof effectiveSearchPrice(connection) === 'number' &&
			(low === null || (effectiveSearchPrice(connection) as number) < low)
			? effectiveSearchPrice(connection)
			: low
	), null)

	const loadLadder = async (connection: Connection, force = false): Promise<void> => {
		const key = keyOf(connection)
		if (!connection.refreshToken || (!force && ladders[key]) || inFlight.current[`ladder:${key}`]) return
		const query = { ...options, firstClass: connection.firstClass ?? options.firstClass }
		if (force) invalidateFareLadder(api, connection.refreshToken, connection.departure,
			query)
		inFlight.current[`ladder:${key}`] = true
		setLadders(current => ({ ...current, [key]: { kind: 'loading' } }))
		try {
			// The class the connection was PRICED in, which is not always the class
			// the search asked for: the first-class comparison row lives in a
			// second-class list, and asking recon for its second-class fares would
			// return a ladder that has nothing to do with the price on the row.
			const offers = await (peekFareLadder(api, connection.refreshToken, connection.departure, query) ?? foregroundPool().run(() => api.fareLadder(
				connection.refreshToken as string,
				connection.departure,
				query,
			)))
			setLadders(current => ({
				...current,
				[key]: offers.length ? { kind: 'ready', value: offers } : { kind: 'none' },
			}))
		} catch (error) {
			setLadders(current => ({ ...current, [key]: { kind: 'error', message: errorOf(error) } }))
		}
	}
	const retryLadder = (connection: Connection): void => {
		const key = keyOf(connection)
		delete inFlight.current[`ladder:${key}`]
		void loadLadder(connection, true)
	}
	useEffect(() => {
		if (!options.firstClass) return
		for (const connection of all) {
			if (!connection.refreshToken || connection.firstClassFareChecked !== true ||
				connection.fareQuotedPrice === undefined) continue
			const query = { ...options, firstClass: connection.firstClass ?? options.firstClass }
			if (peekFareLadder(api, connection.refreshToken, connection.departure, query) !== null) void loadLadder(connection)
		}
		// Only already cached regional proof is adopted; this effect never asks for another tariff.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [api, listIntervals, options])
	/*
	 * Under the Flexpreis order every visible DB row needs its ladder - one
	 * recon request per row, through the session pool, cached by refresh token
	 * for the rest of this day view. Foreground only; the calendar and the
	 * background runner never ask for it.
	 */
	useEffect(() => {
		if (sort !== 'flexpreis') return
		for (const connection of displayedVisible) void loadLadder(connection)
		// `loadLadder` guards against repeats itself and is recreated every render.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [sort, displayedVisible])
	const retryComparisonPrice = (): void => {
		if (!firstClassBest) return
		if (firstClassUpgradeOffer && !firstClassUsesDeutschlandTicket &&
			includedSecondClassFare === null) {
			const key = keyOf(firstClassBest)
			if (firstClassBest.refreshToken) invalidateFareLadder(api, firstClassBest.refreshToken,
				firstClassBest.departure, { ...options, firstClass: false, deutschlandTicketOnly: false })
			delete inFlight.current[`first-class-base:${key}`]
			setFirstClassBaseFares(current => {
				const next = { ...current }
				delete next[key]
				return next
			})
			setBaseFareAttempt(current => current + 1)
			return
		}
		retryLadder(firstClassBest)
	}
	const retryRowPrice = (connection: Connection): void => {
		const key = keyOf(connection)
		const upgradeOnly = upgradeOnlyFrom(ladders[key], connection, hasBahnCard)
		const includedBase = ladders[key]?.kind === 'ready'
			? cheapestCompleteSecondClassFare(ladders[key].value, hasBahnCard)
			: null
		if (upgradeOnly === true && includedBase === null) {
			if (connection.refreshToken) invalidateFareLadder(api, connection.refreshToken,
				connection.departure, { ...options, firstClass: false, deutschlandTicketOnly: false })
			delete inFlight.current[`upgrade-base:${key}`]
			setUpgradeBaseFares(current => {
				const next = { ...current }
				delete next[key]
				return next
			})
			setBaseFareAttempt(current => current + 1)
			return
		}
		retryLadder(connection)
	}

	/**
	 * This row's standing in the list, or nothing when it has none.
	 *
	 * Both notes only ever appear when the two rows differ. A recommendation that
	 * IS the cheapest needs no sentence, and labelling one row twice would say the
	 * list made a choice where it made none.
	 */
	// The compromise winner keeps its one-sentence "why" - the trade it made is
	// what a chip alone cannot say. The cheapest no longer carries a note: the
	// "Guenstigste" chip marks it, so a sentence saying the same is noise.
	const note = (connection: Connection): React.ReactNode => {
		if (!recommended || recommended.reason === null) return null
		if (connection === recommended.connection || (options.firstClass &&
			samePhysicalConnection(connection, recommended.connection))) return recommended.reason
		return null
	}

	const toggle = (connection: Connection): void => {
		const key = keyOf(connection)
		const next = openKey === key ? null : key
		setOpenKey(next)
	}

	/**
	 * What the list would hold under other filters - the live count in the
	 * sheet's primary action. The same pipeline as the list itself, minus the
	 * comparison rows, which are not the rows the count describes.
	 */
	const countUnder = (candidate: FareFilters): number => {
		const dbRows = filterConnections(
			filterHiddenOperatorIntervals(listIntervals, operators, candidate.hiddenOperators),
			candidate, options.firstClass, punctualOf, scoreValueOf,
		).filter(connection => !shownAsComparison(connection))
		const trips = operatorTrips.filter(trip =>
			usable(trip) && !candidate.hiddenOperators.includes(trip.providerId))
		return dbRows.length + trips.filter(trip => {
			const provider = operators.find(entry => entry.id === trip.providerId)
			return !provider || !dbRows.some(connection => providerTripMatchesConnection(trip, provider, connection))
		}).length
	}
	const draftCount = draftFilters ? countUnder(draftFilters) : listCount
	/** What the traveller's filters left, as one honest line - complete fares only. */
	const cheapestNow = pricedAll.filter(connection => usable(connection) && !connection.hasPartialPrice)
		.reduce<number | null>(
			(low, connection) => (low === null || connection.price < low ? connection.price : low),
			null,
		)
	const classLabel = options.firstClass ? '1. Klasse' : '2. Klasse'
	const countLabel = listCount === 1 ? '1 Verbindung' : `${listCount} Verbindungen`
	/**
	 * The first-class comparison sits directly under the train it is compared
	 * against (2026-08 design): the same physical train in second class when
	 * the list has it, otherwise the chosen train. With neither it opens the
	 * list, compared against the day's cheapest.
	 */
	const sameTrainRow = displayedFirstClassConnection
		? merged.find((item): item is { kind: 'db', connection: Connection } =>
			item.kind === 'db' && item.connection.firstClass !== true &&
			samePhysicalConnection(item.connection, displayedFirstClassConnection)) ?? null
		: null
	const selectedRow = selectedListKey !== null
		? merged.find((item): item is { kind: 'db', connection: Connection } =>
			item.kind === 'db' && keyOf(item.connection) === selectedListKey) ?? null
		: null
	const comparisonAfterKey = sameTrainRow
		? keyOf(sameTrainRow.connection)
		: selectedRow ? selectedListKey : null
	const comparisonAgainst = sameTrainRow?.connection.hasPartialPrice === false &&
		typeof sameTrainRow.connection.price === 'number'
		? sameTrainRow.connection
		: selectedRow && selectedRow.connection.hasPartialPrice === false &&
			typeof selectedRow.connection.price === 'number' && selectedRow.connection.firstClass !== true
			? selectedRow.connection
			: null
	const comparisonKind: 'same-train' | 'selection' | 'cheapest' = comparisonAgainst
		? (comparisonAgainst === sameTrainRow?.connection ? 'same-train' : 'selection')
		: 'cheapest'
	const comparisonReference = comparisonAgainst
		? comparisonAgainst.price
		: recommended?.cheapest.hasPartialPrice === false ? recommended.cheapest.price : null

	const comparisonRow = displayedFirstClassConnection && (
		<FirstClassComparisonRow
			connection={displayedFirstClassConnection}
			expanded={openKey === firstClassKey}
			selected={selectedKey === keyOf(displayedFirstClassConnection) || (
				selected?.firstClass === true &&
				samePhysicalConnection(selected, displayedFirstClassConnection))}
			upgradeOnly={usesCheaperCompleteFirstClass ? false : firstClassUpgradeOnly}
			upgradePrice={usesCheaperCompleteFirstClass ? null : firstClassUpgradeOffer?.price ?? null}
			basePrice={usesCheaperCompleteFirstClass ? null : firstClassBasePrice}
			baseLoading={!usesCheaperCompleteFirstClass && firstClassUpgradeOffer !== null &&
				!firstClassUsesDeutschlandTicket &&
				firstClassBasePrice === null &&
				(firstClassBaseFare.kind === 'idle' || firstClassBaseFare.kind === 'loading')}
			usesDeutschlandTicket={!usesCheaperCompleteFirstClass && firstClassUsesDeutschlandTicket}
			replacesUpgrade={completeFirstClassIsProvenCheaper}
			replacesUnknownUpgrade={usesCheaperCompleteFirstClass &&
				!completeFirstClassIsProvenCheaper}
			outsideDeutschlandTicketFilter={options.deutschlandTicketOnly}
			verbundHint={dayCoveredByDeutschlandTicket}
			checking={ladders[keyOf(displayedFirstClassConnection)]?.kind === 'loading'}
			delays={delays}
			score={scoreOf(displayedFirstClassConnection)}
			secondClassPrice={comparisonReference}
			reference={comparisonKind}
			onToggle={() => setOpenKey(current => current === firstClassKey ? null : firstClassKey)}
			onSelect={() => onSelect(displayedFirstClassConnection)}
			onRetry={retryComparisonPrice}
		/>
	)

	const openFilters = (): void => {
		setDraftFiltersValid(true)
		setDraftFilters(filters)
	}
	// The X on a changed draft asks first (Max, 2026-09-08, same as the
	// Reisende sheet): the footer's "N Verbindungen zeigen" is easy to miss.
	const [askDiscardFilters, setAskDiscardFilters] = useState(false)
	const filtersChanged = draftFilters !== null && JSON.stringify(draftFilters) !== JSON.stringify(filters)
	const closeFilters = (): void => {
		if (filtersChanged) setAskDiscardFilters(true)
		else setDraftFilters(null)
	}
	const discardFilters = (): void => {
		setAskDiscardFilters(false)
		setDraftFilters(null)
	}
	const applyFilters = (): void => {
		if (!draftFiltersValid) return
		if (draftFilters && onFilters) onFilters(draftFilters)
		setDraftFilters(null)
		setAskDiscardFilters(false)
	}

	return (
		<div
			className="picker"
			aria-label={`Verbindungen am ${longDate(cell.isoDay)}`}
			aria-busy={loading || pendingComparisons.length > 0 || undefined}
		>
			{!hideTitle && <h3 className="picker-title">Verbindungen am {longDate(cell.isoDay)}</h3>}

			{/*
			  * Direction and route once, the day as the heading, and under it the
			  * one thing said ONCE for every row below: the count the filters left
			  * and the class (2026-09-05 audit, 1b). No card around any of it.
			  */}
			{(onEditDay || onFilters) && (
				<div className="flow-day-head">
					<div className="flow-day-copy">
						<span className="caption flow-day-route">
							{direction === 'inbound' && <>R&uuml;ckfahrt &middot; </>}
							{direction === 'outbound' && <>Hinfahrt &middot; </>}
							{origin.name} <span aria-hidden="true">&rarr;</span> {destination.name}
						</span>
						<h3>{shortDate(cell.isoDay)}</h3>
						<span className="caption">
							{filterEntries.length > 0 && listCount + hiddenCount > listCount
								? <>{listCount} von {listCount + hiddenCount} Verbindungen</>
								: countLabel}
							{' \u00b7 '}{classLabel}
							{displayedFirstClassConnection && <> {'\u00b7'} 1. Klasse im Vergleich</>}
							{firstClassNone}
							{alternativeBest && alternativeStop && <> {'\u00b7'} {alternativeStop.name} im Vergleich</>}
						</span>
					</div>
					{onEditDay && (
						<button type="button" className="link-button caption flow-day-edit" onClick={onEditDay}>
							<PencilIcon />
							{editDayLabel}
						</button>
					)}
				</div>
			)}

			{/*
			  * One stable control names the current order; the sheet gives every
			  * ranking equal space for its explanation without crowding this row.
			  */}
			{!existingTicket && <>
			<div className="sort-row">
				<button
					type="button"
					className="sort-menu"
					aria-haspopup="dialog"
					aria-expanded={sortOpen}
					onClick={() => setSortOpen(true)}
				>
					<span className="sort-menu-copy">
						<span className="caption">Sortiert nach</span> <strong>{SORTS.find(choice => choice.value === sort)?.label}</strong>
					</span>
					<ChevronIcon />
				</button>
				{onFilters && (
					<button
						type="button"
						className="filter-open"
						aria-label={filterEntries.length > 0 ? `Filter (${filterEntries.length})` : 'Filter'}
						aria-haspopup="dialog"
						onClick={openFilters}
					>
						<SlidersIcon />
						<span>Filter</span>
						{filterEntries.length > 0 && (
							<span className="filter-count num" aria-hidden="true">{filterEntries.length}</span>
						)}
					</button>
				)}
			</div>
			<Sheet open={sortOpen} title="Sortieren" onClose={() => setSortOpen(false)}>
				<div className="sort-options" role="radiogroup" aria-label="Sortieren">
					{PRIMARY_SORTS.map(choice => (
						<button
							key={choice.value}
							type="button"
							role="radio"
							className="sort-option"
							aria-checked={sort === choice.value}
							onClick={() => { setSort(choice.value); setSortOpen(false) }}
						>
							<span className="sort-option-copy">
								<strong>{choice.label}</strong>
								<span className="caption">{choice.hint}</span>
							</span>
							{sort === choice.value && <CheckIcon />}
						</button>
					))}
					<details className="sort-more" open={MORE_SORTS.some(choice => choice.value === sort) || undefined}>
						<summary>
							<span>Weitere Sortierungen</span>
							<span className="caption num">{MORE_SORTS.length}</span>
						</summary>
						<div className="sort-group" role="group" aria-label="Weitere Sortierungen">
							{MORE_SORTS.map(choice => (
								<button
									key={choice.value}
									type="button"
									role="radio"
									className="sort-option"
									aria-checked={sort === choice.value}
									onClick={() => { setSort(choice.value); setSortOpen(false) }}
								>
									<span className="sort-option-copy">
										<strong>{choice.label}</strong>
										<span className="caption">{choice.hint}</span>
									</span>
									{sort === choice.value && <CheckIcon />}
								</button>
							))}
						</div>
					</details>
				</div>
				<p className="caption">Ein Tipp sortiert und schlie&szlig;t das Blatt. Filter bleiben, wie sie sind.</p>
			</Sheet>
			</>}

			{/*
			  * The active filters as chips the traveller can drop one by one, and
			  * the day's cheapest under them - re-derived, because the calendar's
			  * figure may have been filtered away (2026-08 design).
			  */}
			{onFilters && filterEntries.length > 0 && (
				<div className="filter-chips">
					<div className="chips" role="group" aria-label="Aktive Filter">
						{filterEntries.map(entry => (
							<button
								key={entry.key}
								type="button"
								className="chip is-active"
								aria-label={`${entry.label} entfernen`}
								onClick={() => onFilters(entry.without)}
							>
								{entry.label}
								<CloseIcon />
							</button>
						))}
						<button type="button" className="link-button caption" onClick={() => onFilters(noFilters())}>
							Zur&uuml;cksetzen
						</button>
					</div>
					{hiddenCount > 0 && cheapestNow !== null && (
						<p className="caption">g&uuml;nstigste jetzt {formatEuro(cheapestNow)} {'\u20ac'}</p>
					)}
				</div>
			)}

			{/*
			  * It is the only place the app answers "at which time of day is it
			  * cheap", and the scan already paid for these six windows, so hiding
			  * them while optional comparisons load would turn known data into an
			  * empty screen. D-Ticket and first-class results join progressively.
			  */}
			{!existingTicket && !options.deutschlandTicketOnly && (
				<IntervalStrip
					intervals={intervals}
					matching={all}
					filtered={hasActiveFilters(filters) || earliest !== null}
					active={fromTime}
					onPick={from => setFromTime(current => (current === from ? null : from))}
				/>
			)}
			{fromTime && (
				<button
					type="button"
					className="text-action picker-window-reset"
					onClick={() => setFromTime(null)}
				>
					{pickedWindow
						? <>Nur {windowLabel(pickedWindow.from, pickedWindow.to)} Uhr {'\u00b7'} zur&uuml;cksetzen</>
						: 'Zeitfenster aufheben'}
				</button>
			)}

			{pendingComparisons.length > 0 && (
				<div className="picker-loading-status" role="status" aria-live="polite">
					<span className="picker-loading-spinner" aria-hidden="true" />
					<span className="picker-loading-copy">
						<strong>Weitere Verbindungen werden erg&auml;nzt.</strong>
						<span className="caption">{pendingComparisons.join(' \u00b7 ')}</span>
					</span>
				</div>
			)}
			{firstClassError && (
				<div className="first-class-error" role="status">
					<p className="caption">Der Vergleich mit der 1. Klasse konnte nicht geladen werden.</p>
					<button
						type="button"
						className="is-quiet is-compact"
						onClick={() => setFirstClassAttempt(current => current + 1)}
					>
						Erneut versuchen
					</button>
				</div>
			)}
			{paidError && (
				<div className="first-class-error" role="status">
					<p className="caption">Die Alternative ohne D-Ticket konnte nicht geladen werden.</p>
					<button
						type="button"
						className="is-quiet is-compact"
						onClick={() => setPaidAttempt(current => current + 1)}
					>
						Erneut versuchen
					</button>
				</div>
			)}
			{alternativeError && alternativeStop && (
				<div className="first-class-error" role="status">
					<p className="caption">
						Der Vergleich mit {alternativeStop.name} konnte nicht geladen werden.
					</p>
					<button
						type="button"
						className="is-quiet is-compact"
						onClick={() => setAlternativeAttempt(current => current + 1)}
					>
						Erneut versuchen
					</button>
				</div>
			)}
			{alternativeIntervals !== null && alternativeBest === null && alternativeStop && (
				<p className="caption">
					Keine vollst&auml;ndige Verbindung {alternativeIsArrival ? 'nach' : 'ab'}
					{' '}{alternativeStop.name} passt zu den Filtern.
				</p>
			)}

			{!existingTicket && cell.partial && (
				<p className="notice is-warn">
					<AlertIcon />
					DB verkauft f&uuml;r diesen Tag nur einen Teil der Strecke. Der angezeigte
					Preis ist nicht der Gesamtpreis.
				</p>
			)}

			{/* The head names the count; without a head the list still has to. */}
			{!(onEditDay || onFilters) && (
				<p className="caption">{countLabel} {'\u00b7'} {classLabel}{firstClassNone}</p>
			)}
			{omittedOperators.map(message => (
				<p className="caption" key={message}>{message}</p>
			))}

			{/*
			  * Under the sort control it qualifies, and naming the operator rather
			  * than "andere Anbieter": occupancy, waiting time and punctuality are
			  * DB figures, so under those sorts the trips follow the DB rows, and
			  * the line says exactly whose rows and why.
			  */}
			{!interleaved && operatorTripsWithoutDbDuplicates.length > 0 && (
				<p className="caption">
					{operatorNames.length === 1
						? <>{operatorNames[0]} steht ohne P&uuml;nktlichkeits- und Auslastungsdaten am Ende.</>
						: <>Verbindungen ohne P&uuml;nktlichkeits- und Auslastungsdaten stehen am Ende.</>}
				</p>
			)}
			{loading && (
				<div className="picker-loading-status" role="status" aria-live="polite">
					<span className="picker-loading-spinner" aria-hidden="true" />
					<strong>Verbindungen werden geladen.</strong>
				</div>
			)}
			{loadError && <p className="error" role="alert">{loadError}</p>}

			{!hasConnections
				? (needsDetail || (notBefore !== undefined && pendingComparisons.length > 0)
					? null
					: notBefore
						? <p className="notice is-warn"><InfoIcon />
							Keine passende Verbindung nach der Ankunft der Hinfahrt. Anderen Tag w&auml;hlen.
						</p>
						: <p className="muted">Keine Verbindung passt zu den Filtern.</p>)
					: (
						<ul className="connections">
							{paidBest && (
								<DeutschlandTicketAlternativeRow
									connection={paidBest}
									expanded={openKey === paidKey}
									selected={selectedKey === keyOf(paidBest)}
									delays={delays}
									score={scoreOf(paidBest)}
									onToggle={() => setOpenKey(current => current === paidKey ? null : paidKey)}
									onSelect={() => onSelect(paidBest)}
								/>
							)}
							{comparisonAfterKey === null && comparisonRow}
							{merged.map(item => item.kind === 'operator' ? (
							<OperatorRow
								key={tripKey(item.trip)}
								trip={item.trip}
								providerName={operators.find(provider => provider.id === item.trip.providerId)?.name
									?? item.trip.operator}
								dbCheapest={dbCheapest}
								selected={tripKey(item.trip) === selectedTripKey}
								onSelect={() => onSelectTrip(tripKey(item.trip) === selectedTripKey ? null : item.trip)}
							/>
						) : (() => {
							const connection = item.connection
							const key = keyOf(connection)
							const isSelected = key === selectedListKey
							const marks = bestMarks.get(connection)
							/*
							 * Only ever from THIS row's own ladder, which the app holds for the
							 * chosen row and for any row the traveller has opened. A price
							 * shared with a proven upgrade is not proof of one - DB may sell a
							 * genuine ticket for the same amount - so an unchecked row says
							 * nothing rather than guessing.
							 */
							const fareVerification = existingTicket
								? false
								: options.firstClass
								? upgradeOnlyFrom(ladders[key], connection, hasBahnCard)
								: false
							const upgradeOffer = fareVerification === true
								? upgradeOfferFrom(ladders[key], connection, hasBahnCard)
								: null
							const upgradeOnly = fareVerification === true
							const usesDeutschlandTicket = upgradeOffer !== null && allDeutschlandTicket &&
								upgradeOffer.acceptsDeutschlandTicketAsBase === true &&
								listIntervals.some(interval => interval.connections.some(found =>
									found.deutschlandTicketCovered === true &&
									samePhysicalConnection(found, connection)))
							const includedBase = ladders[key]?.kind === 'ready'
								? cheapestCompleteSecondClassFare(ladders[key].value, hasBahnCard)
								: null
							const baseState = upgradeBaseFares[key]
							const basePrice = includedBase ?? (baseState?.kind === 'ready' ? baseState.value : null)
							const totalKnown = fareVerification === false || (upgradeOnly &&
								(usesDeutschlandTicket || basePrice !== null))
							const fareChecking = ladders[key]?.kind === 'loading'
							const totalChecking = fareChecking || baseState?.kind === 'loading'
							const renderedConnection = upgradeOffer && !usesDeutschlandTicket && basePrice !== null
								? { ...connection, price: upgradeOffer.price + basePrice }
								: connection
							// The class guard is what `matchesSelected` above already carries:
							// without it, choosing the first-class comparison marked the
							// SECOND-class fare of the same physical train "Gewaehlt" too, so
							// the list showed two answers to one question and the traveller
							// read their tap as having done nothing.
							const renderedSelected = isSelected || (selected?.firstClass === true &&
								renderedConnection.firstClass === true &&
								samePhysicalConnection(selected, renderedConnection))
							const recommendedForTicket = existingTicket !== undefined && recommended !== null &&
								keyOf(connection) === keyOf(recommended.connection)
							const ticketEyebrow = recommendedForTicket
								? <span className="best-mark">Empfohlen</span>
								: undefined
							// The supplement outranks the recommendation reason: one explains
							// why this row was preselected, the other that its price is not
							// the whole ticket.
							const rowNote: React.ReactNode = existingTicket
								? note(connection)
								: fareVerification === null
								? fareChecking
									? <>Die Tarifdetails werden gepr&uuml;ft.</>
									: <>DB konnte nicht best&auml;tigen, dass der angezeigte Betrag der Gesamtpreis ist.</>
								: upgradeOffer
								? usesDeutschlandTicket
									? <>D-Ticket + <span className="num">{formatEuro(upgradeOffer.price)} {'\u20ac'}</span> Aufpreis.</>
									: basePrice !== null
										? <><span className="num">{formatEuro(basePrice)} {'\u20ac'}</span> Ticket der 2. Klasse
											{' + '}<span className="num">{formatEuro(upgradeOffer.price)} {'\u20ac'}</span> Aufpreis.</>
										: baseState?.kind === 'loading'
											? <>Der Gesamtpreis wird gepr&uuml;ft.</>
											: <>Der Gesamtpreis konnte nicht ermittelt werden. {UPGRADE_NOTE}</>
								: note(connection)
							// A comparison row inside a second-class search states ITS OWN
							// class - the tag, the occupancy figure and the per-leg labels
							// all follow the fare rather than the query. A first-class
							// search stays first class throughout: its own upgrade
							// machinery is keyed on the query, not on the row.
							const rowFirstClass = renderedConnection.firstClass === true || options.firstClass
								// The price anchor already says "Preis wird geprueft"; the action
								// waits with it rather than choosing a train at an unknown fare.
								const pricePending = renderedConnection.pricePending === true
							return (
								<Fragment key={key}>
									{item.groupHead && (
										<li className="connection-group-head">
											<strong>
												Mit deinem Deutschlandticket {'\u00b7'}{' '}
												<span className="num connection-group-price">0 {'\u20ac'}</span>
											</strong>
											<span className="caption">Nahverkehr, deutlich l&auml;nger</span>
										</li>
									)}
									<ConnectionRow
										connection={renderedConnection}
										expanded={openKey === key}
										selected={renderedSelected}
										firstClass={rowFirstClass}
										showClass={rowFirstClass !== options.firstClass}
										delays={delays}
										score={scoreOf(connection)}
										fastestDurationMs={fastest}
										onwardAfterMiss={onwardAfterMiss}
										{...(alternativeStop ? { trainNote: <>{alternativeIsArrival ? 'nach' : 'ab'} {namedStop.name}</> } : {})}
										{...(marks && !existingTicket && sort !== 'flexpreis' ? { markers: marks } : {})}
										{...(flexpreisProps(connection))}
										{...(upgradeOnly || fareVerification === null
											? {
												className: totalKnown ? undefined : 'is-upgrade-only',
												// Above the row, because the note that explains it sits under
												// the anchors - a whole screen below the price it qualifies.
												// The chip is what a traveller scanning twelve identical
												// fares actually sees.
												eyebrow: <span className="best-mark is-first-class">
													{fareVerification === null
														? fareChecking ? 'Wird gepr\u00fcft' : 'Nicht best\u00e4tigt'
														: usesDeutschlandTicket
														? 'Aufpreis zum D-Ticket'
														: basePrice !== null ? '1. Klasse gesamt' : 'Nur Aufpreis'}
												</span>,
											}
											: {})}
										{...(rowNote ? { note: rowNote } : {})}
										{...(existingTicket ? {
											eyebrow: ticketEyebrow,
											priceSlot: (
												<span className={`existing-ticket-validity${
													existingTicket.validity === 'db-booking' ? ' is-confirmed' : ''}`}>
													{existingTicket.validity === 'db-booking' ? 'Ticket gilt' : 'selbst pr\u00fcfen'}
												</span>
											),
										} : {})}
										action={(
												<button
													type="button"
													className="chip-button"
													aria-pressed={renderedSelected}
												disabled={!existingTicket && (pricePending || (!totalKnown && totalChecking))}
												onClick={() => existingTicket || totalKnown
														? onSelect(renderedConnection)
														: retryRowPrice(connection)}
												>
													{renderedSelected
														? 'Gew\u00e4hlt'
												: !existingTicket && pricePending
														? 'Wird gepr\u00fcft'
												: existingTicket || totalKnown
															? 'W\u00e4hlen'
															: totalChecking ? 'Wird gepr\u00fcft' : 'Gesamtpreis pr\u00fcfen'}
												</button>
											)}
										onToggle={() => toggle(connection)}
									>
										{/* A text link, not a second button beside the one action (2026-09 audit, 6b). */}
									{!existingTicket && !options.firstClass && !ladders[key] && connection.refreshToken && (
											<button
												type="button"
												className="link-button caption connection-tariffs"
												onClick={() => void loadLadder(connection)}
											>
												Alle Tarife
											</button>
										)}
									{!existingTicket && (
										<FareLadder
											firstClass={options.firstClass}
											state={ladders[key] ?? { kind: 'idle' }}
											hasBahnCard={options.travellers.some(traveller => traveller.bahncard !== null)}
										/>
									)}
									</ConnectionRow>
									{comparisonAfterKey === key && comparisonRow}
								</Fragment>
							)
						})())}
							{/*
							  * After the day's own connections, for the same reason the
							  * second-station row answers a question the traveller did not ask
							  * the list. They searched one station,
							  * and a row for a DIFFERENT town opening the day pushed that
							  * station's own cheapest train below the fold.
							  */}
						{alternativeBest && alternativeStop && !alternativeListedAsSelection && (
							<StationComparisonRow
								connection={alternativeBest}
								stop={alternativeStop}
								namedStop={namedStop}
								arrival={alternativeIsArrival}
								firstClass={options.firstClass === true}
								deutschlandTicketUnchecked={anyDeutschlandTicket &&
									alternativeBest.deutschlandTicketCovered !== true}
								expanded={openKey === alternativeKey}
								selected={selectedKey === keyOf(alternativeBest)}
								delays={delays}
								score={scoreOf(alternativeBest)}
								namedPrice={recommended?.cheapest.hasPartialPrice === false
									? recommended.cheapest.price
									: null}
								onToggle={() => setOpenKey(current => current === alternativeKey ? null : alternativeKey)}
								onSelect={() => onSelect(alternativeBest)}
							/>
						)}
						</ul>
				)}


			{!existingTicket && <div className="day-footer">
				{/*
				  * Watching ONE day, not a window. Someone who already knows they
				  * travel on the 14th does not want the 3rd to be checked - and a
				  * rolling watch spends most of its request budget on days they will
				  * never book.
				  */}
				{watched
					? <p className="caption"><TicketIcon /> Dieser Tag wird beobachtet. Du findest den Preisalarm unter Preise.</p>
					: offerWatch && (
						<>
							<button type="button" className="is-primary" onClick={() => onWatchDay(cell.isoDay)}>
								Preis f&uuml;r diesen Tag beobachten
							</button>
							<p className="caption">
								Die App meldet jeden neuen Tiefstpreis f&uuml;r diesen Tag.
							</p>
						</>
					)}

				<ExternalBookingAction
					href={dayShopLink(origin, destination, cell.isoDay, options, {
						ownsDeutschlandTicket: allDeutschlandTicket,
					})}
					className="caption"
				>
					Alle Verbindungen f&uuml;r diesen Tag auf bahn.de
				</ExternalBookingAction>
				{/* "Preise unverbindlich" is said once, on the booking step where
				    the hand-off happens (2026-09-05 audit, B2). */}
			</div>}

			{onFilters && (
				<Sheet
					open={draftFilters !== null}
					title="Filter"
					action={(
						<button
							type="button"
							className="link-button caption"
							onClick={() => setDraftFilters(noFilters())}
						>
							Zur&uuml;cksetzen
						</button>
					)}
					onClose={closeFilters}
					footer={(
						<>
							{/* The sheet answers with the list it produces, not a bare "Fertig". */}
							<button type="button" className="is-primary is-block" onClick={applyFilters} disabled={!draftFiltersValid}>
								{draftCount === 1 ? '1 Verbindung zeigen' : `${draftCount} Verbindungen zeigen`}
							</button>
							<p className="caption">Standards legst du im Profil fest.</p>
						</>
					)}
				>
					{draftFilters && (
						<FilterFields
							filters={draftFilters}
							operators={operators}
							onChange={setDraftFilters}
							onValidityChange={setDraftFiltersValid}
						/>
					)}
				</Sheet>
			)}
			{onFilters && (
				<ConfirmationDialog
					open={askDiscardFilters}
					title="Filter anwenden?"
					description={'Du hast Filter ge\u00e4ndert. Ohne Anwenden bleibt die Liste, wie sie ist.'}
					cancelLabel="Verwerfen"
					confirmLabel={draftCount === 1 ? '1 Verbindung zeigen' : `${draftCount} Verbindungen zeigen`}
					onClose={() => setAskDiscardFilters(false)}
					onCancel={discardFilters}
					onConfirm={applyFilters}
					confirmDisabled={!draftFiltersValid}
				/>
			)}
		</div>
	)
}
