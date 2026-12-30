import type { OperatorTrip } from './operators.js'

/** A resolved station. `id` is the location identifier the API expects. */
export interface Station {
	id: string
	extId: string
	name: string
	lat?: number
	lon?: number
	products?: string[]
	/** DB's international code for this station, when its handle carried one. */
	uic?: string
}

/**
 * UI categories based on DB's traveller types. Both DB adapters encode KIND
 * as FAMILIENKIND so an accompanied child is not charged a separate fare.
 *
 * KLEINKIND (0-5) is priced at nothing - a lone Kleinkind returns no offer at
 * all - so a search always needs at least one paying traveller.
 *
 * HUND is a traveller to DB, priced at half the adult fare and additive
 * (measured 38.49 + 76.99 = 115.48). A watch that quotes the adult fare to
 * someone travelling with a dog is wrong by half the ticket.
 *
 * No `alter` is sent with any of these: each type already carries its age band
 * (DB marks them `altersabhaengig`), and measured prices are identical with and
 * without an explicit age.
 */
export type TravellerType = 'ERWACHSENER' | 'SENIOR' | 'JUGENDLICHER' | 'KIND' | 'KLEINKIND' | 'HUND'

/**
 * A BahnCard, including the class it was bought for.
 *
 * The card's class is NOT the journey's class, and conflating them costs real
 * money: measured Berlin->Muenchen in 1st class, a BahnCard 50 bought for 1st
 * class prices at 74.99 EUR while the same card bought for 2nd class prices at
 * 99.99 EUR. On a 2nd-class journey the card class makes no difference.
 *
 * BahnCard 100 is deliberately absent. It is a flat-rate travel pass, so DB
 * returns no offer at all for its holders - a fare calendar would render
 * completely empty, which is a bug rather than a feature.
 *
 * The codes behind these come from DB's own reference data
 * (GET angebote/stammdaten), not from guesswork.
 */
export type BahnCard =
	| 'BC25_2' | 'BC25_1' | 'BC50_2' | 'BC50_1'
	| 'BCB25_2' | 'BCB25_1' | 'BCB50_2' | 'BCB50_1'
	| 'VC_AT' | 'KTO_AT'
	| 'HT_CH' | 'GA_CH_2' | 'GA_CH_1'
	| 'NS40_NL' | 'NS100_NL'

export interface Traveller {
	type: TravellerType
	/** Exact age when an operator splits DB's broad 15-26 category differently. */
	age?: number
	/** null means no discount. */
	bahncard: BahnCard | null
	/** This person already holds a Deutschlandticket. */
	deutschlandTicket?: boolean
}

/** Dogs and under-sixes travel free, so DB has no ticket to deduct for them. */
export const canHoldDeutschlandTicket = (traveller: Traveller): boolean =>
	traveller.type !== 'HUND' && traveller.type !== 'KLEINKIND'

export const hasDeutschlandTicket = (travellers: Traveller[]): boolean =>
	travellers.some(traveller => traveller.deutschlandTicket === true)

export const allTravellersHaveDeutschlandTicket = (travellers: Traveller[]): boolean =>
	travellers.length > 0 && travellers.every(traveller => traveller.deutschlandTicket === true)

/** The ten transport categories bahn.de itself toggles, in its own order. */
export type ProductKey =
	| 'ICE' | 'EC_IC' | 'IR' | 'REGIONAL' | 'SBAHN'
	| 'BUS' | 'SCHIFF' | 'UBAHN' | 'TRAM' | 'ANRUFPFLICHTIG'

export const ALL_PRODUCTS: ProductKey[] =
	['ICE', 'EC_IC', 'IR', 'REGIONAL', 'SBAHN', 'BUS', 'SCHIFF', 'UBAHN', 'TRAM', 'ANRUFPFLICHTIG']

/** Long-distance only, the way bahn.de's "Nur Fernverkehr" preset selects. */
export const LONG_DISTANCE_PRODUCTS: ProductKey[] = ['ICE', 'EC_IC', 'IR']

/** Everything a Deutschlandticket can cover. */
export const REGIONAL_PRODUCTS: ProductKey[] =
	['REGIONAL', 'SBAHN', 'BUS', 'SCHIFF', 'UBAHN', 'TRAM', 'ANRUFPFLICHTIG']

/**
 * A forced intermediate stop. Not merely a routing preference: measured
 * Berlin->Muenchen on 2026-08-20, routing via Leipzig moved the 16:00 interval
 * from 63.99 EUR to 39.99 EUR, because DB prices the two relations separately.
 * So this is a fare-finding lever.
 */
export interface ViaStop {
	id: string
	name: string
	/** Minimum minutes to spend there, or null to just pass through. */
	dwellMinutes: number | null
}

