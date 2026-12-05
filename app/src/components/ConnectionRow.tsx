import type { ReactNode } from 'react'
import {
	OCCUPANCY_LABELS, delayLabel, formatClock, formatDuration, formatDurationCompact, formatEuro,
	occupancyLevel, transferMinutes,
} from '../lib/filters.js'
import { applyVoucher } from '../lib/voucher.js'
import { useVouchers } from './VoucherContext.js'
import { monthLabel, productShort, shortDate } from '../lib/labels.js'
import type { DelayRecord, DelayTable, RecentRecord } from '../lib/delay-table.js'
import type { ConnectionScore, ReliabilityPart } from '../lib/score.js'
import type { Connection, Leg, Realtime } from '../lib/types.js'
import { BEST_MARK_LABELS, marksInOrder, type BestMark } from '../lib/best-of.js'
import { AlertIcon, ChevronIcon, MinusIcon, PlusIcon, SeatIcon } from './Icons.js'
import { ReliabilityInfo } from './ReliabilityInfo.js'

const COUNT_FORMATTER = new Intl.NumberFormat('de-DE')

/**
 * From where the reliability dot turns green.
 *
 * The number carries the meaning either way - the dot only lets a scan find
 * the dependable rows. 80 is the top of the `minScore` filter's own ladder
 * (40/50/60/70), and the line the 2026-08 design draws: 89 green, 76 not.
 */
const RELIABLE_FROM = 80

const compactPeriodLabel = (from: string, to: string): string => {
	const start = monthLabel(from)
	const end = monthLabel(to)
	const startParts = start.split(' ')
	const endParts = end.split(' ')
	return startParts[1] && startParts[1] === endParts[1]
		? `${startParts[0]}\u2013${endParts[0]} ${endParts[1]}`
		: `${start}\u2013${end}`
}

