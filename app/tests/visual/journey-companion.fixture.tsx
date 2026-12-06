// A deterministic live journey companion, mid-ride, for the visual matrix.
//
// Everything the companion resolves over the network is injected: the board
// rows, both train runs and the carriage order. The clock is frozen so the
// rendered times, the "riding" phase and the next stop never drift between
// runs - a live screen whose pixels depend on Date.now() cannot hold a
// baseline otherwise.

import { createRoot } from "react-dom/client";
import { JourneyCompanionView } from "../../src/components/JourneyCompanionView.js";
import {
	defaultFareOptions,
	type Connection,
	type Leg,
} from "../../src/lib/types.js";
import type { BoardRow, TrainRun, VendoApi } from "../../src/lib/db-vendo.js";
import type {
	CoachSequence,
	WagenreihungApi,
} from "../../src/lib/wagenreihung.js";
import type { DbApi } from "../../src/lib/db-api.js";
import "../../src/styles.css";

const params = new URLSearchParams(globalThis.location.search);
const CANCELLED_DESTINATION = params.get("cancelled") === "true";
// The disruption case: ICE 703 runs +25, the booked onward train leaves before
// the traveller arrives, and the rescue search returns two reachable trains.
const MISSED_TRANSFER = params.get("missed") === "true";
// F4: ICE 703 runs +7 and the change in Nuernberg shrinks to a tight window
// (five minutes: the last band before "riskant").
const DELAYED = params.get("delayed") === "true";
// F10: the traveller adopted ICE 605 after the missed change; the booked
// route stays as the Fahrgastrechte baseline.
const ADOPTED = params.get("adopted") === "true";
// Commuter design 1 (2026-12-06): the late first train is an RE the
// traveller rides on the Deutschlandticket, before a separately bought ICE.
const FEEDER = params.get("feeder") === "re"
	? { line: "RE 4", product: "REGIONAL", category: "RE", number: "4" }
	: { line: "ICE 703", product: "ICE", category: "ICE", number: "703" };
const DEUTSCHLANDTICKET = params.get("dticket") === "true";
const FIRST_DELAY = MISSED_TRANSFER ? 25 : DELAYED ? 7 : 6;
document.documentElement.dataset.theme =
	params.get("theme") === "dark" ? "dark" : "light";
if (params.get("largeText") === "true") {
	document.documentElement.style.setProperty("--native-text-size", "32px");
}

// 11:30 on the travel day: ICE 703 is under way and the onward train is close
// enough for DB's board to carry its live destination prognosis too.
//
// The WHOLE Date class is frozen, not just Date.now: the "Stand" line and the
// arrival-evidence window read the argless `new Date()`, which ignores a
// patched Date.now - the baseline then decays with the wall clock (seen
// 2026-08-24, when runs after 11:00 dropped the evidence line).
// After adopting ICE 605 (13:15) the clock moves to 12:00, so the new train
// is inside the board horizon and carries a live prognosis of its own.
const NOW = Date.parse(
	ADOPTED ? "2026-08-20T12:00:00+02:00" : "2026-08-20T11:30:00+02:00",
);
const RealDate = Date;
// A subclass keeps `instanceof Date`, Date.parse and Date.UTC intact; only the
// argless constructor and Date.now read the frozen clock.
class FrozenDate extends RealDate {
	constructor(
		...args:
			| []
			| [value: number | string | Date]
			| [year: number, monthIndex: number, ...rest: number[]]
	) {
		const [first, monthIndex, ...rest] = args;
		if (first === undefined) {
			super(NOW);
		} else if (monthIndex === undefined) {
			super(first);
		} else {
			super(Number(first), monthIndex, ...rest);
		}
	}

	static override now(): number {
		return NOW;
	}
}
Object.defineProperty(globalThis, "Date", {
	value: FrozenDate,
	writable: true,
	configurable: true,
});