/**
 * Everything that changes what DB returns, and therefore costs a new scan.
 *
 * The split from `FareFilters` is the request budget: anything decidable from
 * data already in hand belongs there, not here. Each field below was verified
 * to change the response - `maxTransfers` in particular surfaces cheaper direct
 * fares the unconstrained response omits entirely, which no local filter could
 * ever find.
 */
export interface FareOptions {
	firstClass: boolean
	travellers: Traveller[]
	products: ProductKey[]
	/** Only connections with bicycle capacity. */
	bikeCarriage: boolean
	/** Only connections a Deutschlandticket covers end to end. */
	deutschlandTicketOnly: boolean
	/** Server-side cap on changes. null = no limit, 0 = direct only. */
	maxTransfers: number | null
	/** Minimum minutes to change trains, or null for DB's default. */
	minTransferMinutes: number | null
	/** Up to two forced intermediate stops; the live DB API rejects three with HTTP 422. */
	via: ViaStop[]
	/**
	 * Anchor the search on arrival rather than departure. "I have to be there by
	 * 14:00" is a different question from "I leave after 08:00", and only DB can
	 * answer it - measured to change both the result set and the price.
	 */
	arriveBy: boolean
}

export const MAX_VIA_STOPS = 2

export const defaultFareOptions = (): FareOptions => ({
	firstClass: false,
	travellers: [{ type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false }],
	products: [...ALL_PRODUCTS],
	bikeCarriage: false,
	deutschlandTicketOnly: false,
	maxTransfers: null,
	minTransferMinutes: null,
	via: [],
	arriveBy: false,
})

/**
 * A purchasable offer for one exact connection, from `angebote/recon`.
 *
 * The fare NAME is the decision the traveller is actually making: 76.99 EUR
 * Super Sparpreis (train-bound, non-refundable, no City-Ticket) and 85.99 EUR
 * Sparpreis (refundable for a fee) are not the same product, and a bare number
 * hides that entirely.
 */
export interface FareOffer {
	name: string
	firstClass: boolean
	price: number
	/** DB's own condition lines, e.g. "Zugbindung", "City-Ticket in Berlin ...". */
	conditions: string[]
	/** Provider response evidence; a query token alone does not prove coverage. */
	regionalEvidence?: {
		itinerary: FareQuoteItinerary | null
		conditions: Array<{ shortText: string, longText: string, type: string }>
		currency: string | null
		partyKey: string
		coverageKnown: boolean
		classKnown: boolean
		explicitlyUnavailable: boolean
	}
	/** True when this fare covers only part of the journey. */
	partial: boolean
	/**
	 * This is a class UPGRADE, not a ticket: it is only valid alongside a
	 * separately bought second-class fare.
	 *
	 * Regional tariffs sell first class as a supplement, and DB returns it from
	 * the ordinary first-class query with no structural marker - measured
	 * 2026-08-18, Bochum Hbf -> Muenster(Westf)Hbf came back at 12.90 EUR in
	 * first class against 17.99 EUR in second, `teilpreis: false`, and the fare
	 * turned out to be `NRWupgrade1.KlasseFahrt`. Presenting that as "first class
	 * is five euros cheaper" is the same class of lie as a `teilpreis`, so it is
	 * carried explicitly for the same reason.
	 */
	requiresSecondClassTicket: boolean
	/** The upgrade accepts an existing Deutschlandticket instead of a second-class fare. */
	acceptsDeutschlandTicketAsBase?: boolean
	/** Euro saving DB attributes to a BahnCard, when it names one. */
	bahncardSaving: number | null
	/** Card named by the offer or its confirmed discount and requested party. */
	bahncardRequirement?: string
	/** True for the BahnCard products DB advertises alongside the fares. */
	isBahnCardOffer: boolean
	/** DB flags seat reservation as mandatory on this offer. */
	reservationRequired?: boolean
	/** DB flags seat reservation as included in this offer (e.g. 1st-class Flexpreis). */
	reservationIncluded?: boolean
	/** DB flags all seat reservation contingencies for this offer as sold out. */
	reservationSoldOut?: boolean
}

export interface FareQuoteItinerary {
	departure: string
	arrival: string
	legs: Array<Pick<Leg,
		'product' | 'line' | 'category' | 'number' | 'fromExtId' | 'toExtId' | 'departure' | 'arrival'>>
}

/** Both DB clients preserve the same scheduled movement, without realtime data. */
export const fareQuoteItinerary = (connection: Connection | null): FareQuoteItinerary | null =>
	connection === null ? null : {
		departure: connection.departure,
		arrival: connection.arrival,
		legs: connection.legs.filter(leg => leg.product !== 'WALK').map(leg => ({
			product: leg.product, line: leg.line, category: leg.category, number: leg.number,
			fromExtId: leg.fromExtId, toExtId: leg.toExtId,
			departure: leg.departure, arrival: leg.arrival,
		})),
	}

/**
 * Client-side filters. These cost no extra requests: the bestprice response
 * already carries every connection's duration, change count, times and
 * occupancy, so filtering happens on data we have rather than by asking DB
 * again.
 */
