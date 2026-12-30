import { euroCents, formatEuro } from '../lib/filters.js'
import { shortDate } from '../lib/labels.js'
import { heldLabel, rateLabel, sinceLabel } from '../lib/watch-view.js'
import type { Watch } from '../lib/types.js'
import { CheckIcon, ExternalIcon } from './Icons.js'
import { ExternalBookingAction } from './ExternalBookingAction.js'
import { nativeMoney } from './WatchCardLabels.js'
import type { WatchCardModel, WatchDayRow, WatchFound } from './WatchCardModel.js'
import type { LimitEditor } from './WatchCardState.js'

type Observation = NonNullable<WatchDayRow['observation']>

/**
 * The line a tapped alert lands on (P4): what the price did, the day and the
 * price it replaced, one hand-off. The rest of the card stays below it, so
 * nothing is lost by arriving here.
 */
const FoundFact = ({ found, row, bookHref }: {
	found: WatchFound
	row: WatchDayRow
	bookHref: string | null
}) => (
	<>
		<p className="hint watch-found">
			<CheckIcon /> {found.lead}: <strong className="num">{formatEuro(found.price)}&nbsp;&euro;</strong>
			{found.limitNote && <> {'\u00b7'} {found.limitNote}</>}
		</p>
		<div className="watch-fact is-price">
			<span className="watch-fact-copy">
				<span className="caption">{shortDate(row.isoDay)} {'\u00b7'} g&uuml;nstigste Fahrt</span>
				{found.previousPrice !== null && (
					<span className="caption">vorher {formatEuro(found.previousPrice)}&nbsp;&euro;</span>
				)}
			</span>
			<strong className="num watch-fare">{formatEuro(found.price)}&nbsp;&euro;</strong>
		</div>
		{bookHref && (
			<ExternalBookingAction className="book is-block watch-found-book" href={bookHref}>
				Bei bahn.de &ouml;ffnen <ExternalIcon />
			</ExternalBookingAction>
		)}
		<span className="caption">
			Der Preis ist unverbindlich {'\u2013'} die DB best&auml;tigt ihn im Checkout.
		</span>
	</>
)

const cheapestCaption = (model: WatchCardModel, isoDay: string) => {
	if (model.single) {
		return <>Aktuell g&uuml;nstigste Fahrt</>
	}
	return <>{model.repeat ? 'G\u00fcnstigster Termin' : 'G\u00fcnstigster Tag'} {'\u00b7'} {shortDate(isoDay)}</>
}

/*
 * What the price DID, which is the line idealo's Merkzettel
 * leads with. "unveraendert seit" in words, never a delta of
 * 0,00 - nothing has been measured twice yet, and a zero would
 * claim it had.
 */
const PriceMove = ({ model, now }: { model: WatchCardModel, now: number }) => {
	const { move } = model
	if (move) {
		return (
			<span className={`caption watch-delta${move.delta < 0 ? ' is-down' : ''}`}>
				{move.delta < 0 ? '\u25bc' : '\u25b2'} {formatEuro(Math.abs(move.delta))}&nbsp;&euro; {sinceLabel(move.at, now)}
			</span>
		)
	}
	const latest = model.series.at(-1)
	return latest ? <span className="caption">unver&auml;ndert {heldLabel(latest.at, now)}</span> : null
}

/*
 * The outcome the traveller otherwise subtracts by hand: how far
 * the cheapest fare is from the limit (2026-08-30 critique).
 */
const LimitGap = ({ price, threshold }: { price: number, threshold: number | null }) => {
	if (threshold === null) {
		return null
	}
	const diffCents = euroCents(price) - euroCents(threshold)
	if (diffCents === 0) {
		return <span className="caption watch-gap">Genau dein Limit</span>
	}
	return (
		<span className="caption watch-gap">
			{diffCents > 0
				? <>Noch {formatEuro(diffCents / 100)}&nbsp;&euro; &uuml;ber deinem Limit</>
				: <>{formatEuro(-diffCents / 100)}&nbsp;&euro; unter deinem Limit</>}
		</span>
	)
}

