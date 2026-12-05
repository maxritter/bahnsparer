// The companion's building blocks (2026-08 design): the carriage-order card,
// the transfer card, the alternatives list after a rescue search, and the
// clock helpers they share with the screen in JourneyCompanionView.tsx.

import { useState, type ReactNode } from 'react'
import { delayLabel, formatClock } from '../lib/filters.js'
import { transferAtRisk, type JourneyTransfer, type TransferTier } from '../lib/journey-track.js'
import type { ConnectionScore } from '../lib/score.js'
import type { DelayTable } from '../lib/delay-table.js'
import type { RescueOption, RescueResult } from '../lib/rescue.js'
import type { Connection, Leg } from '../lib/types.js'
import type { CoachSequence, Wagon, WagonAmenity } from '../lib/wagenreihung.js'
import { ConnectionRow, MissedShare } from './ConnectionRow.js'

export type Async<T> = { kind: 'idle' } | { kind: 'loading' } | { kind: 'done', value: T }

export const hhmm = (iso: string): string => (iso ? iso.slice(11, 16) : '')

/**
 * The wall-clock time `min` minutes after `iso`, in the ISO's OWN offset - not
 * UTC. Adding to `new Date(iso)` and reading toISOString() would render the
 * delayed time in UTC (~2h off in Berlin summer); instead add to the wall HH:MM.
 */