export interface FareFilters {
	/** Maximum travel time in hours, or null for no limit. */
	maxDurationHours: number | null
	/** Maximum minutes above the fastest otherwise matching connection of the day. */
	maxExtraDurationMinutes: number | null
	/** Earliest departure as minutes after midnight, or null. */
	departureAfterMinutes: number | null
	/** Latest departure as minutes after midnight, or null. */
	departureBeforeMinutes: number | null
	/** Earliest arrival as minutes after midnight, or null. */
	arrivalAfterMinutes: number | null
	/** Latest arrival as minutes after midnight, or null. */
	arrivalBeforeMinutes: number | null
	/** Exclude connections using a bus or a rail-replacement service. */
	excludeBus: boolean
	/**
	 * Provider ids whose departures the traveller does not want to see.
	 *
	 * A LIST of what is hidden rather than a map of what is shown, so a provider
	 * added later is visible by default and no stored filter has to be migrated
	 * to know about it. Costs no request either way - hiding is done on data
	 * already fetched, which is why this belongs in `FareFilters` and not in
	 * `FareOptions`.
	 */
	hiddenOperators: string[]
	/** Highest acceptable expected occupancy, 1 (low) to 4 (very high). */
	maxOccupancy: number | null
	/**
	 * Lowest acceptable share of on-time arrivals, in percent, or null.
	 *
	 * SHORTCUT: applied in the day view only. The Background Runner filters a
	 * watch with the same `FareFilters`, but the delay table is a roughly 0.5 MB chunk
	 * the runner deliberately does not carry, so it passes no lookup and this
	 * stays inert there - a watch can still alert on a train the day view would
	 * hide. Lift it when a route-scoped slice of the table can reach the runner.
	 */
	minPunctualPercent: number | null
	/**
	 * Lowest acceptable Zuverlaessigkeits-Score, 0-100, or null.
	 *
	 * Beside `minPunctualPercent` rather than replacing it. That one is the
	 * weakest leg's own punctuality and is persisted in watch configuration, so
	 * changing what it means would change what every stored watch is asking for;
	 * this one is a probability over the whole journey, including how much slack
	 * each change actually has.
	 *
	 * SHORTCUT: day view only, for exactly the same reason as the field above,
	 * and `watchableFilters` strips it for exactly the same reason. Same upgrade
	 * trigger: a route-scoped slice of the delay table reaching the runner.
	 */
	minScore: number | null
	/**
	 * Highest total waiting time across all changes, in minutes, or null.
	 *
	 * Deliberately NOT a minimum transfer time: that one already exists as
	 * `FareOptions.minTransferMinutes`, goes to DB as `minUmstiegszeit`, and is
	 * stronger there because it makes DB FIND different itineraries rather than
	 * just hiding the ones it returned. This asks the opposite question, which DB
	 * cannot express at all - "not more than half an hour on platforms".
	 */
	maxTransferWaitMinutes: number | null
	/** Keep every journey, drop the ones running past midnight, or keep only those. */
	overnight: 'any' | 'exclude' | 'only'
	/**
	 * Drop days whose cheapest connection DB flags as a MAJOR disruption.
	 *
	 * Only `HOCH` counts, and that is the whole design. Measured on
	 * Berlin -> Muenchen for 9 August 2026, DB attached "Der Zug faellt zwischen
	 * Bamberg und Bamberg aus" as `HOCH` and "RE 14, RE 19, RE 20 und S 1 -
	 * Bauarbeiten" as `NIEDRIG` - the second rides on every connection of the day
	 * and names lines the journey never touches, so honouring it would empty the
	 * calendar on any Bauarbeiten weekend.
	 *
	 * Off by default, because a filter hides what the grid marker explains: the
	 * cheap Baustellentag is the most informative cell in the calendar, and it
	 * disappears here. This is the second decision, taken after seeing the marker.
	 */
	excludeDisrupted: boolean
}

export const noFilters = (): FareFilters => ({
	maxDurationHours: null,
	maxExtraDurationMinutes: null,
	departureAfterMinutes: null,
	departureBeforeMinutes: null,
	arrivalAfterMinutes: null,
	arrivalBeforeMinutes: null,
	excludeBus: false,
	hiddenOperators: [],
	maxOccupancy: null,
	minPunctualPercent: null,
	minScore: null,
	maxTransferWaitMinutes: null,
	overnight: 'any',
	excludeDisrupted: false,
})

const LIMIT_FILTER_KEYS = [
	'maxDurationHours',
	'maxExtraDurationMinutes',
	'departureAfterMinutes',
	'departureBeforeMinutes',
	'arrivalAfterMinutes',
	'arrivalBeforeMinutes',
	'maxOccupancy',
	'minPunctualPercent',
	'minScore',
	'maxTransferWaitMinutes',
] as const satisfies readonly (keyof FareFilters)[]

