import type { Dispatch, MouseEvent, SetStateAction } from 'react'
import { alertPromise } from '../lib/watch-view.js'
import type { Watch, WatchConfig } from '../lib/types.js'
import type { OperatorProvider } from '../lib/operators.js'
import { PriceHistoryChart } from './PriceHistoryChart.js'
import { ExternalIcon, PlayIcon } from './Icons.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'
import { optionsLabel } from './WatchCardLabels.js'
import { WatchLines } from './WatchCardLines.js'
import { watchBookHref, type WatchCardModel, type WatchDayRow } from './WatchCardModel.js'
import type { LimitEditor, WatchCardPanels } from './WatchCardState.js'
import { LimitFact, PriceFact } from './WatchCardFacts.js'
import { WeekdayBlock } from './WatchCardRepeat.js'
import { HeadTools, RenameEditor, WatchFilterList, WatchFilterSheet } from './WatchCardTools.js'
import { WatchDays } from './WatchCardDays.js'
import { WatchOrigin } from './JourneyWatchOffer.js'

type Patch = (id: string, part: Partial<WatchConfig>) => void

/** The open card's head (P3): route, the fare question, the state. */
export const WatchCardHead = ({ watch, model }: { watch: Watch, model: WatchCardModel }) => (
	<span className="watch-row-line is-head">
		<span className="watch-row-copy">
			<strong>{model.title}</strong>
			<span className="caption">
				{watch.label && <>{model.route} {'\u00b7'} </>}
				{model.span} {'\u00b7'} {optionsLabel(watch)}
			</span>
		</span>
		<span className={`watch-state${model.off ? ' is-off' : ''}`}>{model.status}</span>
	</span>
)

/** One tap inside the summary must not also toggle the row. */
const oneAction = (event: MouseEvent<HTMLButtonElement>, act: () => void): void => {
	event.preventDefault()
	event.stopPropagation()
	act()
}

/** A paused or ended watch as one line with exactly one action (P7). */
export const WatchOneLiner = ({ watch, model, today, now, onPatch, onClone }: {
	watch: Watch
	model: WatchCardModel
	today: string
	now: number
	onPatch: Patch
	onClone: (id: string) => void
}) => (
	<span className="watch-row-line">
		<WatchLines watch={watch} today={today} now={now} compact />
		{model.expired
			? (
				<button type="button" className="chip-button" onClick={event => oneAction(event, () => onClone(watch.id))}>
					Duplizieren
				</button>
			)
			: (
				<button type="button" className="chip-button" onClick={event => oneAction(event, () => onPatch(watch.id, { paused: false }))}>
					<PlayIcon /> Weiter
				</button>
			)}
	</span>
)

export interface WatchCardBodyProps {
	watch: Watch
	model: WatchCardModel
	panels: WatchCardPanels
	limit: LimitEditor
	operators: OperatorProvider[]
	today: string
	now: number
	native: boolean
	markedDay: string | null | undefined
	renaming: boolean
	onRenaming: (renaming: boolean) => void
	repeatOpen: boolean
	onRepeatOpen: Dispatch<SetStateAction<boolean>>
	repeatId: string
	onRemove: (id: string) => void
	onPatch: Patch
	onClone: (id: string) => void
}

const WatchHistory = ({ watch, model, now }: { watch: Watch, model: WatchCardModel, now: number }) => (
	model.series.length > 0
		? (
			<div className="watch-history">
				<PriceHistoryChart series={model.series} threshold={watch.threshold} now={now} />
			</div>
		)
		: null
)

const QuietBooking = ({ href }: { href: string | null }) => (
	href
		? (
			<div className="watch-tools">
				<ExternalBookingAction className="book is-quiet watch-book" href={href}>
					<ExternalIcon /> Bei bahn.de &ouml;ffnen
				</ExternalBookingAction>
			</div>
		)
		: null
)

const WatchState = ({ watch, model, native }: { watch: Watch, model: WatchCardModel, native: boolean }) => (
	<>
		<p className="caption watch-promise">{alertPromise(watch, native)}</p>

		{model.expired && (
			// A dated watch outlives its own trip. Saying so beats a card that
			// silently stops updating and reads as a broken background check.
			<p className="caption">Wird nicht mehr gepr&uuml;ft.</p>
		)}
		{watch.paused && <p className="caption">Wird erst nach dem Fortsetzen wieder gepr&uuml;ft.</p>}
	</>
)

export const WatchCardBody = ({
	watch, model, panels, limit, operators, today, now, native, markedDay,
	renaming, onRenaming, repeatOpen, onRepeatOpen, repeatId, onRemove, onPatch, onClone,
}: WatchCardBodyProps) => {
	const bookHref = (row: WatchDayRow | null): string | null =>
		watchBookHref(watch, row, model.ownsDeutschlandTicket)
	const applyFilters = (): void => {
		onPatch(watch.id, { filters: panels.filterDraft })
		panels.setFilterSheet(null)
	}
	return (
		<>
			<HeadTools
				watch={watch}
				title={model.title}
				route={model.route}
				renaming={renaming}
				recurring={model.recurring}
				repeatOpen={repeatOpen}
				repeatId={repeatId}
				onPatch={onPatch}
				onClone={onClone}
				onRemove={onRemove}
				onRename={() => onRenaming(true)}
				onFilters={panels.openFilters}
				onToggleRepeat={() => onRepeatOpen(open => !open)}
			/>
			{renaming && <RenameEditor watch={watch} onPatch={onPatch} onDone={() => onRenaming(false)} />}

			<WatchOrigin watch={watch} />

			<WatchFilterList filters={watch.filters} operators={operators} />

			{/* A commuter's weekdays sit on the card itself (P5); every other
			    watch shows the rule once its head tool asked for it. */}
			{(model.recurring || repeatOpen) && (
				<WeekdayBlock
					watch={watch}
					id={repeatId}
					weeks={model.weeks}
					total={model.total}
					title={model.title}
					onPatch={onPatch}
					onEmptied={() => onRepeatOpen(true)}
				/>
			)}

			<div className="watch-facts">
				<PriceFact watch={watch} model={model} bookHref={bookHref} now={now} today={today} />
				<LimitFact editor={limit} title={model.title} threshold={watch.threshold} />
			</div>

			<WatchHistory watch={watch} model={model} now={now} />

			<WatchDays
				watch={watch}
				model={model}
				today={today}
				markedDay={markedDay}
				pickedDay={panels.pickedDay}
				resultsOpen={panels.resultsOpen}
				panel={panels.panel}
				onResultsOpen={panels.setResultsOpen}
				onPickDay={panels.pickDay}
			/>

			{!model.found && <QuietBooking href={bookHref(model.cheapest)} />}

			<WatchState watch={watch} model={model} native={native} />

			<WatchFilterSheet
				mode={panels.filterSheet}
				draft={panels.filterDraft}
				operators={operators}
				onDraft={panels.setFilterDraft}
				onApply={applyFilters}
				onClose={() => panels.setFilterSheet(null)}
			/>
		</>
	)
}