const leg = (over: Partial<Leg>): Leg => ({
	line: FEEDER.line,
	product: FEEDER.product,
	category: FEEDER.category,
	number: FEEDER.number,
	from: "Berlin Hbf",
	to: "Nürnberg Hbf",
	fromExtId: "8011160",
	toExtId: "8000284",
	fromUic: null,
	toUic: null,
	departure: "2026-08-20T09:32:00+02:00",
	arrival: "2026-08-20T12:35:00+02:00",
	fromPlatform: "7",
	toPlatform: "9",
	fromPlatformActual: null,
	toPlatformActual: null,
	departureRealtime: null,
	arrivalRealtime: null,
	samePlatformAfter: false,
	direction: "München Hbf",
	amenities: [],
	occupancy: null,
	cancelled: false,
	...over,
});

const legs: Leg[] = [
	leg({}),
	leg({
		line: "ICE 1601",
		product: "ICE",
		category: "ICE",
		number: "1601",
		from: "Nürnberg Hbf",
		to: "München Hbf",
		fromExtId: "8000284",
		toExtId: "8000261",
		departure: "2026-08-20T12:47:00+02:00",
		arrival: "2026-08-20T13:47:00+02:00",
		fromPlatform: "8",
		toPlatform: "22",
	}),
];

const stop = (
	over: Partial<TrainRun["stops"][number]>,
): TrainRun["stops"][number] => ({
	name: "",
	evaNr: null,
	arrival: null,
	arrivalActual: null,
	departure: null,
	departureActual: null,
	platform: null,
	platformActual: null,
	cancelled: false,
	additional: false,
	occupancy: null,
	delayMinutes: null,
	lat: null,
	lon: null,
	...over,
});

const RUNS: Record<string, TrainRun> = {
	"run-703": {
		line: FEEDER.line,
		number: FEEDER.number,
		category: FEEDER.category,
		destination: "Nürnberg Hbf",
		stops: [
			stop({
				name: "Berlin Hbf",
				evaNr: "8011160",
				departure: "2026-08-20T09:32:00+02:00",
				departureActual: "2026-08-20T09:38:00+02:00",
				platform: "7",
				platformActual: "9",
				delayMinutes: 6,
				lat: 52.5251,
				lon: 13.3694,
			}),
			stop({
				name: "Halle(Saale)Hbf",
				evaNr: "8010159",
				arrival: "2026-08-20T10:27:00+02:00",
				arrivalActual: MISSED_TRANSFER
					? "2026-08-20T10:52:00+02:00"
					: DELAYED
						? "2026-08-20T10:34:00+02:00"
						: "2026-08-20T10:33:00+02:00",
				departure: "2026-08-20T10:29:00+02:00",
				departureActual: MISSED_TRANSFER
					? "2026-08-20T10:54:00+02:00"
					: DELAYED
						? "2026-08-20T10:36:00+02:00"
						: "2026-08-20T10:35:00+02:00",
				platform: "3",
				delayMinutes: FIRST_DELAY,
				lat: 51.4772,
				lon: 11.9871,
			}),
			stop({
				name: "Nürnberg Hbf",
				evaNr: "8000284",
				arrival: "2026-08-20T12:35:00+02:00",
				arrivalActual: MISSED_TRANSFER
					? "2026-08-20T13:00:00+02:00"
					: DELAYED
						? "2026-08-20T12:42:00+02:00"
						: "2026-08-20T12:41:00+02:00",
				platform: "9",
				delayMinutes: FIRST_DELAY,
				lat: 49.4456,
				lon: 11.0829,
			}),
		],
		notices: [],
		polyline: [
			{ lat: 52.5251, lon: 13.3694 },
			{ lat: 51.4772, lon: 11.9871 },
			{ lat: 49.4456, lon: 11.0829 },
		],
	},
	"run-1601": {
		line: "ICE 1601",
		number: "1601",
		category: "ICE",
		destination: "München Hbf",
		stops: [
			stop({
				name: "Nürnberg Hbf",
				evaNr: "8000284",
				departure: "2026-08-20T12:47:00+02:00",
				departureActual: DELAYED
					? "2026-08-20T12:47:00+02:00"
					: "2026-08-20T12:50:00+02:00",
				platform: "8",
				delayMinutes: DELAYED ? 0 : 3,
				lat: 49.4456,
				lon: 11.0829,
			}),
			stop({
				name: "München Hbf",
				evaNr: "8000261",
				arrival: "2026-08-20T13:47:00+02:00",
				arrivalActual: "2026-08-20T13:55:00+02:00",
				platform: "22",
				delayMinutes: 8,
				cancelled: CANCELLED_DESTINATION,
				lat: 48.1402,
				lon: 11.5586,
			}),
		],
		notices: [],
		polyline: [
			{ lat: 49.4456, lon: 11.0829 },
			{ lat: 48.1402, lon: 11.5586 },
		],
	},
};

