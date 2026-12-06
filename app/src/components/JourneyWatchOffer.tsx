import { createContext, useContext, useState } from 'react'
import { formatTimeOfDay } from '../lib/filters.js'
import { useAppLocale, type AppLocale } from '../lib/i18n.js'
import { journeyWatch, journeyWatchOrigin, journeyWatchPlan, type JourneyWatchPlan, type JourneyWatchProfile } from '../lib/journey-watch.js'
import type { TrackedJourney } from '../lib/journeys.js'
import { shortDate, WEEKDAYS_SHORT } from '../lib/labels.js'
import type { Watch } from '../lib/types.js'
import { scheduleSentence } from '../lib/watch-view-labels.js'
import { watchedDays } from '../lib/watch-check.js'
import { BellIcon } from './Icons.js'
import { departureDay } from './JourneyListFormat.js'
import { Sheet } from './Sheet.js'
import { filterChips, optionsLabel } from './WatchCardLabels.js'
import { LimitFact } from './WatchCardFacts.js'
import { useLimitEditor } from './WatchCardState.js'
import './JourneyWatchOffer.css'

/**
 * "Preisalarm aus der gefahrenen Fahrt" (design approved 2026-12-06): what the
 * Fahrten cards need to offer a weekly alert from the node. Absent - in tests,
 * or anywhere the list is rendered without the Preise area - the offer is not
 * shown at all.
 */
export interface JourneyWatchContextValue {
	profile: JourneyWatchProfile
	native: boolean
	today: string
	onCreate: (watch: Watch) => Promise<void>
}

export const JourneyWatchContext = createContext<JourneyWatchContextValue | null>(null)

// Sentences with stations and lines in them are composed per language: the
// fragment translation cannot reorder "Preis ab X beobachten".
const WEEKDAY_ADVERBS = {
	de: ['montags', 'dienstags', 'mittwochs', 'donnerstags', 'freitags', 'samstags', 'sonntags'],
	en: ['on Mondays', 'on Tuesdays', 'on Wednesdays', 'on Thursdays', 'on Fridays', 'on Saturdays', 'on Sundays'],
} satisfies Record<AppLocale, string[]>

/** S-Bahn, U-Bahn and tram are feminine in German; every other line takes "den". */
const FEMININE_LINE = /^(?:S|U|STR|Tram)\b/i

/** "den RE 1", "die S 3", or "S 3 und RE 1" without an article for several. */
const feederPhrase = (locale: AppLocale, lines: string[]): string => {
	const [first] = lines
	if (lines.length === 1 && first !== undefined) {
		if (locale === 'en') {
			return `the ${first}`
		}
		return `${FEMININE_LINE.test(first) ? 'die' : 'den'} ${first}`
	}
	const head = lines.slice(0, -1).join(', ')
	return `${head} ${locale === 'en' ? 'and' : 'und'} ${lines.at(-1) ?? ''}`
}

const phrases = (locale: AppLocale) => locale === 'en'
	? {
		offer: (node: string) => `Watch the fare from ${node}`,
		scope: (line: string, destination: string, days: string) => `Paid part only: ${line} to ${destination}, ${days}.`,
		heading: (node: string) => `Price alert from ${node}`,
		trip: (day: string, line: string) => `From your journey on ${day} \u00b7 ${line}`,
		covered: (feeder: string, start: string, node: string) =>
			`Your Deutschlandticket covers ${feeder} from ${start} to ${node}. Only the fare from ${node} is watched.`,
		departureAt: (node: string) => `Departure from ${node}`,
		booked: (line: string, time: string, upcoming: boolean) =>
			`Your ${line} ${upcoming ? 'departs' : 'departed'} at ${time}.`,
		origin: (start: string, destination: string, feeder: string, node: string) =>
			`From your journey ${start} \u2192 ${destination}. Your Deutschlandticket covers ${feeder} to ${node}.`,
	}
	: {
		offer: (node: string) => `Preis ab ${node} beobachten`,
		scope: (line: string, destination: string, days: string) => `Nur der bezahlte Teil: ${line} bis ${destination}, ${days}.`,
		heading: (node: string) => `Preisalarm ab ${node}`,
		trip: (day: string, line: string) => `Aus deiner Fahrt am ${day} \u00b7 ${line}`,
		covered: (feeder: string, start: string, node: string) =>
			`Dein Deutschlandticket deckt ${feeder} von ${start} bis ${node}. Beobachtet wird nur der Preis ab ${node}.`,
		departureAt: (node: string) => `Abfahrt in ${node}`,
		booked: (line: string, time: string, upcoming: boolean) =>
			`Dein ${line} ${upcoming ? 'f\u00e4hrt' : 'fuhr'} um ${time} Uhr.`,
		origin: (start: string, destination: string, feeder: string, node: string) =>
			`Aus deiner Fahrt ${start} \u2192 ${destination}. Dein Deutschlandticket deckt ${feeder} bis ${node}.`,
	}

const WeekdayChips = ({ weekdays, onToggle }: { weekdays: number[], onToggle: (day: number) => void }) => (
	<fieldset className="watch-weekdays" aria-label="Wochentage">
		{WEEKDAYS_SHORT.map((name, day) => (
			<button
				key={name}
				type="button"
				className="chip-button"
				aria-pressed={weekdays.includes(day)}
				onClick={() => onToggle(day)}
			>
				{name}
			</button>
		))}
	</fieldset>
)

const RepeatCaption = ({ weeks, total }: { weeks: number, total: number }) => (
	<span className="caption">
		{total > 0
			? <>{weeks} Wochen im Voraus {'\u00b7'} {total} {total === 1 ? 'Termin' : 'Termine'} {'\u00b7'} verl&auml;ngert sich automatisch</>
			: 'Mindestens einen Wochentag w\u00e4hlen.'}
	</span>
)