const hasActiveLimit = (filters: FareFilters): boolean =>
	LIMIT_FILTER_KEYS.some(key => filters[key] !== null)

const hasActiveToggle = (filters: FareFilters): boolean =>
	filters.overnight !== 'any' || filters.excludeDisrupted || filters.excludeBus

/**
 * Whether a filter changes what DB's own data can answer.
 *
 * `hiddenOperators` is deliberately NOT counted here. It needs the provider
 * registry's leg matchers, so registry-aware callers remove DB-listed provider
 * trains before asking the ordinary filter helpers. Calendar callers also make
 * `readCache` step aside explicitly: a stored summary has no legs and cannot
 * prove that its headline did not come from a hidden provider.
 */
export const hasActiveFilters = (filters: FareFilters): boolean =>
	hasActiveLimit(filters) || hasActiveToggle(filters)

/**
 * Expected occupancy per class, as DB's `auslastungsmeldungen` reports it:
 * 0 unknown, 1 low, 2 medium, 3 high, 4 exceptionally high.
 */
export interface Occupancy {
	first: number
	second: number
}

/** A disruption or realtime note attached to a journey or one of its legs. */
export interface Notice {
	text: string
	priority: 'HOCH' | 'MITTEL' | 'NIEDRIG'
}

/**
 * DB's realtime prognosis for one point of a journey.
 *
 * Measured on 2026-08-06: a train departing in one hour carried none, while one
 * that had left Vienna the previous evening carried a prognosis for its entire
 * remaining run - eight hours ahead. The trigger is that the train is in
 * service, not that departure is near.
 *
 * So null means "DB has no prognosis", never "on time". Collapsing the two
 * would claim punctuality for every connection in a calendar booked weeks out,
 * which is the whole product.
 */
export interface Realtime {
	/** Prognosed time, ISO. */
	actual: string
	/** Minutes behind schedule; negative when the train is running early. */
	delayMinutes: number
}

export interface Leg {
	/** e.g. "ICE 1601", or "Fussweg" for a transfer on foot. */
	line: string
	product: string
	/**
	 * DB's own train category, which is NOT the product group: a Nightjet is
	 * `produktGattung: EC_IC` but `kategorie: NJ`. Together with `number` this is
	 * how the punctuality table is keyed, so the distinction is load-bearing.
	 */
	category: string | null
	/** The bare train number, e.g. "1601". */
	number: string | null
	from: string
	to: string
	/** EVA numbers of the two ends, which every open DB dataset is keyed by. */
	fromExtId: string | null
	toExtId: string | null
	/**
	 * The international station code DB carries on the same stop.
	 *
	 * This is what the shops that resell this journey key on - MAV, SBB, SNCF
	 * and Trenitalia all write the same number. Null when DB sent a stop without
	 * one, which keeps those shops out of the comparison rather than guessing.
	 */
	fromUic: string | null
	toUic: string | null
	departure: string
	arrival: string
	/** Platform at the boarding stop, when DB reports one. */
	fromPlatform: string | null
	toPlatform: string | null
	/**
	 * The platform the train will actually use, when it differs from the planned
	 * one. Null covers both "no change" and "no prognosis" - the caller compares
	 * it with `fromPlatform` to tell a change from a repeat.
	 */
	fromPlatformActual: string | null
	toPlatformActual: string | null
	/** Realtime prognosis for this leg, null until the train is in service. */
	departureRealtime: Realtime | null
	arrivalRealtime: Realtime | null
	/**
	 * The change at the END of this leg happens on one platform.
	 *
	 * DB's answer, not a comparison of track numbers - and the two disagree.
	 * Measured: ICE 1005 arrives in Nuernberg on track 8, ICE 583 leaves from
	 * track 9, and DB reports samePlatform because they are the two faces of one
	 * island. Deriving this from `toPlatform` and the next `fromPlatform` would
	 * report a platform change that does not exist.
	 */
	samePlatformAfter: boolean
	/** The train's final destination, for finding it on the platform display. */
	direction: string | null
	/** DB's train-run identifier (`journeyId` / `zuglaufId`), when supplied. */
	journeyId?: string | null
	/** Onboard facilities DB lists, already translated to short labels. */
	amenities: string[]
	/** The operating company DB names for this train, when supplied. */
	operator?: string | null
	/** DB explicitly states that this train offers only second class. */
	firstClassUnavailable?: boolean
	/** DB flags seat reservation as mandatory on this leg (`RP`). */
	reservationRequired?: boolean
	/** Stop-level boarding/alighting restriction at the boarding stop (e.g. "Haelt nur zum Einsteigen"). */
	fromStopNote?: string | null
	/** Stop-level boarding/alighting restriction at the alighting stop. */
	toStopNote?: string | null
	occupancy: Occupancy | null
	cancelled: boolean
}