RUNS["run-605"] = {
	line: "ICE 605",
	number: "605",
	category: "ICE",
	destination: "München Hbf",
	stops: [
		stop({
			name: "Nürnberg Hbf",
			evaNr: "8000284",
			departure: "2026-08-20T13:15:00+02:00",
			departureActual: "2026-08-20T13:15:00+02:00",
			platform: "6",
			delayMinutes: 0,
			lat: 49.4456,
			lon: 11.0829,
		}),
		stop({
			name: "München Hbf",
			evaNr: "8000261",
			arrival: "2026-08-20T14:26:00+02:00",
			arrivalActual: "2026-08-20T14:26:00+02:00",
			platform: "22",
			delayMinutes: 0,
			lat: 48.1402,
			lon: 11.5586,
		}),
	],
	notices: [],
	polyline: [
		{ lat: 49.4456, lon: 11.0829 },
		{ lat: 48.1402, lon: 11.5586 },
	],
};

const row = (over: Partial<BoardRow>): BoardRow => ({
	zuglaufId: null,
	line: "",
	towards: "",
	platform: null,
	platformActual: null,
	time: "",
	timeActual: null,
	delayMinutes: null,
	cancelled: false,
	notes: [],
	hasCoachSequence: true,
	...over,
});

// Methods the companion never calls reject loudly, so a new call shows up as a
// fixture gap instead of an invented answer.
const notUsed = (name: string) => async (): Promise<never> => {
	throw new Error(`${name} is not stubbed in the journey companion fixture`);
};

const vendoApi: VendoApi = {
	searchStations: notUsed("VendoApi.searchStations"),
	nearbyStations: notUsed("VendoApi.nearbyStations"),
	async departures(evaNr: string) {
		return evaNr === "8011160"
			? [
					row({
						zuglaufId: "run-703",
						line: FEEDER.line,
						time: "2026-08-20T09:32:00+02:00",
					}),
				]
			: [
					row({
						zuglaufId: "run-1601",
						line: "ICE 1601",
						time: "2026-08-20T12:47:00+02:00",
					}),
					row({
						zuglaufId: "run-605",
						line: "ICE 605",
						time: "2026-08-20T13:15:00+02:00",
						hasCoachSequence: false,
					}),
				];
	},
	async arrivals(evaNr: string) {
		return Object.entries(RUNS).flatMap(([zuglaufId, run]) => {
			const last = run.stops.at(-1);
			return last?.evaNr === evaNr && last.arrival ? [row({ zuglaufId, line: run.line, time: last.arrival })] : [];
		});
	},
	async trainRun(zuglaufId: string) {
		return RUNS[zuglaufId];
	},
};

const SEQUENCE: CoachSequence = {
	platform: "9",
	plannedPlatform: "7",
	platformChanged: true,
	wagons: [
		{
			number: 10,
			sector: "A",
			start: 0,
			end: 26,
			firstClass: true,
			economyClass: false,
			kind: "carriage",
			amenities: [],
			closed: false,
		},
		{
			number: 9,
			sector: "A",
			start: 26,
			end: 52,
			firstClass: true,
			economyClass: false,
			kind: "carriage",
			amenities: ["quiet"],
			closed: false,
		},
		{
			number: 8,
			sector: "B",
			start: 52,
			end: 78,
			firstClass: false,
			economyClass: false,
			kind: "dining",
			amenities: [],
			closed: false,
		},
		{
			number: 7,
			sector: "B",
			start: 78,
			end: 104,
			firstClass: false,
			economyClass: true,
			kind: "carriage",
			amenities: [],
			closed: false,
		},
		{
			number: 6,
			sector: "B",
			start: 104,
			end: 130,
			firstClass: false,
			economyClass: true,
			kind: "carriage",
			amenities: ["family"],
			closed: false,
		},
		{
			number: 5,
			sector: "C",
			start: 130,
			end: 156,
			firstClass: false,
			economyClass: true,
			kind: "carriage",
			amenities: [],
			closed: false,
		},
		{
			number: 4,
			sector: "C",
			start: 156,
			end: 182,
			firstClass: false,
			economyClass: true,
			kind: "carriage",
			amenities: ["bike"],
			closed: false,
		},
	],
};