const recentWindowEndLabel = (exclusiveEnd: string): string => {
	const lastDay = new Date(Date.parse(`${exclusiveEnd}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
	return shortDate(lastDay).replace(/^[^,]+,\s*/, '')
}

const arrivalClock = (scheduled: string, delayMinutes: number): string =>
	formatClock(new Date(new Date(scheduled).getTime() + delayMinutes * 60_000).toISOString())

const arrivalBasisLabel = (record: DelayRecord, leg: Leg): ReactNode => record.basis === 'category'
	? leg.category ? <>vergleichbare {leg.category}-Z&uuml;ge</> : 'vergleichbare Z\u00fcge'
	: record.basis === 'regional' ? <>Nahverkehr an {leg.to}</> : leg.line

/** The same observed clock pair on the comparison row and in its details. */
const ArrivalClocks = ({ leg, record, recent, delays, changes }: {
	leg: Leg
	record: DelayRecord
	recent: RecentRecord | null
	delays: DelayTable
	changes: number
}) => {
	const lead = recent && delays.recentDays !== null && delays.recentUntil !== null ? recent : null
	const typical = lead ?? record
	const period = compactPeriodLabel(delays.from, delays.to)
	return (
		<div className="arrival-clock-summary" role="group" aria-label={`Historische Ankunft in ${leg.to}`}>
			<p className="caption">Historische Ankunft &middot; {arrivalBasisLabel(record, leg)}{record.basis !== 'regional' && <> &middot; {leg.to}</>}{!lead && <> &middot; {period}</>}</p>
			{changes > 0 && <p className="caption">{changes === 1 ? 'Bei erreichtem Anschluss' : 'Bei erreichten Anschl\u00fcssen'}</p>}
			<div className="arrival-clocks">
				<div>
					<span className="caption">Meist angekommen</span><strong className="num">{arrivalClock(leg.arrival, typical.arrivalMedianMinutes)}</strong>
					{lead && <span className="caption">{delays.recentDays} Tage bis {recentWindowEndLabel(delays.recentUntil!)}</span>}
				</div>
				<div>
					<span className="caption">9 von 10 bis</span><strong className="num">{arrivalClock(leg.arrival, record.arrivalP90Minutes)}</strong>
					{lead && <span className="caption">{period}</span>}
				</div>
			</div>
		</div>
	)
}

const partBasisLabel = (basis: ReliabilityPart['basis']): string | null => {
	if (basis === 'category') return 'Wert aus vergleichbaren Z\u00fcgen'
	if (basis === 'regional') return 'Wert aus dem Nahverkehr an diesem Halt'
	return null
}

/** The score part that measured the change INTO this leg, if any. */
const transferPart = (score: ConnectionScore | null, leg: Leg): ReliabilityPart | null =>
	score?.parts.find(part => part.minutes !== null && part.label.startsWith(`Umstieg in ${leg.from},`)) ?? null

/**
 * How late DB expects this train to be, or nothing at all.
 *
 * Renders nothing below a minute, and nothing when there is no prognosis - the
 * two cases look the same to a traveller, and both mean "no reason to worry".
 * The expanded view is where the difference is spelled out.
 */
const Delay = ({ realtime }: { realtime: Realtime | null }) => {
	if (!realtime || realtime.delayMinutes < 1) return null
	return (
		<span className="delay num" title={`Erwartet ${formatClock(realtime.actual)} Uhr`}>
			+{realtime.delayMinutes}
			<span className="sr-only"> Minuten Versp&auml;tung erwartet</span>
		</span>
	)
}

/**
 * The journey as a proportional bar: riding in ink, waiting as a gap.
 *
 * A change is the part of a trip that goes wrong and the part a list of times
 * hides - "9 h 01 min, 1 Umstieg" says nothing about the 84 minutes of it spent
 * standing in Augsburg. The bar makes that one glance instead of two
 * subtractions, and it makes two connections comparable without expanding
 * either.
 *
 * Shown only when there IS a change; on a direct train it would be one solid
 * block carrying no information.
 */
const JourneyBar = ({ connection }: { connection: Connection }) => {
	const start = new Date(connection.departure).getTime()
	const total = new Date(connection.arrival).getTime() - start
	if (!(total > 0)) return null

	const parts = connection.legs
		.map(leg => {
			const from = new Date(leg.departure).getTime()
			const to = new Date(leg.arrival).getTime()
			if (Number.isNaN(from) || Number.isNaN(to) || to <= from) return null
			return { leg, offset: (from - start) / total, width: (to - from) / total }
		})
		.filter((part): part is { leg: Leg, offset: number, width: number } => part !== null)
	if (parts.length === 0) return null

	const waiting = Math.round((total - parts.reduce((sum, part) => sum + part.width * total, 0)) / 60000)

	return (
		<span
			className="journey-bar"
			role="img"
			aria-label={waiting > 0
				? `Reiseverlauf, davon ${waiting} Minuten Umstieg`
				: 'Reiseverlauf ohne Wartezeit'}
		>
			{parts.map((part, index) => (
				<span
					key={`${part.leg.departure}-${index}`}
					className={part.leg.product === 'WALK' ? 'is-walk' : ''}
					style={{ left: `${part.offset * 100}%`, width: `${part.width * 100}%` }}
				/>
			))}
		</span>
	)
}

/**
 * The chance a change holds, as one word (2026-09-17, Entwurf 2a).
 *
 * A traveller asking "how likely do I miss it" is not answered by "50 %
 * Anschlusschance"; they are answered by a tier and the miss share in the
 * same "N von 10" language as the arrival. The cut points are a proposal Max
 * approved with 2a: sicher from 90, meist sicher from 75, knapp from 55,
 * unsicher below. Derived from the fitted probability, so it inherits its
 * calibration and stays historical evidence rather than a forecast.
 */
const transferTier = (probability: number): string => {
	const percent = Math.round(probability * 100)
	if (percent >= 90) return 'Anschluss sicher'
	if (percent >= 75) return 'Anschluss meist sicher'
	if (percent >= 55) return 'Anschluss knapp'
	return 'Anschluss unsicher'
}

/** "5 von 10 Fahrten verpassen ihn" - the miss share of a change, in tenths. */
export const MissedShare = ({ probability }: { probability: number }) => {
	const missed = 10 - Math.round(probability * 10)
	if (missed <= 0) return <>fast keine Fahrt verpasst ihn</>
	if (missed === 1) return <>1 von 10 Fahrten verpasst ihn</>
	return <>{missed} von 10 Fahrten verpassen ihn</>
}

/** "5 von 10 Fahrten kommen zu spaet" - the late share of an arrival, in tenths. */
const LateShare = ({ punctualPercent }: { punctualPercent: number }) => {
	const late = 10 - Math.round(punctualPercent / 10)
	if (late <= 0) return <>Fast alle Fahrten kommen p&uuml;nktlich.</>
	if (late === 1) return <>1 von 10 Fahrten kommt zu sp&auml;t.</>
	return <>{late} von 10 Fahrten kommen zu sp&auml;t.</>
}

/**
 * The approved 1a clock pair uses observed median and season p90 values.
 * A differing recent median keeps its own window. Definitions and reliability
 * remain in the disclosure rather than becoming a second headline statistic.
 */
const ArrivalProfile = ({
	leg, record, recent, delays, basisLabel, notableCancellation, reliability, changes, score,
}: {
	leg: Leg
	record: DelayRecord
	recent: RecentRecord | null
	delays: DelayTable
	/** Whose record this is: the train, "vergleichbare ICE-Zuege" or the stop's regional trains. */
	basisLabel: ReactNode
	notableCancellation: boolean
	/** The journey's reliability score, 0-100, or null when it could not be measured. */
	reliability: number | null
	changes: number
	score: ConnectionScore | null
}) => {
	const period = compactPeriodLabel(delays.from, delays.to)
	const lead = recent && delays.recentDays !== null && delays.recentUntil !== null ? recent : null
	const typical = lead ?? record
	const usual = arrivalClock(leg.arrival, typical.arrivalMedianMinutes)
	const latest = arrivalClock(leg.arrival, record.arrivalP90Minutes)
	const tenths = (percent: number): number => Math.round(percent / 10)
	// Which changes were measured on comparable trains rather than the train
	// itself: the one honesty note the transfer box no longer carries.
	const approximated = (score?.parts ?? []).filter(part => part.minutes !== null && part.basis !== 'train')
	return (
		<section
			className="arrival-profile"
			role="group"
			aria-label={`Messwerte zur Ankunft in ${leg.to}`}
			data-season-punctual={record.arrivalPunctualPercent}
		>
			<div className="arrival-guidance">
				<ArrivalClocks leg={leg} record={record} recent={recent} delays={delays} changes={changes} />
				<span className="caption"><LateShare punctualPercent={typical.arrivalPunctualPercent} /></span>
				{notableCancellation && (
					<span className="caption">
						<small>F&auml;llt auff&auml;llig oft aus: {record.cancelledPercent}&nbsp;% der Fahrten.</small>
					</span>
				)}
			</div>
			<details className="arrival-method">
				<summary>
					<span>Zuverl&auml;ssigkeit im Detail</span>
					<span className="arrival-method-toggle" aria-hidden="true"><PlusIcon /><MinusIcon /></span>
				</summary>
				<div className="arrival-method-body">
					<p className="caption num">
						9 von 10 Fahrten waren bis {latest} da, die H&auml;lfte bis {usual}.
						{' '}{tenths(typical.arrivalPunctualPercent)} von 10 kamen p&uuml;nktlich an
						{' '}(<span className="num">{typical.arrivalPunctualPercent}&nbsp;%</span>, weniger als {delays.punctualUnderMinutes} min Versp&auml;tung, wie die DB es z&auml;hlt).
						{record.cancelledPercent > 0 && <> {record.cancelledPercent}&nbsp;% fielen aus.</>}
					</p>
					{lead && delays.recentDays !== null && delays.recentUntil !== null && (
						<p className="caption num">
							Das sind die letzten {delays.recentDays} Tage bis {recentWindowEndLabel(delays.recentUntil)}
							{' '}({COUNT_FORMATTER.format(lead.observations)} Ank&uuml;nfte).
							{' '}{period}: {tenths(record.arrivalPunctualPercent)} von 10 p&uuml;nktlich
							{' '}(<span className="num">{record.arrivalPunctualPercent}&nbsp;%</span>).
						</p>
					)}
					{reliability !== null && (
						<p className="caption">
							<strong className="num">{reliability}&nbsp;% zuverl&auml;ssig:</strong>
							{' '}{reliability} von 100 vergleichbaren Fahrten verliefen wie geplant &ndash;
							{' '}{changes === 1 ? 'Anschluss erreicht, ' : changes > 1 ? 'alle Anschl\u00fcsse erreicht, ' : ''}
							p&uuml;nktlich am Ziel, kein Ausfall.
						</p>
					)}
					{approximated.map(part => (
						<p key={part.label} className="caption">
							{part.label.replace(/^Umstieg in (.+), \d+ min$/, 'Anschluss in $1')}: {partBasisLabel(part.basis)}.
						</p>
					))}
					<p className="caption">
						{period} {'\u00b7'} {basisLabel} {'\u00b7'} {COUNT_FORMATTER.format(record.observations)} Ank&uuml;nfte.
						{' '}Historische Werte, keine Vorhersage f&uuml;r deinen Reisetag.
					</p>
				</div>
			</details>
		</section>
	)
}

/**
 * One leg of the timeline: departure stop, the service line, arrival stop -
 * and, before it, the change into it as one sunken box carrying the window,
 * its measured chance and the onward platform (2026-08 design).
 */
/** The next train the day's list offers from a change, should the booked one be missed. */
export type OnwardAfterMiss = (station: string, afterDeparture: string) => { departure: string, arrival: string } | null

/**
 * Which leg gets the measured arrival under its stop: only the ANCHOR, the
 * last leg with a record - the destination, or the last train before an
 * unlisted S-Bahn or bus to the door. Between 2026-09-06 and 2026-09-17
 * every long-distance train carried its own figures too; Entwurf 2a dropped
 * that, because the transfer box now says what a feeder's lateness means
 * for the change, and a second block of figures per train was the noise
 * travellers could not read past.
 */
type LegProfile = 'anchor' | null

const legProfiles = (itinerary: Leg[], delays: DelayTable | null): LegProfile[] => {
	if (!delays) return itinerary.map(() => null)
	const measured = itinerary.map(leg => leg.product !== 'WALK' && delays.lookup(leg, 'to') !== null)
	const anchor = measured.lastIndexOf(true)
	return itinerary.map((_, index) => index === anchor ? 'anchor' : null)
}

/** Same-station platform walks belong to the transfer, not a second boarding gap. */
const transferPredecessor = (legs: readonly Leg[], index: number): Leg | null => {
	const previous = legs[index - 1] ?? null
	const current = legs[index]
	const stationId = current?.fromExtId
	if (!previous || previous.product !== 'WALK' || current?.product === 'WALK' || !stationId) return previous
	let before = index - 1
	while (before >= 0 && legs[before].product === 'WALK') {
		const walk = legs[before]
		// Equal labels are not station identity: an inter-station walk or an
		// unknown endpoint must retain its actual post-walk boarding window.
		if (walk.fromExtId !== stationId || walk.toExtId !== stationId) return previous
		before--
	}
	const arriving = legs[before]
	return arriving?.toExtId === stationId ? arriving : previous
}

const ItineraryLeg = ({
	leg, previous, last, profile, firstClass, score, delays, notableCancellation, reliability, changes,
	plannedArrival, onwardAfterMiss,
}: {
	leg: Leg
	previous: Leg | null
	last: boolean
	profile: LegProfile
	firstClass: boolean
	score: ConnectionScore | null
	delays: DelayTable | null
	notableCancellation: boolean
	reliability: number | null
	changes: number
	/** The journey's planned arrival, so a missed change can say how much later you are. */
	plannedArrival: string
	onwardAfterMiss?: OnwardAfterMiss | undefined
}) => {
	// Never into a walk: the walk IS the transfer, so a gap row in front of it
	// announced "0 min Umstieg - knapp" between a tram and the Fussweg leaving
	// the same stop in the same minute (tester report 2026-08-20, Stuttgart
	// Flughafen/Messe -> Muenchen Hbf). Same-station walks are already folded
	// into `previous`; an inter-station walk retains its boarding window.
	const gap = previous && leg.product !== 'WALK'
		? transferMinutes(previous.arrival, leg.departure)
		: null
	const chance = gap !== null ? transferPart(score, leg) : null
	// The ARRIVAL end: leaving on time and arriving late is the ordinary failure,
	// and on a trip with a change it is the arrival that decides whether the
	// connection holds.
	const record = profile ? delays?.lookup(leg, 'to') ?? null : null
	// The 30-day layer only ships rows that DISAGREE with the season figure, so
	// a hit here is itself the message - and it carries no p90, which is why the
	// cards stay on the season row and the recent figure gets a labelled pair of
	// its own instead of silently mixing two windows.
	const recentRow = profile ? delays?.recent(leg, 'to') ?? null : null
	const platformChanged = leg.fromPlatformActual !== null && leg.fromPlatformActual !== leg.fromPlatform
	const departurePlatform = leg.fromPlatformActual ?? leg.fromPlatform
	const recordBasis = record ? arrivalBasisLabel(record, leg) : leg.line
	const walk = leg.product === 'WALK'
	const isSprinter = leg.amenities.includes('Sprinter') || leg.amenities.includes('ICE Sprinter')
	const onboardAmenities = leg.amenities.filter(amenity =>
		amenity !== 'Sprinter' && amenity !== 'ICE Sprinter')
	// The priced class only where a leg's class says something the day head
	// does not: first class, or a train that has none (2026-08 design).
	const classTag = walk ? null
		: leg.firstClassUnavailable ? 'Zug nur 2. Klasse'
		: firstClass ? 'Preis 1. Klasse'
		: null
	const legLoad = walk ? 0 : occupancyLevel(leg.occupancy, firstClass)
	// The product only where the line does not already say it: "RE 4711"
	// needs no "RE", a "STB U6" tram does say "Tram".
	const productChip = !walk && leg.product && !leg.line.startsWith(productShort(leg.product))
		? productShort(leg.product)
		: null
	// What the same list offers from this station after the booked train, so
	// a missed change has a named answer (2026-09-05 audit, 6b). Read from
	// connections already loaded - it costs no request.
	const onward = gap !== null && onwardAfterMiss ? onwardAfterMiss(leg.from, leg.departure) : null
	const laterBy = onward ? transferMinutes(plannedArrival, onward.arrival) : null

	return (
		<li className={`itinerary-leg${walk ? ' is-walk' : ''}`}>
			{gap !== null && (
				<>
					<span className="itinerary-rail is-transfer" aria-hidden="true" />
					<div className="itinerary-transfer">
						{/*
						  * The change as advice (2026-09-17, Entwurf 2a): a tier word, the
						  * miss share in tenths, and what missing it costs. Without a
						  * measured chance the box keeps the window and, under ten minutes,
						  * the word "knapp". Long waits read better in hours: "1 h 24 min
						  * Wartezeit" lands, "84 min Umstieg" has to be divided first.
						  */}
						<strong>
							{chance
								? transferTier(chance.probability)
								: <>
									{gap >= 60 ? formatDuration(gap * 60_000) : `${gap} min`}
									{gap >= 60 ? ' Wartezeit' : ' Umstieg'}
									{gap < 10 ? ' \u2013 knapp' : null}
								</>}
						</strong>
						{chance && (
							<span className="caption">
								{gap >= 60 ? formatDuration(gap * 60_000) : `${gap} min`}
								{gap >= 60 ? ' Wartezeit' : ' Umstieg'}
								{' \u00b7 '}<MissedShare probability={chance.probability} />
							</span>
						)}
						<span className="caption">
							weiter {formatClock(leg.departure)}
							{departurePlatform && <> ab Gleis {departurePlatform}</>}
							{previous?.samePlatformAfter && ', gleicher Bahnsteig'}
						</span>
						{onward && (
							<span className="caption">
								Verpasst: {formatClock(onward.departure)} weiter,
								{laterBy !== null && laterBy > 0
									? <> {delayLabel(laterBy).replace(/^\+/, '')} sp&auml;ter da</>
									: <> Ankunft {formatClock(onward.arrival)}</>}
							</span>
						)}
					</div>
				</>
			)}
			<span className="itinerary-time num">
				{formatClock(leg.departure)}
				<Delay realtime={leg.departureRealtime} />
			</span>
			<span className="itinerary-dot" aria-hidden="true" />
			<strong className="itinerary-stop">{leg.from}</strong>
			<span className="itinerary-platform caption">{leg.fromPlatform && <>Gl. {leg.fromPlatform}</>}</span>
			{platformChanged && (
				<>
					<span className="itinerary-rail" aria-hidden="true" />
					<span className="itinerary-service caption is-strong">
						Heute Gleis {leg.fromPlatformActual} statt Gleis {leg.fromPlatform}
					</span>
				</>
			)}
			<span className="itinerary-rail" aria-hidden="true" />
			{/*
			  * The train's facts as a row of chips under its name (2026-09-05
			  * audit, 6b) instead of one long sentence: type, occupancy of THIS
			  * train, what is on board, who runs it, the priced class. The
			  * direction stays a line of its own only when the train goes on
			  * beyond the traveller's stop - that is what the platform sign says.
			  */}
			<span className="itinerary-service caption">
				<strong>{leg.line}</strong>
				{(productChip || isSprinter || legLoad > 0 || onboardAmenities.length > 0 || leg.operator || classTag) && (
					<span className="itinerary-facts">
						{productChip && <span className="fact-chip">{productChip}</span>}
						{isSprinter && <span className="fact-chip">Sprinter</span>}
						{legLoad > 0 && <span className="fact-chip">Auslastung {OCCUPANCY_LABELS[legLoad]}</span>}
						{onboardAmenities.map(amenity => <span key={amenity} className="fact-chip">{amenity}</span>)}
						{leg.operator && <span className="fact-chip">{leg.operator}</span>}
						{classTag && (
							<span className={`travel-class-tag leg-class-tag${firstClass && !leg.firstClassUnavailable
								? ' is-first'
								: ''}${leg.firstClassUnavailable ? ' is-unavailable' : ''}`}>
								{classTag}
							</span>
						)}
					</span>
				)}
				{leg.direction && leg.direction !== leg.to && (
					<span className="itinerary-direction">Richtung {leg.direction}</span>
				)}
			</span>
			<span className="itinerary-time num">
				{formatClock(leg.arrival)}
				<Delay realtime={leg.arrivalRealtime} />
			</span>
			<span className={`itinerary-dot${last ? '' : ' is-open'}`} aria-hidden="true" />
			<strong className="itinerary-stop">{leg.to}</strong>
			<span className="itinerary-platform caption">{leg.toPlatform && <>Gl. {leg.toPlatform}</>}</span>
			{record && delays && (
				<ArrivalProfile
					leg={leg}
					record={record}
					recent={recentRow}
					delays={delays}
					basisLabel={recordBasis}
					notableCancellation={notableCancellation}
					reliability={reliability}
					changes={changes}
					score={score}
				/>
			)}
		</li>
	)
}

/** The legs the score could not measure; the chances themselves sit in the transfer boxes. */
const ScoreBreakdown = ({ score }: { score: ConnectionScore }) => {
	if (score.uncovered.length === 0) return null
	return (
		<section className="score-detail" aria-label="Fehlende Daten">
			<h4>Fehlende Daten</h4>
			<p className="caption">
				F&uuml;r {score.uncovered.join(', ')} fehlen Daten. Die Zuverl&auml;ssigkeit
				{' '}ber&uuml;cksichtigt deshalb nur den &uuml;brigen Teil der Reise.
			</p>
		</section>
	)
}

/**
 * The weakest leg's punctuality, which is the journey's.
 *
 * A trip is only as reliable as the leg that makes you miss the change, so the
 * minimum is the honest single figure - an average over legs would let a
 * dependable second half hide a first half that strands you in Fulda.
 *
 * This is what `FareFilters.minPunctualPercent` filters on, and it stays a
 * per-leg minimum rather than becoming the Zuverlaessigkeits-Score: that filter
 * is persisted in watch configuration, and changing what it means would change
 * what every stored watch is asking for. The score has its own filter beside it.
 *
 * The SHORTCUT that used to live here - "the minimum ignores how much slack each
 * change actually has" - is resolved: slack IS modelled now, in `score.ts`,
 * which is what the Zuverlaessigkeits-Score exists to express. This function
 * deliberately keeps the old, simpler meaning for the old, simpler filter.
 */
export const weakestLeg = (connection: Connection, delays: DelayTable | null): number | null => {
	if (!delays) return null
	let worst: number | null = null
	for (const leg of connection.legs) {
		const record = delays.lookup(leg, 'to')
		if (record && (worst === null || record.arrivalPunctualPercent < worst)) {
			worst = record.arrivalPunctualPercent
		}
	}
	return worst
}

/** The train labels of a connection as the row names them: "ICE 599 -> ICE 1601". */
export const trainLabels = (connection: Connection): string => {
	const trains = connection.legs.filter(leg => leg.product !== 'WALK').map(leg => leg.line)
	return trains.slice(0, 3).join(' \u2192 ') + (trains.length > 3 ? ' \u2026' : '')
}

/**
 * The one Kennzahl line: reliability as a dot plus the figure, occupancy as a
 * seat plus the word (2026-08 design). Neither colour nor icon stands alone -
 * the number and the word carry the meaning.
 */
export const ConnectionFacts = ({ reliability, partial, period, uncovered, load, hideUnknownLoad, children }: {
	/** 0-100, or null when the journey could not be measured. */
	reliability: number | null
	/** The figure covers only part of the journey. */
	partial?: boolean
	period?: string | null
	uncovered?: string[]
	/** Occupancy level 1-4, or 0 when unknown. */
	load: number
	/**
	 * Drop the seat fact instead of saying "unbekannt".
	 *
	 * The search list says it, because there the gap IS the answer: DB reports
	 * occupancy for most long-distance trains, so its absence is a fact about
	 * this train. A rescue row comes from a query that carries no occupancy at
	 * all, so the same word would describe the request, not the train.
	 */
	hideUnknownLoad?: boolean
	/** A further fact, such as a rescue row's delay against the booked arrival. */
	children?: ReactNode
}) => (
	<div className="connection-facts" role="group" aria-label="Verbindungswerte">
		<ReliabilityInfo
			reliability={reliability}
			partial={partial === true}
			good={reliability !== null && reliability >= RELIABLE_FROM}
			period={period ?? null}
			uncovered={uncovered ?? []}
		/>
		{(load > 0 || hideUnknownLoad !== true) && (
			<span className="connection-load caption">
				<SeatIcon />
				<span>Auslastung </span>
				{load > 0 ? OCCUPANCY_LABELS[load] : 'unbekannt'}
			</span>
		)}
		{children}
	</div>
)

/**
 * One priced connection as a card (2026-08 design): three anchors - clock,
 * duration, price - with one fact under each, then one line of Kennzahlen and
 * the actions. Everything else DB knows - platforms, onboard facilities, the
 * measured arrivals, the disruption text - lives one tap down, because putting
 * it all on the row turns a comparison list into a wall of text.
 *
 * Shared by the day list, the trip summary and the Fahrten rescue list, so the
 * three read the same way: a row without a score passes `reliabilityPercent`,
 * a row without a fare fills the price anchor through `priceSlot`.
 */
export const ConnectionRow = ({
	connection, expanded, selected, firstClass, action, note, markers, eyebrow, className,
	delays, score, reliabilityPercent, hideUnknownLoad, priceSlot, fastestDurationMs, showClass, trainNote, facts, showArrivalSummary = true,
	onwardAfterMiss, onToggle, children,
}: {
	connection: Connection
	expanded: boolean
	/** This is the connection the trip will be booked with. */
	selected?: boolean
	firstClass: boolean
	/**
	 * Which of the day's best-of marks this row earns - Guenstigste, Schnellste,
	 * Zuverlaessigste, Bester Kompromiss - shown as chips so the four axes are scannable
	 * without sorting the list four times. Only ever set where the winners differ.
	 */
	markers?: BestMark[]
	/** A chip in the row's chip line, before the best-of marks: "Zweites Ziel", "Nicht bestaetigt". */
	eyebrow?: ReactNode
	/** A visual variant owned by the caller; the shared row keeps its structure. */
	className?: string
	/**
	 * What this row does next, in the footer beside the details control:
	 * choosing it in a leg step, sharing it in the summary, following it in
	 * Fahrten. The row never books on its own - the hand-off to bahn.de happens
	 * once, on the last step, for the whole trip.
	 */
	action?: ReactNode
	/**
	 * One line about this row's standing in the list - why it was preselected,
	 * or what its fare compares against. Under the head, never inside it.
	 */
	note?: ReactNode
	/** The shipped delay table, or null while its chunk is still loading. */
	delays: DelayTable | null
	/** Both scores for this connection, or null until the table and weights land. */
	score: ConnectionScore | null
	/** The booking summary keeps its compact leg row; comparisons expose the clock pair. */
	showArrivalSummary?: boolean
	/**
	 * A reliability figure computed elsewhere, for a caller that has none of the
	 * score's internals - the Fahrten rescue list. Wins over `score.reliability`.
	 */
	reliabilityPercent?: number | null
	/** Drop the seat fact rather than saying "unbekannt" - see `ConnectionFacts`. */
	hideUnknownLoad?: boolean
	/** What stands in the price anchor when there is no fare: "+53 min" on a rescue row. */
	priceSlot?: ReactNode
	/** The shortest journey offered that day, for the Reisezeit comparison in the details. */
	fastestDurationMs?: number | undefined
	/**
	 * Say the class on this row. The day head says it once for the whole list,
	 * so only a row in a DIFFERENT class - the first-class comparison, a mixed
	 * summary - carries the tag (2026-08 design).
	 */
	showClass?: boolean
	/** Appended to the train labels: "nach Berlin Hbf" when a second station is compared. */
	trainNote?: ReactNode
	/** A further Kennzahl beside reliability and occupancy. */
	facts?: ReactNode
	/** The list's own answer to a missed change, for the transfer box in the details. */
	onwardAfterMiss?: OnwardAfterMiss | undefined
	onToggle: () => void
	children?: ReactNode
}) => {
	// DB can encode a transfer as its own zero-minute section - a "Fahrrad" one
	// at the same stop, measured Stuttgart Flughafen/Messe -> Muenchen Hbf on
	// 2026-08-28 (tester report 2026-08-20). No times moved, no instruction
	// given, so the row said nothing and read as a phantom leg.
	const itinerary = connection.legs.filter(leg =>
		leg.product !== 'WALK' ||
		new Date(leg.arrival).getTime() > new Date(leg.departure).getTime())
	const profiles = legProfiles(itinerary, delays)
	const arrivalLeg = itinerary[profiles.indexOf('anchor')] ?? null
	const arrivalRecord = arrivalLeg && delays ? delays.lookup(arrivalLeg, 'to') : null
	const showArrivalClocks = showArrivalSummary && !expanded && !connection.cancelled && arrivalLeg !== null && arrivalRecord !== null && delays !== null
	const rail = connection.legs.filter(leg => leg.product !== 'WALK')
	const gaps = rail.slice(1)
		.map((leg, index) => transferMinutes(rail[index].arrival, leg.departure))
		.filter((gap): gap is number => gap !== null)
	const tightest = gaps.length ? Math.min(...gaps) : null
	const load = occupancyLevel(connection.occupancy, firstClass)
	const price = connection.price
	const urgent = connection.notices.filter(notice => notice.priority === 'HOCH')
	const routine = connection.notices.filter(notice => notice.priority !== 'HOCH')
	const bestMarks = marksInOrder(markers)
	const reliability = reliabilityPercent !== undefined ? reliabilityPercent : score?.reliability ?? null
	const slower = fastestDurationMs && fastestDurationMs > 0
		? Math.max(0, connection.durationMs - fastestDurationMs)
		: null
	const withSource = price === 0 && connection.deutschlandTicketCovered === true
	// A personal DB voucher from Profil: the anchor says what the traveller
	// pays, the note keeps DB's list price. Never on a partial fare.
	const voucher = connection.hasPartialPrice ? null : applyVoucher(price, useVouchers())

	// One chevron: in the foot to open, in the head to close (2026-09-05 audit,
	// 6b). The open card ends on its single action instead of a "Schliessen".
	const toggle = (
		<button
			type="button"
			className={`icon-button connection-disclosure${expanded ? ' is-open' : ''}`}
			aria-label={expanded ? 'Details schlie\u00dfen' : 'Details anzeigen'}
			aria-expanded={expanded}
			onClick={onToggle}
		>
			<ChevronIcon />
		</button>
	)
	// Beside the price rather than as a sentence of its own in the details.
	const compare = expanded && slower !== null && slower > 0
		? `${formatDuration(slower)} l\u00e4nger als die schnellste`
		: null

	const kennzahlen = (
		<ConnectionFacts
			reliability={reliability}
			partial={reliability !== null && (score?.uncovered.length ?? 0) > 0}
			period={delays ? compactPeriodLabel(delays.from, delays.to) : null}
			uncovered={score?.uncovered ?? []}
			load={load}
			{...(hideUnknownLoad === true ? { hideUnknownLoad: true } : {})}
		>
			{facts}
		</ConnectionFacts>
	)

	return (
		<li className={`connection${connection.cancelled ? ' is-cancelled' : ''}${selected ? ' is-selected' : ''}${className ? ` ${className}` : ''}`}>
			{(eyebrow || bestMarks.length > 0 || expanded) && (
				<div className="best-marks">
					{eyebrow}
					{bestMarks.map(mark => (
						<span key={mark} className={`best-mark is-${mark}`}>{BEST_MARK_LABELS[mark]}</span>
					))}
					{expanded && toggle}
				</div>
			)}
			<div className="connection-head">
				<span className="connection-clock num">
					<span className="connection-clock-part">{formatClock(connection.departure)}</span>
					<span className="connection-clock-separator">{'\u2013'}</span>
					<span className="connection-clock-part">{formatClock(connection.arrival)}</span>
					<Delay realtime={connection.arrivalRealtime} />
				</span>
				<span className="connection-duration num">{formatDurationCompact(connection.durationMs)}</span>
				<span className={`connection-price num${withSource ? ' has-source' : ''}${price === null && !priceSlot ? ' is-pending' : ''}`}>
					{priceSlot ?? (price === null
						? 'Preis wird gepr\u00fcft'
						: <>{formatEuro(voucher ? voucher.price : price)} {'\u20ac'}</>)}
				</span>
				<span className="connection-trains caption">
					{trainLabels(connection)}
					{trainNote && <> {'\u00b7'} {trainNote}</>}
				</span>
				<span className="connection-transfer caption">
					{connection.changes === 0
						? 'Direkt'
						: (
							<>
								<JourneyBar connection={connection} />
								<span>
									{connection.changes === 1
										? <>Umstieg{tightest !== null && <> {tightest} min</>}</>
										: <>{connection.changes} Umstiege{tightest !== null && <>, knappster {tightest} min</>}</>}
								</span>
							</>
						)}
				</span>
				{withSource && (
					<span className="connection-price-notes caption">
						<span className="connection-price-source">mit D-Ticket</span>
					</span>
				)}
				{voucher && (
					<span className="connection-price-notes caption">
						<span className="connection-price-source">mit Gutschein statt {formatEuro(voucher.listPrice)} {'\u20ac'}</span>
					</span>
				)}
				{showClass && (
					<span className="connection-meta caption">
						<span className={`travel-class-tag${firstClass ? ' is-first' : ''}`}>
							{firstClass ? '1. Klasse' : '2. Klasse'}
						</span>
						{' \u00b7 '}<span className="operator-tag">DB</span>
					</span>
				)}
			</div>

			{/*
			  * The action sits on the collapsed row, not behind the expander: a
			  * traveller who has read the times and the price has already decided,
			  * and making them expand the row first put a tap between the decision
			  * and the act. Opened, the same action closes the details instead.
			  */}
			<div className={`connection-foot${showArrivalClocks ? ' has-arrival-clocks' : ''}`}>
				{kennzahlen}
				{showArrivalClocks && (
					<ArrivalClocks leg={arrivalLeg} record={arrivalRecord} recent={delays.recent(arrivalLeg, 'to')} delays={delays} changes={connection.changes} />
				)}
				{!expanded && (
					<span className="connection-actions">
						{toggle}
						{action}
					</span>
				)}
			</div>

			{note && <p className="connection-note caption">{note}</p>}

			{connection.deutschlandTicketCovered && connection.price === null && (
				<p className="hint">
					D-Ticket deckt diese Verbindung; Restpreis der Gruppe folgt in der &Uuml;bersicht.
				</p>
			)}

			{connection.hasPartialPrice && (
				<p className="notice is-warn is-compact">
					<AlertIcon />
					Dieser Preis deckt nur den Teil der Strecke, den DB verkauft.
				</p>
			)}
			{connection.cancelled && (
				<p className="notice is-warn is-compact"><AlertIcon /> Teile dieser Verbindung fallen aus.</p>
			)}
			{/*
			  * Only HOCH reaches the row, and only as ONE line.
			  *
			  * Measured on Berlin -> Muenchen for 9 August 2026: DB attached
			  * "Der Zug faellt zwischen Bamberg und Bamberg aus" as HOCH and
			  * "RE 14, RE 19, RE 20 und S 1 - Bauarbeiten" as NIEDRIG. The second
			  * rides on every connection of the day and names lines this journey
			  * never touches, so showing both alike spent the row on noise.
			  *
			  * The full text used to sit here too, and DB writes paragraphs - on a
			  * list of a dozen connections that buried the times and the fares the
			  * list exists to compare. A disruption still must not be hidden, so
			  * the row keeps a one-line marker and the wording moves into the
			  * expander, one tap away.
			  */}
			{urgent.length > 0 && (
				<p className="notice is-warn is-compact">
					<AlertIcon />
					{urgent.length === 1
						? 'St\u00f6rung gemeldet'
						: `${urgent.length} St\u00f6rungen gemeldet`}
					{!connection.cancelled && ' \u00b7 wird weiter verkauft'}
				</p>
			)}

			{expanded && (
				<div className="connection-detail">
					{/*
					  * First line of the details, as the gallery has it (S5): in the price
					  * column it widened that column until the duration and the transfer
					  * note stood one word per line (Pixel 7a, 2026-09-07).
					  */}
					{compare && <p className="connection-compare caption">{compare}</p>}
					<h4 className="sr-only">Reiseverlauf</h4>
					<ol className="itinerary">
						{itinerary.map((leg, index) => (
							<ItineraryLeg
								key={`${leg.departure}-${leg.line}-${index}`}
								leg={leg}
								firstClass={firstClass}
								previous={transferPredecessor(itinerary, index)}
								last={index === itinerary.length - 1}
								profile={profiles[index]}
								score={score}
								delays={delays}
								notableCancellation={score?.cancellations.some(one => one.line === leg.line) ?? false}
								reliability={reliability}
								changes={connection.changes}
								plannedArrival={connection.arrival}
								onwardAfterMiss={onwardAfterMiss}
							/>
						))}
					</ol>
					{/* The wording the row's one-line marker stands for. */}
					{urgent.map(notice => (
						<p key={notice.text} className="notice is-warn">
							<AlertIcon /> {notice.text}
						</p>
					))}
					{routine.length > 0 && (
						// Down here rather than on the row: DB ranked these below the
						// ones above, and most of them are line-wide roadworks that
						// this journey only passes near.
						<details className="disclosure more-notices">
							<summary>
								{routine.length} {routine.length === 1 ? 'weiterer Hinweis' : 'weitere Hinweise'} zur Strecke
							</summary>
							{routine.map(notice => (
								<p key={notice.text} className="caption">{notice.text}</p>
							))}
						</details>
					)}
					{score && <ScoreBreakdown score={score} />}
					{children}
					{action && <div className="connection-actions is-detail">{action}</div>}
				</div>
			)}
		</li>
	)
}