export interface Stopover {
	id: string
	extId: string
	name: string
	/** Departure from this stop, ISO. Absent at the final stop. */
	departure: string | null
	/** Arrival at this stop, ISO. Absent at the first stop. */
	arrival: string | null
	/** True when DB marks this intermediate stop as cancelled. */
	cancelled?: boolean
	/** True when DB forbids alighting at this stop (e.g. "Haelt nur zum Einsteigen"). */
	alightingDisabled?: boolean
}

export interface Connection {
	/** Independent Flix offer for this exact direct departure. DB's price stays separate. */
	matchedFlix?: OperatorTrip
	departure: string
	arrival: string
	durationMs: number
	changes: number
	price: number | null
	/** DB's original indicative amount, never an eligible price on its own. */
	fareQuotedPrice?: number
	firstClassFareChecked?: boolean
	/**
	 * DB listed this journey without a fare and delivers one only on a second
	 * request (`angebote/recon`); true while that request is open.
	 *
	 * Measured 2026-09-07, Stuttgart Hbf -> Zagreb: the night train EN 40237
	 * arrived in the day's 19-24 interval with no `abPreis`, and recon then
	 * priced it at 49,90. An unpriced row used to be dropped as unbookable,
	 * so a traveller looking for that night train found an empty evening.
	 */
	pricePending?: boolean
	/**
	 * The class `price` was quoted for.
	 *
	 * Carried per connection rather than read off the search, because the two can
	 * differ: a second-class search also asks for the day's cheapest first-class
	 * connection, and that row can be the one the traveller chooses. Without the
	 * flag the booking hand-off would open bahn.de in the class the SEARCH used
	 * and quietly price a different ticket.
	 *
	 * Optional so a connection built by a test or an older stored record still
	 * type-checks; absent means the search's own class, which is what every
	 * caller assumed before this existed.
	 */
	firstClass?: boolean
	/**
	 * Raw DB class tag for the quoted price (`KLASSE_1`, `KLASSE_2`, `KLASSENMIX`,
	 * or `null` when unknown), kept apart from `firstClass` so strict comparisons
	 * never confuse a mixed-class or unknown quote with a verified single-class fare.
	 */
	quotedClass?: 'KLASSE_1' | 'KLASSE_2' | 'KLASSENMIX' | null
	/**
	 * The two stations this connection was priced between, when they are not the
	 * ones the leg names.
	 *
	 * Carried per connection for the same reason as `firstClass` above: a search
	 * may name a SECOND destination, and the day's list then also offers the
	 * cheapest connection to that other station. Without the pair the booking
	 * hand-off would open bahn.de for the station the SEARCH named and quietly
	 * price a journey to somewhere else.
	 *
	 * Both ends are carried rather than just the one that varies, because which
	 * end it is depends on the direction: the second station is the outbound's
	 * destination and the return's origin.
	 *
	 * Optional; absent means the leg's own two stations, which is what every
	 * caller assumed before this existed.
	 */
	endpoints?: { origin: Station, destination: Station }
	/** Confirmed by DB's Deutschlandticket-only query; the remaining party fare may still be pending. */
	deutschlandTicketCovered?: boolean
	/** Regular group fare retained when a covered connection is shown with its D-Ticket price. */
	deutschlandTicketReferencePrice?: number | null
	legs: Leg[]
	/** Intermediate stops, which are the split-ticket candidates. */
	stopovers: Stopover[]
	/** DB's own reconstruction token, used for the shop deep link and recon. */
	refreshToken?: string
	/** Expected occupancy for the whole journey. */
	occupancy: Occupancy | null
	/** Realtime prognosis for the journey's ends, null until it is in service. */
	departureRealtime: Realtime | null
	arrivalRealtime: Realtime | null
	/**
	 * DB's own severity for this journey (`ereignisZusammenfassung`), so a row
	 * can be flagged without reading every notice first.
	 */
	disruption: Notice['priority'] | null
	/** Disruption notices, highest priority first. */
	notices: Notice[]
	/**
	 * DB flags that this price does NOT cover the whole journey - a leg is sold
	 * by someone whose fare DB cannot issue, or a Deutschlandticket already
	 * covers part of it. Presenting such a number as "the price" is the single
	 * most likely silent bug in a fare app, so it is carried explicitly.
	 */
	hasPartialPrice: boolean
	cancelled: boolean
	/** DB flags seat reservation as outside the presale window for this journey. */
	reservationOutsidePresale?: boolean
	/** Last day of the timetable period this journey belongs to, if stated. */
	lastBookableDay?: string
	/**
	 * The days this train actually runs, in DB's own words - e.g. "6. Aug bis
	 * 11. Okt 2026; nicht 8., 9. Aug".
	 *
	 * A watch set on a day the train does not run spends its whole request
	 * budget proving that, and the traveller never learns why the day stays
	 * empty.
	 */
	runsOn: string | null
}