const wagenreihungApi: WagenreihungApi = {
	async sequence() {
		return SEQUENCE;
	},
};

const reachable = (over: Partial<Leg>): Leg =>
	leg({
		product: "ICE",
		category: "ICE",
		from: "Nürnberg Hbf",
		to: "München Hbf",
		fromExtId: "8000284",
		toExtId: "8000261",
		fromPlatform: null,
		toPlatform: "22",
		...over,
	});

// Two trains the traveller can still catch after arriving 13:00 - one direct,
// one with a change, so the reliability line shows both shapes.
const ALTERNATIVES: Connection[] = [
	{
		departure: "2026-08-20T13:15:00+02:00",
		arrival: "2026-08-20T14:26:00+02:00",
		durationMs: 71 * 60_000,
		changes: 0,
		price: 39.99,
		legs: [
			reachable({
				line: "ICE 605",
				number: "605",
				departure: "2026-08-20T13:15:00+02:00",
				arrival: "2026-08-20T14:26:00+02:00",
				fromPlatform: "6",
			}),
		],
		stopovers: [],
		occupancy: null,
		departureRealtime: null,
		arrivalRealtime: null,
		disruption: null,
		notices: [],
		hasPartialPrice: false,
		cancelled: false,
		runsOn: null,
	},
	{
		departure: "2026-08-20T13:21:00+02:00",
		arrival: "2026-08-20T14:47:00+02:00",
		durationMs: 86 * 60_000,
		changes: 1,
		price: 32.99,
		legs: [
			reachable({
				line: "ICE 723",
				number: "723",
				to: "Ingolstadt Hbf",
				toExtId: "8000183",
				departure: "2026-08-20T13:21:00+02:00",
				arrival: "2026-08-20T14:00:00+02:00",
				fromPlatform: "11",
				toPlatform: "4",
			}),
			reachable({
				line: "ICE 1207",
				number: "1207",
				from: "Ingolstadt Hbf",
				fromExtId: "8000183",
				departure: "2026-08-20T14:09:00+02:00",
				arrival: "2026-08-20T14:47:00+02:00",
				fromPlatform: "4",
			}),
		],
		stopovers: [],
		occupancy: null,
		departureRealtime: null,
		arrivalRealtime: null,
		disruption: null,
		notices: [],
		hasPartialPrice: false,
		cancelled: false,
		runsOn: null,
	},
];

const api: DbApi = {
	locations: async (name: string) => [
		{
			id: `A=1@O=${name}@`,
			extId: name === "Nürnberg Hbf" ? "8000284" : "8000261",
			name,
		},
	],
	journeysAt: async () =>
		MISSED_TRANSFER || ADOPTED ? ALTERNATIVES : [],
	bestPriceForDay: notUsed("DbApi.bestPriceForDay"),
	fareLadder: notUsed("DbApi.fareLadder"),
	journeyFromShare: notUsed("DbApi.journeyFromShare"),
};

// After adopting ICE 605 the ridden route is the booked first train plus the
// reachable one; `bookedLegs` keeps the original for the baseline row.
const adoptedLegs: Leg[] = [legs[0], ALTERNATIVES[0].legs[0]];

const root = document.getElementById("root");
if (!root) {
	throw new Error("The journey companion fixture needs a #root element");
}

createRoot(root).render(
	<div className="journey-card journey-live">
		<JourneyCompanionView
			legs={ADOPTED ? adoptedLegs : legs}
			bookedLegs={ADOPTED ? legs : undefined}
			vendoApi={vendoApi}
			wagenreihungApi={wagenreihungApi}
			api={api}
			options={defaultFareOptions()}
			deutschlandTicketForAll={DEUTSCHLANDTICKET}
			title="Live-Begleitung"
			native
			onClose={() => undefined}
			onTakeAlternative={() => undefined}
		/>
	</div>,
);