const Provenance = ({ provider, today }: { provider: Observation['provider'], today: string }) => {
	if (!provider) {
		return null
	}
	return (
		<span className="caption watch-provenance">
			{provider.name}
			{provider.originalPrice && <> {'\u00b7'} {nativeMoney(provider.originalPrice)}</>}
			{provider.approximation && <> {'\u00b7'} {rateLabel(provider.approximation.observedOn, today)}</>}
		</span>
	)
}

const CheapestFact = ({ model, isoDay, observation, threshold, now, today }: {
	model: WatchCardModel
	isoDay: string
	observation: Observation
	threshold: number | null
	now: number
	today: string
}) => (
	<div className="watch-fact is-price">
		<span className="watch-fact-copy">
			<span className="caption">
				{cheapestCaption(model, isoDay)}
			</span>
			<PriceMove model={model} now={now} />
			<LimitGap price={observation.price} threshold={threshold} />
		</span>
		<strong className="num watch-fare">
			{observation.provider?.approximation && '\u2248 '}{formatEuro(observation.price)}&nbsp;&euro;
		</strong>
		<Provenance provider={observation.provider} today={today} />
	</div>
)

export const PriceFact = ({ watch, model, bookHref, now, today }: {
	watch: Watch
	model: WatchCardModel
	bookHref: (row: WatchDayRow | null) => string | null
	now: number
	today: string
}) => {
	const { found, markedRow, cheapest } = model
	if (found && markedRow) {
		return <FoundFact found={found} row={markedRow} bookHref={bookHref(markedRow)} />
	}
	if (cheapest?.observation) {
		return (
			<CheapestFact
				model={model}
				isoDay={cheapest.isoDay}
				observation={cheapest.observation}
				threshold={watch.threshold}
				now={now}
				today={today}
			/>
		)
	}
	return (
		<div className="watch-fact is-price">
			<span className="caption">Noch kein Preis erfasst</span>
		</div>
	)
}

const LimitForm = ({ editor, title }: { editor: LimitEditor, title: string }) => (
	<form className="watch-limit-editor" onSubmit={editor.save}>
		<label>
			Preislimit<span className="watch-limit-input">
				<input
					type="text"
					inputMode="decimal"
					value={editor.draft}
					placeholder="ohne Limit"
					aria-label={`Preislimit f\u00fcr ${title}`}
					aria-invalid={editor.error !== null}
					autoFocus
					onChange={event => editor.change(event.target.value)}
				/>
				<span>&euro;</span>
			</span>
		</label>
		{editor.error && <p className="error" role="alert">{editor.error}</p>}
		<div className="watch-limit-actions">
			<button type="submit" className="is-primary">Speichern</button>
			<button type="button" onClick={editor.cancel}>
				Abbrechen
			</button>
		</div>
	</form>
)

const LimitLine = ({ threshold, onEdit }: { threshold: number | null, onEdit: () => void }) => (
	<>
		<span className="caption watch-limit-line">
			{threshold === null
				? 'Jeder neue Tiefstpreis'
				: <>Dein Limit <strong className="num">{formatEuro(threshold)}&nbsp;&euro;</strong></>}
		</span>
		<button
			type="button"
			className="link-button caption"
			aria-label={threshold === null ? 'Limit setzen' : 'Limit \u00e4ndern'}
			onClick={onEdit}
		>
			{threshold === null ? 'Limit setzen' : '\u00c4ndern'}
		</button>
	</>
)

export const LimitFact = ({ editor, title, threshold }: {
	editor: LimitEditor
	title: string
	threshold: number | null
}) => (
	<div className="watch-fact is-limit">
		{editor.editing
			? <LimitForm editor={editor} title={title} />
			: <LimitLine threshold={threshold} onEdit={editor.start} />}
	</div>
)