/** Cheapest fare within one time-of-day interval of a single day. */
export interface FareInterval {
	from: string
	to: string
	price: number | null
	isBest: boolean
	/** DB flags this interval's headline price as covering only part of the trip. */
	partial: boolean
	connections: Connection[]
}

export interface DayFares {
	isoDay: string
	firstClassFareChecked?: boolean
	/** Fare details failed or exceeded the bounded pass; journeys remain usable. */
	fareUnavailable?: boolean
	/** Today's answer covers only departures that had not left when it was requested. */
	fromNow?: boolean
	/** Today's later departures are still arriving page by page. */
	laterPending?: boolean
	intervals: FareInterval[]
	/** DB's own explanation when it cannot price this query at all. */
	messages: string[]
	/** Last day of the timetable period, when the response states one. */
	lastBookableDay: string | null
}

/** One cell of the rendered fare grid. */
export interface CalendarCell {
	isoDay: string
	firstClassFareChecked?: boolean
	fareUnavailable?: boolean
	past: boolean
	/**
	 * Bookable, but on a weekday the traveller ruled out - so no request is spent
	 * on it either.
	 *
	 * Deliberately NOT folded into `past`. `past` is the grid's word for "DB sells
	 * nothing here", and a Tuesday somebody cannot take off work is a fare that
	 * exists and simply was not asked about. Collapsing the two would make the
	 * grid call a bookable day unbookable and erase the visual distinction between
	 * a skipped request and a day DB cannot sell.
	 */
	skipped?: boolean
	/**
	 * Outside what this grid is about at all - the days around a price alert's
	 * fixed range, drawn so the week keeps its shape.
	 *
	 * Separate from `skipped` because only the latter receives the deselected-day
	 * hatch. A day before or after a dated alert was never a candidate, so it
	 * gets the same silent dash a return grid gives a day before the outbound.
	 */
	blocked?: boolean
	pending?: boolean
	/** A requested day failed; distinct from an unrequested or successfully empty day. */
	failed?: boolean
	resolved?: boolean
	/** Today's price is the cheapest remaining departure, not the whole-day best. */
	fromNow?: boolean
	/** Today's later departures are still arriving page by page. */
	laterPending?: boolean
	price?: number | null
	durationMs?: number | null
	changes?: number | null
	isCheapest?: boolean
	/** DB is only selling part of this route at the price shown. */
	partial?: boolean
	/**
	 * Restored from a stored summary, so it carries interval headlines but no
	 * connections. Opening it costs one request instead of the whole scan.
	 */
	fromCache?: boolean
	/** Tercile band of this window's price distribution. */
	priceTier?: 'cheap' | 'mid' | 'dear'
	/**
	 * Expected occupancy of the connection this cell's PRICE belongs to, 0-4.
	 *
	 * Not "how full the day is" - a day holds six intervals with six different
	 * trains, so only a statement about one connection is true. 0 is DB's own
	 * "no forecast" and renders as nothing.
	 *
	 * `undefined` means the cell never carried the value (a summary written
	 * before this existed, or a day restored from cache). That is NOT 0: the
	 * grid must not turn a missing value into an all-clear.
	 */
	occupancy?: number | null
	/**
	 * DB's own severity for that same connection, or null when it reports none.
	 * `undefined` means unknown, for the same reason as `occupancy`.
	 */
	disruption?: Notice['priority'] | null
	/** Kept so the day detail view needs no extra request. */
	intervals?: FareInterval[]
}

/** Which direction of a return trip a grid belongs to. */
export type Direction = 'outbound' | 'inbound'

/**
 * "Every Monday and Thursday, for the next eight weeks."
 *
 * The commuter's trip is neither a fixed list of dates nor a rolling window: he
 * travels on the same weekdays indefinitely. Typing sixteen dates by hand works
 * once and then runs out, because `watchedDays` drops days that have passed and
 * the watch quietly falls silent. A rule is re-expanded from today on every run,
 * so it moves forward on its own.
 */
export interface WeekdayRule {
	/** Monday-first weekday indices (Mon = 0 .. Sun = 6). */
	weekdays: number[]
	/** How far ahead the rule reaches. */
	weeks: number
}

/**
 * How far a recurring rule may reach.
 *
 * DB only sells to the end of the current timetable period - measured
 * `planningPeriodEnd` 2026-12-12, and the day after returns `intervalle: []`
 * with WEB-1000 (`docs/db-api-findings.md`). The Background Runner never learns
 * that date, so the rule is capped instead at the same twelve weeks the search
 * offers, which has always sat inside the sales window. A longer rule would
 * spend a request per run on days that cannot be booked.
 */
export const MAX_REPEAT_WEEKS = 12

/** Eight weeks: two months of commuting, and 16 days for a Mon/Thu rule. */
export const DEFAULT_REPEAT_WEEKS = 8

/**
 * The user-authored half of a saved connection. Owned by the UI, which is the
 * only thing that may change it.
 */
