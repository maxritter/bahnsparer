import { useState, type Dispatch, type SetStateAction } from 'react'
import { formatClock } from '../lib/filters.js'
import type { ConnectionScore } from '../lib/score.js'
import type { DelayTable } from '../lib/delay-table.js'
import type { RescueOption, RescueResult } from '../lib/rescue.js'
import type { Connection } from '../lib/types.js'
import { ConnectionRow } from './ConnectionRow.js'

type Variant = 'earlier' | 'reachable'

const shownOptions = (result: RescueResult, variant: Variant): RescueOption[] => (variant === 'reachable'
	? result.options
	: result.options.filter(option => option.gainMinutes > 0)).slice(0, 3)

/** A reliability figure only where the score covers every train of the option. */
const fullyCoveredReliability = (score: ConnectionScore | null): number | null => {
	if (score === null || score.uncovered.length > 0) {
		return null
	}
	return score.reliability
}

const signedDelay = (delta: number): string => {
	if (delta > 0) {
		return `+${delta} min`
	}
	return delta < 0 ? `${delta} min` : 'wie gebucht'
}

/** The figure in the price slot: time gained, or the delay against the booked arrival. */
const optionFigure = (option: RescueOption, variant: Variant, bookedArrival: string): string => {
	if (variant === 'earlier') {
		return `${option.gainMinutes} min fr\u00fcher`
	}
	return signedDelay(Math.round((Date.parse(option.arrival) - Date.parse(bookedArrival)) / 60_000))
}

const isFollowed = (option: RescueOption, followed: RescueOption | null): boolean =>
	followed !== null && option.line === followed.line && option.departure === followed.departure

const AlternativeList = ({
	shown, variant, bookedArrival, followed, delays, scoreOf, firstClass, onFollow, openIndex, setOpenIndex,
}: {
	shown: RescueOption[]
	variant: Variant
	bookedArrival: string
	followed: RescueOption | null
	delays: DelayTable | null
	scoreOf?: (connection: Connection) => ConnectionScore | null
	firstClass: boolean
	onFollow?: (option: RescueOption) => void
	openIndex: number | null
	setOpenIndex: Dispatch<SetStateAction<number | null>>
}) => {
	return (
		<>
			<ul className="connections">
				{shown.map((option, index) => {
					const score = scoreOf?.(option.connection) ?? null
					const follows = isFollowed(option, followed)
					return (
						<ConnectionRow
							key={`${option.line}-${option.departure}`}
							connection={option.connection}
							expanded={openIndex === index}
							onToggle={() => setOpenIndex(current => current === index ? null : index)}
							firstClass={firstClass}
							delays={delays}
							score={score}
							reliabilityPercent={fullyCoveredReliability(score)}
							hideUnknownLoad
							priceSlot={<span className="num">{optionFigure(option, variant, bookedArrival)}</span>}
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
	separateTickets = false,
}: {
	result: RescueResult
	variant: Variant
	station: string
	/** The booked arrival, the baseline for the delay figure and for Fahrgastrechte. */
	bookedArrival: string
	/** The option the tile reads or the journey already follows. */
	followed: RescueOption | null
	delays: DelayTable | null
	scoreOf?: (connection: Connection) => ConnectionScore | null
	firstClass: boolean
	onFollow?: (option: RescueOption) => void
	onRetry: () => void
	/** The missed train's Sparpreis stays bound: later long-distance trains need a new ticket. */
	separateTickets?: boolean
}) => {
	const [openIndex, setOpenIndex] = useState<number | null>(null)
	const shown = shownOptions(result, variant)
	const reachable = variant === 'reachable'
	const title = reachable
		? `Erreichbare Alternativen ab ${station}`
		: `Fr\u00fchere Verbindungen ab ${station}`
	if (!result.complete) {
		return (
			<section className="jc-alternatives" aria-label={title}>
				<p className="caption is-strong">{title}</p>
				<p className="caption">Konnte gerade nicht gepr&uuml;ft werden.</p>
				<button type="button" className="book is-quiet" onClick={onRetry}>Erneut pr&uuml;fen</button>
			</section>
		)
	}
	return (
		<section className="jc-alternatives" aria-label={title}>
			<p className="caption is-strong">{title}</p>
			{reachable && separateTickets && (
				<p className="caption">Fernz&uuml;ge mit Sparpreis nur mit neuem Ticket{' \u00b7 '}Nahverkehr mit Deutschlandticket</p>
			)}
			{shown.length === 0
				? (
					<p className="caption">
						{reachable
							? 'Keine erreichbare Verbindung gefunden.'
							: 'Keine fr\u00fchere Verbindung gefunden.'}
					</p>
				)
				: (
					<AlternativeList
						shown={shown}
						variant={variant}
						bookedArrival={bookedArrival}
						followed={followed}
						delays={delays}
						scoreOf={scoreOf}
						firstClass={firstClass}
						onFollow={onFollow}
						openIndex={openIndex}
						setOpenIndex={setOpenIndex}
					/>
				)}
		</section>
	)
}