/** The confirmation sheet (variant A): everything taken from the journey, before the first check. */
const JourneyWatchSheet = ({ open, plan, journey, upcoming, context, onClose }: {
	open: boolean
	plan: JourneyWatchPlan
	journey: TrackedJourney
	upcoming: boolean
	context: JourneyWatchContextValue
	onClose: () => void
}) => {
	const locale = useAppLocale()
	const say = phrases(locale)
	const [weekdays, setWeekdays] = useState<number[]>([plan.weekday])
	const [threshold, setThreshold] = useState<number | null>(null)
	const draft = journeyWatch(plan, { id: 'draft', createdAt: 0, today: context.today, weekdays, threshold })
	const limit = useLimitEditor(draft, (_id, part) => setThreshold(part.threshold ?? null))
	const total = weekdays.length > 0 ? watchedDays(draft, context.today).length : 0
	const route = `${plan.node.name} \u2192 ${plan.destination.name}`
	const toggle = (day: number): void => setWeekdays(current => (current.includes(day)
		? current.filter(item => item !== day)
		: [...current, day].sort((a, b) => a - b)))
	// The sheet closes before Preise opens, so focus and the inert page are
	// handed back by the dialog itself rather than by an unmount.
	const create = (): void => {
		if (weekdays.length === 0) {
			return
		}
		const watch = journeyWatch(plan, {
			id: globalThis.crypto?.randomUUID?.() ?? `w${Date.now()}`,
			createdAt: Date.now(),
			today: context.today,
			weekdays,
			threshold,
		})
		onClose()
		void context.onCreate(watch)
	}
	return (
		<Sheet
			open={open}
			title={say.heading(plan.node.name)}
			className="journey-watch-sheet"
			onClose={onClose}
			footer={(
				<>
					<button type="button" className="is-primary" disabled={weekdays.length === 0} onClick={create}>
						Preisalarm anlegen
					</button>
					<p className="caption">{scheduleSentence(context.native)}</p>
				</>
			)}
		>
			<div className="watch-derive-route">
				<strong>{route}</strong>
				<span className="caption">{say.trip(shortDate(departureDay(journey)), plan.paidLeg.line)}</span>
			</div>
			<p className="notice">
				{say.covered(feederPhrase(locale, plan.origin.feeder), plan.origin.origin, plan.node.name)}
			</p>
			<div className="watch-derive-group">
				<div className="watch-repeat">
					<span className="caption is-strong">Wochentage</span>
					<WeekdayChips weekdays={weekdays} onToggle={toggle} />
					<RepeatCaption weeks={draft.repeat?.weeks ?? 0} total={total} />
				</div>
			</div>
			<div className="watch-derive-group">
				<span className="caption is-strong">{say.departureAt(plan.node.name)}</span>
				<ul className="watch-filters" aria-label="Zeitfenster dieses Preisalarms">
					{filterChips(plan.filters).map(chip => <li key={chip}>{chip}</li>)}
				</ul>
				<p className="caption">{say.booked(plan.paidLeg.line, formatTimeOfDay(plan.departureMinutes), upcoming)}</p>
			</div>
			<div className="watch-derive-group">
				<span className="caption is-strong">Reisende</span>
				<p className="caption">{optionsLabel(draft)}</p>
			</div>
			<div className="watch-derive-group">
				<LimitFact editor={limit} title={route} threshold={threshold} />
			</div>
			<p className="caption">Getrennte Tickets: Fahrgastrechte je Ticket.</p>
		</Sheet>
	)
}

/**
 * The action inside an opened journey: under "Verbindung und Gleise", above
 * "Fahrt loeschen" - never on the card surface. Shown only when the journey
 * has a node (see `journeyWatchPlan`); creating it spends no request.
 */
export const JourneyWatchOffer = ({ journey, upcoming = false }: { journey: TrackedJourney, upcoming?: boolean }) => {
	const context = useContext(JourneyWatchContext)
	const locale = useAppLocale()
	const [open, setOpen] = useState(false)
	// Every opening starts from the journey again, not from a closed draft.
	const [opening, setOpening] = useState(0)
	if (!context) {
		return null
	}
	const plan = journeyWatchPlan(journey, context.profile)
	if (!plan) {
		return null
	}
	const say = phrases(locale)
	const show = (): void => {
		setOpening(count => count + 1)
		setOpen(true)
	}
	return (
		<div className="journey-watch-offer">
			<button type="button" className="book is-quiet" aria-haspopup="dialog" onClick={show}>
				<BellIcon />
				{say.offer(plan.node.name)}
			</button>
			<p className="caption">
				{say.scope(plan.paidLeg.line, plan.destination.name, WEEKDAY_ADVERBS[locale][plan.weekday])}
			</p>
			<JourneyWatchSheet
				key={opening}
				open={open}
				plan={plan}
				journey={journey}
				upcoming={upcoming}
				context={context}
				onClose={() => setOpen(false)}
			/>
		</div>
	)
}

/** The price-alert card's one new line: which journey it came from and why it starts at the node. */
export const WatchOrigin = ({ watch }: { watch: Watch }) => {
	const locale = useAppLocale()
	const origin = journeyWatchOrigin(watch.fromJourney)
	if (!origin) {
		return null
	}
	return (
		<p className="caption watch-origin">
			{phrases(locale).origin(origin.origin, origin.destination, feederPhrase(locale, origin.feeder), origin.node)}
		</p>
	)
}