export interface WatchConfig {
	id: string
	origin: Station
	destination: Station
	options: FareOptions
	filters: FareFilters
	/**
	 * Alert when a fare at or below this many euros appears, or null for no limit.
	 *
	 * Null is not "unset" - it is the answer for the traveller who named a travel
	 * day. Asked what a good price for Berlin -> Muenchen on the 14th of September
	 * is, they cannot know, so they guess: too low and the watch never speaks, too
	 * high and it fires at once. The useful question for them is "cheaper than
	 * anything I have seen", which is what a limitless watch reports.
	 *
	 * The flexible traveller keeps a limit, because there it IS the decision being
	 * made - "tell me if any day drops under 30 EUR".
	 */
	threshold: number | null
	/** How many days ahead to watch. Ignored when `dates` or `repeat` is set. */
	days: number
	/**
	 * Exact travel days to watch, instead of a rolling window from today.
	 *
	 * Most people do not travel "sometime in the next four weeks" - they travel
	 * on the 14th. A rolling watch spends its whole request budget on days that
	 * traveller will never book, and dilutes the one day they care about across a
	 * cursor that only comes back round every hour or so. A dated watch checks
	 * exactly these days on every run, so a drop is caught within one cycle.
	 *
	 * Days that have passed are skipped; a watch whose days have all passed stops
	 * costing requests and says so in the list.
	 */
	dates?: string[]
	/**
	 * A recurring travel pattern, which outranks `dates` and `days`.
	 *
	 * Kept alongside `dates` rather than replacing it, so switching the rule off
	 * hands the watch back to the days it was created with.
	 */
	repeat?: WeekdayRule
	/*
	 * There are no alert switches here, and that is the design.
	 *
	 * There used to be two - "auch bei jedem Preisrueckgang melden" and "melden,
	 * wenn der Sparpreis wegfaellt" - and both asked the traveller to model the
	 * detection algorithm before they could answer. What a watch reports follows
	 * from what the watch IS, so `alertsOn` in watch-check.ts derives it:
	 *
	 *   - a limit means "tell me under 30 EUR", so lows above it are not news;
	 *     without a limit every new low is the whole point.
	 *   - a fixed travel day cannot be swapped, so the cheap fare selling out is
	 *     the most actionable thing that can happen to it; a rolling window
	 *     always has another day, and there the same message is noise.
	 */
	createdAt: number
	/** Paused watches keep their history but are skipped by background runs. */
	paused?: boolean
	/** Optional user label, shown instead of the route when set. */
	label?: string
	/** The travelled journey this watch was derived from; display only, never part of the query. */
	fromJourney?: JourneyWatchOrigin
}

/**
 * Where a watch made from a travelled journey came from: "Aus deiner Fahrt
 * Erkner -> Nuernberg Hbf. Dein Deutschlandticket deckt den RE 1 bis Berlin
 * Hbf." It explains why the watch starts at the node and not at the door.
 */
export interface JourneyWatchOrigin {
	/** The journey's own first stop and destination. */
	origin: string
	destination: string
	/** The lines the Deutschlandticket covered before the node, in order. */
	feeder: string[]
	/** The station the watch starts at. */
	node: string
}

/** One remembered low point, for the price history sparkline. */
export interface PricePoint {
	/** When it was observed. */
	at: number
	/** Cheapest price across the whole watched window at that moment. */
	price: number
}

/**
 * The connection one observed fare belongs to, trimmed to what the Preise area
 * renders and books.
 *
 * There is deliberately NO `refreshToken`. `connectionShopLink` in shop-link.ts
 * builds the bahn.de hand-off from origin, destination, the departure INSTANT,
 * the fare options and a `direct` flag - it never sends a recon token. DB's
 * tokens run to hundreds of characters, so storing one would be the single
 * biggest field in this store and buy nothing. Do not add it back.
 */
export interface WatchConnection {
	/** ISO instant. */
	departure: string
	/** ISO instant. */
	arrival: string
	durationMs: number
	changes: number
	/** Train lines in order, walking legs dropped, at most 3. */
	lines: string[]
	/**
	 * Expected occupancy for the class this watch is in, 1-4, or null when DB
	 * has no forecast. DB's own "no forecast" is 0; it is collapsed into null
	 * here so a reader has one absence value rather than two.
	 */
	occupancy: number | null
	/** DB's own severity for this journey, or null. */
	disruption: Notice['priority'] | null
}

/** One fare the background run observed for one day. */
export interface DayObservation {
	/** When it was observed. */
	at: number
	price: number
	/**
	 * The connection behind that price, or null when the day was answered from
	 * an interval headline and no connection was returned. The LATEST
	 * observation of a day is the one the results table renders and books from.
	 */
	connection: WatchConnection | null
	/** Present when this price came from an independently discovered provider. */
	provider?: {
		id: string
		name: string
		originalPrice?: { amount: number, currency: string }
		approximation?: { source: 'ECB', observedOn: string, unitsPerEuro: number }
	}
}