export const shift = (iso: string, min: number): string => {
	if (!min) return hhmm(iso)
	const [hours, minutes] = iso.slice(11, 16).split(':').map(Number)
	const total = (((hours * 60 + minutes + min) % 1440) + 1440) % 1440
	return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

/** A live time as the tile rows write it: "12:34 (+8)". */
export const clockWithDelay = (iso: string, delayMin: number): ReactNode => (
	<>
		<span className="num">{shift(iso, delayMin)}</span>
		{delayMin > 0 && <> (+{delayMin})</>}
	</>
)

/**
 * What each tier is called, and the one phrase that reads it.
 *
 * The phrase names the finding in the register of `bahnsparer-voice.md`: the
 * app reports, it does not exclaim. The chip carries the tier word; the
 * detail line carries the phrase after the times.
 */
export const TIER_TEXT: Record<TransferTier, { label: string | null, phrase: string }> = {
	comfortable: { label: null, phrase: 'viel Zeit zum Umsteigen' },
	good: { label: null, phrase: 'klappt meistens entspannt' },
	fine: { label: null, phrase: 'sollte klappen' },
	tight: { label: 'Knapp', phrase: 'wird oft knapp' },
	risky: { label: 'Riskant', phrase: 'klappt selten' },
	missed: { label: 'Anschluss gef\u00e4hrdet', phrase: 'nach aktuellem Stand nicht erreichbar' },
}

/** Short marks for the amenities worth showing on a carriage. */
const AMENITY_TEXT: Record<WagonAmenity, string> = {
	bike: 'Fahrrad',
	quiet: 'Ruhe',
	family: 'Familie',
	wheelchair: 'Rollstuhl',
	wheelchairToilet: 'Rollstuhl-WC',
	comfort: 'Comfort',
	infant: 'Kleinkind',
	info: 'Info',
}

const WAGON_KIND_TEXT: Record<Wagon['kind'], string> = {
	controlcar: 'Steuerwagen',
	dining: 'Bordrestaurant',
	locomotive: 'Lok',
	carriage: 'Wagen',
}

const naturalList = (values: string[]): string => {
	if (values.length < 2) return values[0] ?? ''
	return `${values.slice(0, -1).join(', ')} und ${values[values.length - 1]}`
}

/**
 * Where each carriage stops on the platform (F3): a card with the class
 * blocks drawn to scale along the platform and the sector letters under them,
 * so "stand at D" is one glance. Only facts the data has reach the caption.
 */
export const WagonCard = ({ sequence, line, firstClass }: {
	sequence: CoachSequence
	line: string
	firstClass: boolean
}) => {
	const total = sequence.wagons.reduce((sum, wagon) => sum + Math.max(1, wagon.end - wagon.start), 0)
	const sectors = [...new Set(sequence.wagons
		.filter(wagon => !wagon.closed && (firstClass ? wagon.firstClass : wagon.economyClass))
		.map(wagon => wagon.sector)
		.filter((sector): sector is string => sector !== null))]
	const bikeWagons = sequence.wagons
		.filter(wagon => !wagon.closed && wagon.amenities.includes('bike') && wagon.number !== null)
		.map(wagon => String(wagon.number))
	return (
		<section className="card jc-wagons" aria-label={`Wagenreihung ${line}`}>
			<div className="jc-wagons-head">
				<strong>Wagenreihung {line}</strong>
				{sequence.platform && (
					<span className="caption">
						Gleis {sequence.platform}
						{sequence.platformChanged && (
							<span className="jc-wagons-changed"> (statt {sequence.plannedPlatform})</span>
						)}
					</span>
				)}
			</div>
			<ol className="jc-wagon-row">
				{sequence.wagons.map((wagon, index) => {
					// `title` is a hover affordance, and this app ships on phones - so
					// the same sentence also goes in as text. Without it the amenity
					// marks DB returns (Rollstuhl, Fahrrad, Ruhe) are parsed and then
					// reachable by nobody on a touch screen or a screen reader.
					// A dining car or a locomotive carries NEITHER class, so a bare
					// `firstClass ? '1.' : '2.'` labelled it second class - a seat
					// that does not exist. Absent stays absent.
					const klass = wagon.firstClass && wagon.economyClass
						? '1./2.'
						: wagon.firstClass ? '1.' : wagon.economyClass ? '2.' : null
					const mine = !wagon.closed && (firstClass ? wagon.firstClass : wagon.economyClass)
					const described = [
						`Wagen ${wagon.number ?? 'ohne Nummer'}`,
						WAGON_KIND_TEXT[wagon.kind],
						...(klass ? [`${klass} Klasse`] : []),
						...(wagon.sector ? [`Abschnitt ${wagon.sector}`] : []),
						...(wagon.closed ? ['gesperrt'] : []),
						...wagon.amenities.map(one => AMENITY_TEXT[one]),
					].join(' \u00b7 ')
					return (
						<li
							key={`${wagon.number ?? 'x'}-${index}`}
							className={`jc-wagon${mine ? ' is-mine' : ''}${wagon.closed ? ' is-closed' : ''}`}
							style={{ flexGrow: (Math.max(1, wagon.end - wagon.start) / Math.max(1, total)) * 100 }}
							title={described}
						>
							<span className="sr-only">{described}</span>
							<span className="jc-wagon-class" aria-hidden="true">
								{wagon.kind === 'dining' ? 'Rest.' : klass ?? ''}
							</span>
						</li>
					)
				})}
			</ol>
			{/* Purely the visual alignment aid - each carriage already names its
			    own sector in the row above, so reading it out twice is noise. */}
			<ol className="jc-wagon-sectors" aria-hidden="true">
				{sequence.wagons.map((wagon, index) => (
					<li
						key={`s${index}`}
						style={{ flexGrow: (Math.max(1, wagon.end - wagon.start) / Math.max(1, total)) * 100 }}
					>
						{wagon.sector ?? ''}
					</li>
				))}
			</ol>
			{sectors.length > 0 && (
				<p className="caption jc-boarding-sector">
					<strong>{firstClass ? '1.' : '2.'} Klasse:</strong>{' '}
					{sectors.length === 1 ? 'Abschnitt' : 'Abschnitte'} {naturalList(sectors)}
					{bikeWagons.length > 0 && (
						<> {'\u00b7'} Fahrrad in {bikeWagons.length === 1 ? 'Wagen' : 'den Wagen'} {naturalList(bikeWagons)}</>
					)}
				</p>
			)}
		</section>
	)
}

export const DelayChip = ({ min }: { min: number }) => {
	if (min < 1) return null
	// Hours once the delay passes one (tester request, 2026-08-20).
	return <span className="jc-delay">+{delayLabel(min)}</span>
}

/**
 * One change as a card (F3/F4): the station, the window as a chip, the times
 * with platforms and the reading in one line, the measured evidence below.
 * The rescue search is the card's one action once the change is at risk.
 */
export const TransferCard = ({
	transfer, urgent = false, arrivalDelayMin, departureDelayMin, arrivalPlatform, departurePlatform,
	arrivingLeg, onwardLeg, state, onSearch, corridor = [],
}: {
	transfer: JourneyTransfer
	urgent?: boolean
	arrivalDelayMin: number
	departureDelayMin: number
	arrivalPlatform: string | null
	departurePlatform: string | null
	arrivingLeg: Leg
	onwardLeg: Leg
	state?: Async<RescueResult> | undefined
	onSearch: () => void
	/**
	 * The stops the onward train shares with the arriving one past this
	 * station (`sharedCorridorAhead`): a train on the same line behind a late
	 * one cannot overtake it and is often held - a hidden dependency DB's own
	 * app does not name (user report, 2026-09-08).
	 */
	corridor?: string[]
}) => {
	const missed = transfer.tier === 'missed'
	const missedGap = missed && transfer.realMinutes < 0 ? -transfer.realMinutes : null
	const text = TIER_TEXT[transfer.tier]
	const minutes = transfer.realMinutes < 0 ? 0 : transfer.realMinutes
	const chip = text.label === null
		? `${minutes} min`
		: missed ? text.label : `${text.label} \u00b7 ${minutes} min`
	const searching = state?.kind === 'loading'
	return (
		<section
			className={`card jc-transfer is-${transfer.tier}${urgent ? ' jc-urgent-transfer' : ''}`}
			{...(urgent ? { role: 'region', 'aria-label': `Aktueller Anschluss in ${transfer.station}` } : {})}
		>
			<div className="jc-transfer-head">
				<strong>Umstieg {transfer.station}</strong>
				<span className={`jc-transfer-chip${transferAtRisk(transfer.tier) ? ' is-risk' : ''}`}>{chip}</span>
			</div>
			<p className="caption jc-transfer-detail">
				an {clockWithDelay(arrivingLeg.arrival, arrivalDelayMin)}
				{arrivalPlatform && <> Gl. {arrivalPlatform}</>}
				{' \u00b7 '}ab {clockWithDelay(onwardLeg.departure, departureDelayMin)}
				{departurePlatform && <> Gl. {departurePlatform}</>}
				{transfer.samePlatform && <>, gleicher Bahnsteig</>}
				{/* The phrase is the verdict only where no measured share follows;
				    beside one it said the same thing a second time. */}
				{(missed || transfer.probability === null) && <>{' \u00b7 '}{text.phrase}</>}
			</p>
			{missedGap !== null
				? (
					<p className="caption jc-transfer-basis">
							{onwardLeg.line} f&auml;hrt {missedGap}&nbsp;min vor deiner Ankunft ab.
							{' '}Zugbindung ab +20&nbsp;min voraussichtlich aufgehoben.
					</p>
				)
				: transfer.probability !== null && (
					<p className="caption jc-transfer-basis">
						<MissedShare probability={transfer.probability} />
					</p>
				)}
			{transferAtRisk(transfer.tier) && arrivalDelayMin > 0 && corridor.length > 0 && (
				<p className="caption jc-transfer-corridor">
					{onwardLeg.line} f&auml;hrt hinter deinem Zug und kann nicht &uuml;berholen.
					{' '}Ob er wartet, entscheidet die DB.
				</p>
			)}
			{transferAtRisk(transfer.tier) && state?.kind !== 'done' && (
				<button
					type="button"
					className={missed ? 'book' : 'book is-quiet'}
					disabled={searching}
					onClick={onSearch}
				>
					{searching
						? 'Suche \u2026'
						: missed ? 'Erreichbare Weiterfahrt suchen' : 'Fr\u00fchere Alternative pr\u00fcfen'}
				</button>
			)}
		</section>
	)
}

/**
 * The alternatives after a rescue search (F5), in the same row the search
 * list uses so a train reads the same in both places. `reachable` after a
 * missed transfer or a cancellation: every option counts, its figure is the
 * delay against the BOOKED arrival. `earlier` while the plan still holds:
 * only options that beat riding on are worth the interruption.
 */
export const Alternatives = ({
	result, variant, station, bookedArrival, followed, delays, scoreOf, firstClass, onFollow, onRetry,
}: {
	result: RescueResult
	variant: 'earlier' | 'reachable'
	station: string
	/** The booked arrival, the baseline for the delay figure and for Fahrgastrechte. */
	bookedArrival: string
	/** The option the tile reads or the journey already follows. */
	followed: RescueOption | null
	delays: DelayTable | null
	scoreOf?: ((connection: Connection) => ConnectionScore | null) | undefined
	firstClass: boolean
	onFollow?: ((option: RescueOption) => void) | undefined
	onRetry: () => void
}) => {
	const [openIndex, setOpenIndex] = useState<number | null>(null)
	const shown = (variant === 'reachable'
		? result.options
		: result.options.filter(option => option.gainMinutes > 0)).slice(0, 3)
	const title = variant === 'reachable'
		? `Erreichbare Alternativen ab ${station}`
		: `Fr\u00fchere Verbindungen ab ${station}`
	return (
		<section className="jc-alternatives" aria-label={title}>
			<p className="caption is-strong">{title}</p>
			{!result.complete
				? (
					<>
						<p className="caption">Konnte gerade nicht gepr&uuml;ft werden.</p>
						<button type="button" className="book is-quiet" onClick={onRetry}>Erneut pr&uuml;fen</button>
					</>
				)
				: shown.length === 0
					? (
						<p className="caption">
							{variant === 'reachable'
								? 'Keine erreichbare Verbindung gefunden.'
								: 'Keine fr\u00fchere Verbindung gefunden.'}
						</p>
					)
					: (
						<>
							<ul className="connections">
								{shown.map((option, index) => {
									const score = scoreOf?.(option.connection) ?? null
									const reliability = score && score.reliability !== null && score.uncovered.length === 0
										? score.reliability
										: null
									const delta = Math.round((Date.parse(option.arrival) - Date.parse(bookedArrival)) / 60_000)
									const follows = followed !== null
										&& option.line === followed.line && option.departure === followed.departure
									return (
										<ConnectionRow
											key={`${option.line}-${option.departure}`}
											connection={option.connection}
											expanded={openIndex === index}
											onToggle={() => setOpenIndex(current => current === index ? null : index)}
											firstClass={firstClass}
											delays={delays}
											score={score}
											reliabilityPercent={reliability}
											hideUnknownLoad
											priceSlot={
												<span className="num">
													{variant === 'earlier'
														? `${option.gainMinutes} min fr\u00fcher`
														: delta > 0 ? `+${delta} min` : delta < 0 ? `${delta} min` : 'wie gebucht'}
												</span>
											}
											action={onFollow
												? (
													<button
														type="button"
														className="chip-button"
														aria-pressed={follows}
														onClick={() => onFollow(option)}
													>
														{follows ? 'Folgt dieser' : 'Dieser folgen'}
													</button>
												)
												: undefined}
										/>
									)
								})}
							</ul>
							<p className="caption">
									Ticketg&uuml;ltigkeit entscheidet DB; gebuchte Ankunft{' '}
									<span className="num">{formatClock(bookedArrival)}</span> bleibt Fahrgastrechte-Basis.
							</p>
						</>
					)}
		</section>
	)
}