/**
 * The scan half. Owned by the Background Runner, which is the only thing that
 * may change it. Kept separate so a save from the UI cannot clobber scan
 * progress made in the background, and vice versa.
 */
/** What a competing operator charged on one watched day. */
export interface AltFare {
	price: number
	/** The brand actually running it, which is not always the provider's name. */
	operator: string
	/** Provider id in `operator-registry.ts`, when recorded. */
	providerId?: string
	departure: string
	durationMs: number
	changes: number
	departureStation: string
	originalPrice?: { amount: number, currency: string }
	approximation?: { source: 'ECB', observedOn: string, unitsPerEuro: number }
}

export interface WatchState {
	/** Days whose first-class whole-ticket price was checked by the current flow. */
	firstClassVerifiedFrom?: Record<string, number>
	/** Explicit same-day searches whose last remaining departure has gone. */
	completedDays?: string[]
	/** Cheapest price seen per ISO day, so drops can be detected. */
	knownPrices: Record<string, number>
	/** Price already alerted on per ISO day, so one drop is not announced twice. */
	notifiedPrices: Record<string, number>
	/**
	 * Price already announced as a rise, per ISO day.
	 *
	 * Kept apart from `notifiedPrices`, which remembers lows: one map cannot
	 * dampen movement in both directions, and sharing it would let a rise silence
	 * the drop that follows it.
	 */
	notifiedRises?: Record<string, number>
	/**
	 * FlixTrain price already announced as beating DB, per ISO day.
	 *
	 * Its own map for the same reason `notifiedRises` has one: this is a third
	 * kind of movement, and folding it into `notifiedPrices` would let a
	 * FlixTrain alert silence the DB drop that follows it, or the reverse.
	 * Optional, because a watch stored before this existed has none.
	 */
	notifiedFlix?: Record<string, number>
	/**
	 * The cheapest competing departure the run found, per ISO day.
	 *
	 * Kept beside the DB observations rather than inside them: it is a different
	 * operator's product, and folding it in would let the price history draw a
	 * line between two vendors' fares as if it were one series. Optional,
	 * because a watch stored before this existed has none - and absent means
	 * "not checked", never "nobody is cheaper".
	 */
	altFares?: Record<string, AltFare>
	/** Round-robin cursor, so each background run checks a different slice. */
	cursor: number
	lastCheckedAt: number | null
	/**
	 * Last successful complete-fare observation per exact travel day.
	 *
	 * Separate from `lastCheckedAt`: a rotating run can be fresh while one day
	 * has not been revisited for an hour. Optional for watches stored before the
	 * booking guidance existed; absence is unknown, never current.
	 */
	lastSeenAt?: Record<string, number>
	/**
	 * Every observation the background run made, per watched day, oldest first.
	 *
	 * This replaced a 60-point rollup of window lows, and the difference is the
	 * whole point: a rollup cannot answer "what did that price buy", so neither
	 * the results table nor a tappable price history could be built on it.
	 * Optional because a watch stored by an older build has none - read it as
	 * `{}`, never dereference it directly.
	 *
	 * Bounded by MAX_POINTS_PER_DAY and MAX_OBSERVATION_POINTS in
	 * watch-history.ts, so a watch running for months cannot grow without end.
	 */
	observations?: Record<string, DayObservation[]>
}

export type Watch = WatchConfig & WatchState

export const emptyWatchState = (): WatchState => ({
	firstClassVerifiedFrom: {},
	completedDays: [],
	knownPrices: {},
	notifiedPrices: {},
	notifiedRises: {},
	notifiedFlix: {},
	altFares: {},
	cursor: 0,
	lastCheckedAt: null,
	lastSeenAt: {},
	observations: {},
})

/**
 * The UI-owned half of a watch, for saving.
 *
 * Derived from `emptyWatchState()` rather than by listing the fields to drop.
 * The list used to be written out by hand at the call site, and it stopped being
 * complete the moment `WatchState` gained `notifiedRises`: the runner's scan
 * state then travelled back into `bahnsparer.watches` on every save and was
 * pushed into the runner as though the UI owned it. Keyed off the state factory,
 * that cannot happen again - a new state field is dropped the day it is added.
 *
 * TypeScript does not catch it: the spread is not an object literal, so no
 * excess-property check applies.
 */
export const toWatchConfig = (watch: Watch): WatchConfig => {
	const config: Record<string, unknown> = { ...watch }
	for (const key of Object.keys(emptyWatchState())) {
		delete config[key]
	}
	return config as unknown as WatchConfig
}

export interface TransportResponse {
	status: number
	body: string
}

export interface TransportRequest {
	url: string
	method: string
	headers: Record<string, string>
	body: string | null
	/** False for a request that must never be sent twice, such as a one-use token exchange. */
	retryable?: boolean
}

export type Transport = (request: TransportRequest) => Promise<TransportResponse>
