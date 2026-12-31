import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlanHint } from "../../src/components/JourneyCompanionArrival.js";
import { JourneyCompanionView } from "../../src/components/JourneyCompanionView.js";
import {
	defaultFareOptions,
	type Connection,
	type Leg,
	type Station,
} from "../../src/lib/types.js";
import type { TrainRun } from "../../src/lib/db-vendo.js";
import type { WagenreihungApi } from "../../src/lib/wagenreihung.js";
import { formatClock } from "../../src/lib/filters.js";

const {
	openShareSheet,
	pendingAlarms,
	resolveJourneyLive,
	scheduleArrivalAlarm,
	shareArrival,
} = vi.hoisted(() => {
	// The OS side of the arrival reminder: a pending list that outlives the
	// screen, exactly as Capacitor's LocalNotifications does on a device.
	const pendingAlarms = new Set<number>();
	return {
		openShareSheet: vi.fn(async () => "shared"),
		pendingAlarms,
		resolveJourneyLive: vi.fn(),
		scheduleArrivalAlarm: vi.fn(
			async (id: number, _title: string, _body: string, _at: Date) => {
				pendingAlarms.add(id);
			},
		),
		shareArrival: vi.fn(() => ({
			title: "Ankunft",
			text: "Ankunft",
			url: "https://bahnsparer.de",
		})),
	};
});

vi.mock("../../src/lib/journey-resolve.js", () => ({ resolveJourneyLive }));
vi.mock("../../src/components/TrainMapCanvas.js", () => ({
	TrainMapCanvas: () => <div role="img" aria-label="Zugkarte" />,
	preloadTrainMapResources: async () => undefined,
}));
vi.mock("../../src/lib/notifications.js", async () => {
	const actual = await vi.importActual<
		typeof import("../../src/lib/notifications.js")
	>("../../src/lib/notifications.js");
	return {
		arrivalAlarmIdForLeg: actual.arrivalAlarmIdForLeg,
		cancelArrivalAlarm: vi.fn(async (id: number) => {
			pendingAlarms.delete(id);
		}),
		isArrivalAlarmPending: vi.fn(async (id: number) => pendingAlarms.has(id)),
		notificationPermission: vi.fn(async () => "granted"),
		requestNotificationPermission: vi.fn(async () => "granted"),
		scheduleArrivalAlarm,
	};
});
vi.mock("../../src/lib/share.js", () => ({
	openShareSheet,
	shareArrival,
	shareButtonLabel: (outcome: string | null, idle: string, copied: string) =>
		outcome === "copied"
			? copied
			: outcome === "unavailable"
				? "Teilen nicht m\u00f6glich"
				: idle,
}));

const iso = (minutes: number): string =>
	new Date(Date.now() + minutes * 60_000).toISOString();

const leg = (): Leg => ({
	line: "ICE 691",
	product: "ICE",
	category: "ICE",
	number: "691",
	from: "Berlin Hbf",
	to: "München Hbf",
	fromExtId: "8011160",
	toExtId: "8000261",
	fromUic: null,
	toUic: null,
	departure: iso(10),
	arrival: iso(80),
	fromPlatform: "7",
	toPlatform: "12",
	fromPlatformActual: null,
	toPlatformActual: null,
	departureRealtime: null,
	arrivalRealtime: null,
	samePlatformAfter: false,
	direction: "München Hbf",
	amenities: [],
	occupancy: null,
	cancelled: false,
});

const run = (one: Leg): TrainRun => ({
	line: one.line,
	number: one.number,
	category: one.category,
	destination: one.to,
	stops: [
		{
			name: one.from,
			evaNr: one.fromExtId,
			arrival: null,
			arrivalActual: null,
			departure: one.departure,
			departureActual: iso(14),
			platform: "7",
			platformActual: "9",
			cancelled: false,
			additional: false,
			occupancy: null,
			delayMinutes: 4,
			lat: 52.52,
			lon: 13.37,
		},
		{
			name: one.to,
			evaNr: one.toExtId,
			arrival: one.arrival,
			arrivalActual: iso(105),
			departure: null,
			departureActual: null,
			platform: "12",
			platformActual: null,
			cancelled: false,
			additional: false,
			occupancy: null,
			delayMinutes: 25,
			lat: 48.14,
			lon: 11.56,
		},
	],
	notices: [],
	polyline: [
		{ lat: 52.52, lon: 13.37 },
		{ lat: 48.14, lon: 11.56 },
	],
});

afterEach(() => {
	localStorage.clear();
	vi.clearAllMocks();
	pendingAlarms.clear();
});

describe("the live journey companion", () => {
	it('removes the old reminder when an adopted arrival can no longer be scheduled', async () => {
		const one = leg()
		resolveJourneyLive.mockResolvedValue({ delays: [{}], runs: [null], hasCoachSequence: [false] })
		const props = { vendoApi: {} as never, api: {} as never, options: defaultFareOptions(),
			title: 'Live-Begleitung', native: true, onClose: vi.fn() }
		const view = render(<JourneyCompanionView {...props} legs={[one]} />)
		try {
			await waitFor(() => expect(pendingAlarms.size).toBe(1))
			const adopted = { ...one, line: 'ICE 999', departure: iso(-10), arrival: iso(2) }
			view.rerender(<JourneyCompanionView {...props} legs={[adopted]} />)
			await waitFor(() => expect(pendingAlarms.size).toBe(0))
		} finally { view.unmount() }
	})

	it('removes an already armed reminder when the destination is cancelled', async () => {
		const one = leg()
		const matched = run(one)
		resolveJourneyLive.mockResolvedValue({ delays: [{ arrivalDelayMin: 25 }], runs: [matched], hasCoachSequence: [false] })
		const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
		const view = render(<JourneyCompanionView legs={[one]} vendoApi={{} as never} api={{} as never}
			options={defaultFareOptions()} title='Live-Begleitung' native onClose={vi.fn()} />)
		try {
			await waitFor(() => expect(pendingAlarms.size).toBe(1))
			const cancelled = { ...matched, stops: matched.stops.map((stop, index) => index === 1 ? { ...stop, cancelled: true } : stop) }
			resolveJourneyLive.mockResolvedValue({ delays: [{}], runs: [cancelled], hasCoachSequence: [false] })
			await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
			await screen.findByRole('group', { name: 'Ankunft in M\u00fcnchen Hbf entf\u00e4llt' })
			await waitFor(() => expect(pendingAlarms.size).toBe(0))
		} finally {
			view.unmount()
			visibility.mockRestore()
		}
	})

	it('keeps the newest live answer when an older request finishes later', async () => {
		const one = leg()
		const newest = run(one)
		let finishOld!: (value: { delays: { arrivalDelayMin: number }[], runs: TrainRun[], hasCoachSequence: boolean[] }) => void
		resolveJourneyLive.mockReturnValueOnce(new Promise(resolve => { finishOld = resolve }))
			.mockResolvedValue({ delays: [{ arrivalDelayMin: 55 }],
				runs: [{ ...newest, stops: newest.stops.map((stop, index) => index === 1
					? { ...stop, arrivalActual: iso(135) } : stop) }], hasCoachSequence: [false] })
		const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
		const { unmount } = render(<JourneyCompanionView legs={[one]} vendoApi={{} as never} api={{} as never}
			options={defaultFareOptions()} title='Live-Begleitung' onClose={vi.fn()} />)
		try {
			await waitFor(() => expect(resolveJourneyLive).toHaveBeenCalledTimes(1))
			await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
			await waitFor(() => expect(screen.getByRole('group', { name: 'Aktuelle DB-Ankunft in M\u00fcnchen Hbf' }).textContent).toContain('+55 min'))
			await act(async () => finishOld({ delays: [{ arrivalDelayMin: 25 }], runs: [newest], hasCoachSequence: [false] }))
			expect(screen.getByRole('group', { name: 'Aktuelle DB-Ankunft in M\u00fcnchen Hbf' }).textContent).toContain('+55 min')
		} finally {
			unmount()
			visibility.mockRestore()
		}
	})

	it('keeps the last arrival estimate with its timestamp after a failed refresh, then recovers', async () => {
		const one = leg()
		resolveJourneyLive.mockResolvedValue({ delays: [{ arrivalDelayMin: 37 }], runs: [null], hasCoachSequence: [false] })
		const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
		const view = render(<JourneyCompanionView legs={[one]} vendoApi={{} as never} api={{} as never} options={defaultFareOptions()} title='Live-Begleitung' onClose={vi.fn()} />)
		try {
			await waitFor(() => expect(screen.getByRole('group', { name: 'Aktuelle DB-Ankunft in M\u00fcnchen Hbf' }).textContent).toContain('+37 min'))
			resolveJourneyLive.mockResolvedValue({ delays: [{}], runs: [null], hasCoachSequence: [false] })
			await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
			const stale = await screen.findByRole('group', { name: 'Letzte DB-Prognose in M\u00fcnchen Hbf' })
			expect(stale.textContent).toContain('+37 min')
			expect(stale.textContent).toMatch(/Letzter Stand \d{2}:\d{2}.*Aktualisierung fehlt/)
			expect(screen.queryByText(/Bis zur n\u00e4chsten Antwort gilt der Fahrplan/)).toBeNull()
			resolveJourneyLive.mockResolvedValue({ delays: [{ arrivalDelayMin: 55 }], runs: [null], hasCoachSequence: [false] })
			await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
			await waitFor(() => expect(screen.getByRole('group', { name: 'Aktuelle DB-Ankunft in M\u00fcnchen Hbf' }).textContent).toContain('+55 min'))
			expect(screen.queryByText(/Aktualisierung fehlt/)).toBeNull()
		} finally {
			view.unmount()
			visibility.mockRestore()
		}
	})

	it('uses a delay-only arrival consistently for the clock, sharing and reminder across midnight', async () => {
		const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-01T21:10:00+02:00'))
		const one = { ...leg(), departure: '2026-10-01T22:20:00+02:00', arrival: '2026-10-01T23:55:00+02:00' }
		resolveJourneyLive.mockResolvedValue({ delays: [{ arrivalDelayMin: 25 }], runs: [null], hasCoachSequence: [false] })
		const onLiveArrival = vi.fn()
		const { unmount } = render(<JourneyCompanionView legs={[one]} vendoApi={{} as never} api={{} as never}
			options={defaultFareOptions()} title='Live-Begleitung' native onClose={vi.fn()} onLiveArrival={onLiveArrival} />)
		try {
			const arrival = await screen.findByRole('group', { name: 'Aktuelle DB-Ankunft in M\u00fcnchen Hbf' })
			expect(arrival.textContent).toContain('00:20')
			expect(arrival.textContent).toContain('+25 min')
			await waitFor(() => expect(onLiveArrival).toHaveBeenCalledWith('2026-10-01T22:20:00.000Z', 25))
			await userEvent.setup().click(screen.getByRole('button', { name: 'Ankunft teilen' }))
			expect(shareArrival).toHaveBeenCalledWith('Berlin Hbf', 'M\u00fcnchen Hbf', '2026-10-01T22:20:00.000Z', one.line)
			await waitFor(() => expect(scheduleArrivalAlarm.mock.calls.at(-1)?.[3]).toEqual(new Date('2026-10-01T22:15:00.000Z')))
		} finally {
			unmount()
			clock.mockRestore()
		}
	})

	it("does not turn an unresolved provider train into a punctual DB statement", async () => {
		resolveJourneyLive.mockResolvedValue({
			delays: [{}],
			runs: [null],
			hasCoachSequence: [false],
		});

		const { unmount } = render(
			<JourneyCompanionView
				legs={[{ ...leg(), line: "EN 40457", category: "EN", number: "40457" }]}
				vendoApi={{} as never}
				api={{} as never}
				options={defaultFareOptions()}
				title="European Sleeper"
				onClose={vi.fn()}
			/>,
		);

		expect(await screen.findByText(/bei DB noch keine Live-Daten/)).toBeTruthy();
		expect(screen.queryByText(/Keine Live-Versp/)).toBeNull();
		unmount();
	});

	it("shows the matched run, platform change, route and arrival reminder", async () => {
		const one = leg();
		const matchedRun = run(one);
		resolveJourneyLive.mockResolvedValue({
			delays: [{ departureDelayMin: 4, arrivalDelayMin: 25 }],
			runs: [matchedRun],
			hasCoachSequence: [true],
		});
		const user = userEvent.setup();
		const { unmount } = render(
			<JourneyCompanionView
				legs={[one]}
				vendoApi={{} as never}
				api={{} as never}
				options={defaultFareOptions()}
				title="Live-Begleitung"
				native
				onClose={vi.fn()}
			/>,
		);

		expect(await screen.findByText("Gl. 9")).toBeTruthy();
		// On its travel day the head earns the "Heute" prefix (2026-09 design, 2a).
		expect(screen.getByText(/Bevorstehende Fahrt/)).toBeTruthy();
		expect(
			screen.getByRole("heading", {
				name: "Berlin Hbf \u2192 M\u00fcnchen Hbf",
			}),
		).toBeTruthy();
		const arrival = screen.getByRole("group", {
			name: "Aktuelle DB-Ankunft in M\u00fcnchen Hbf",
		});
		expect(arrival.textContent).toContain(
			formatClock(matchedRun.stops[1].arrivalActual!),
		);
		expect(arrival.textContent).toContain("+25 min");
		// Without a transfer card the delay notice still says what happens next.
		expect(screen.getByText(/Ab \+5 min meldet sich Bahnsparer/)).toBeTruthy();
		expect(
			screen
				.getByRole("button", { name: "Schlie\u00dfen" })
				.getAttribute("aria-label"),
		).toBe("Schlie\u00dfen");
		expect(
			screen.getByRole("img", { name: /Streckenverlauf ICE 691/ }),
		).toBeTruthy();
		expect(
			screen.getByText(/Zugbindung voraussichtlich aufgehoben/),
		).toBeTruthy();
		await user.click(screen.getByRole("button", { name: "Ankunft teilen" }));
		expect(shareArrival).toHaveBeenCalledWith(
			"Berlin Hbf",
			"München Hbf",
			expect.any(String),
			"ICE 691",
		);
		expect(openShareSheet).toHaveBeenCalledOnce();

		// The reminder arms itself on the phone (store review, 2026-09-08): one
		// line of fact with a quiet "Aus", no box to tick.
		// Re-armed as the live arrival lands (same id, replaces the pending one);
		// the last schedule carries the live time and platform.
		await waitFor(() => expect(scheduleArrivalAlarm).toHaveBeenCalled());
		expect(
			screen.getByRole("button", { name: /Ausstiegserinnerung 5 Minuten vor Ankunft/ }),
		).toBeTruthy();
		expect(screen.queryByRole("checkbox", { name: /Erinnerung/ })).toBeNull();
		expect(screen.queryByText(/Mitteilungen gibt es auf Android/)).toBeNull();
		// The reminder text names the platform when DB has one (N2).
		await waitFor(() => expect(scheduleArrivalAlarm.mock.calls.at(-1)?.[2]).toBe(
			`ICE 691 kommt gegen ${formatClock(matchedRun.stops[1].arrivalActual!)} an \u00b7 Gleis 12.`,
		));
		unmount();
	});

	it("replaces one OS alarm with the chosen lead time and remembers it on reopening", async () => {
		const one = leg();
		const matched = run(one);
		resolveJourneyLive.mockResolvedValue({ delays: [{ arrivalDelayMin: 25 }], runs: [matched], hasCoachSequence: [false] });
		const props = { legs: [one], vendoApi: {} as never, api: {} as never, options: defaultFareOptions(), title: "Live-Begleitung", native: true, onClose: vi.fn() };
		const user = userEvent.setup();
		const first = render(<JourneyCompanionView {...props} />);
		await user.click(await screen.findByRole("button", { name: /Ausstiegserinnerung/ }));
		await user.click(screen.getByRole("button", { name: "10 Minuten vor Ankunft" }));
		await waitFor(() => expect(scheduleArrivalAlarm.mock.calls.at(-1)?.[3]).toEqual(new Date(Date.parse(matched.stops[1].arrivalActual!) - 10 * 60_000)));
		expect(pendingAlarms.size).toBe(1);
		first.unmount();
		const second = render(<JourneyCompanionView {...props} />);
		await screen.findByRole("button", { name: /Ausstiegserinnerung 10 Minuten vor Ankunft/ });
		expect(pendingAlarms.size).toBe(1);
		second.unmount();
	});

	it("opens only the own train without another rail request, and Back leaves the map first", async () => {
		const one = leg();
		resolveJourneyLive.mockResolvedValue({ delays: [{}], runs: [run(one)], hasCoachSequence: [false] });
		// A holder keeps the handler's type: a closure assignment to a local `let`
		// is invisible to control-flow narrowing, which would type it as never.
		const registered: { back: (() => boolean) | null } = { back: null };
		const onClose = vi.fn();
		const user = userEvent.setup();
		const view = render(<JourneyCompanionView legs={[one]} vendoApi={{} as never} api={{} as never} options={defaultFareOptions()} title="Live-Begleitung" onClose={onClose} onRegisterBack={handler => { registered.back = handler }} />);
		await user.click(await screen.findByRole("button", { name: "Meinen Zug auf der Karte ansehen" }));
		await screen.findByRole("region", { name: "Karte ICE 691" });
		expect(resolveJourneyLive).toHaveBeenCalledTimes(1);
		await user.click(screen.getByRole("button", { name: /Zur Fahrt/ }));
		await screen.findByRole("group", { name: /Aktuelle DB-Ankunft/ });
		expect(onClose).not.toHaveBeenCalled();
		await user.click(screen.getByRole("button", { name: "Meinen Zug auf der Karte ansehen" }));
		await screen.findByRole("region", { name: "Karte ICE 691" });
		expect(registered.back?.()).toBe(true);
		await waitFor(() => expect(screen.queryByRole("region", { name: "Karte ICE 691" })).toBeNull());
		expect(registered.back?.()).toBe(false);
		view.unmount();
	});

	it("shows neither a reminder line nor a platform note on the desktop", async () => {
		const one = leg();
		resolveJourneyLive.mockResolvedValue({
			delays: [{ departureDelayMin: 4, arrivalDelayMin: 25 }],
			runs: [run(one)],
			hasCoachSequence: [false],
		});
		const { unmount } = render(
			<JourneyCompanionView
				legs={[one]}
				vendoApi={{} as never}
				api={{} as never}
				options={defaultFareOptions()}
				title="Live-Begleitung"
				onClose={vi.fn()}
			/>,
		);
		expect(await screen.findByText("Gl. 9")).toBeTruthy();
		expect(screen.queryByText(/Erinnerung/)).toBeNull();
		expect(screen.getByText(/Ab \+5 min zeigt Bahnsparer/).textContent).not.toMatch(/Android/);
		expect(scheduleArrivalAlarm).not.toHaveBeenCalled();
		unmount();
	});

	/*
	 * Fahrten unmounts on every tab change and the app may restart, while the
	 * OS keeps the alarm. Reported 2026-09-05: reminder on, Suche, back to
	 * Fahrten - box off, alarm still armed.
	 */
	it("reads an armed reminder back when the screen is re-opened", async () => {
		const one = leg();
		resolveJourneyLive.mockResolvedValue({
			delays: [{ arrivalDelayMin: 4 }],
			runs: [run(one)],
			hasCoachSequence: [false],
		});
		const props = {
			legs: [one],
			vendoApi: {} as never,
			api: {} as never,
			options: defaultFareOptions(),
			title: "Live-Begleitung",
			native: true,
			onClose: vi.fn(),
		};
		const user = userEvent.setup();

		const first = render(<JourneyCompanionView {...props} />);
		await screen.findByText("Gl. 9");
		// Armed by itself on the phone.
		await waitFor(() => expect(pendingAlarms.size).toBe(1));
		first.unmount();
		// Closing the screen keeps the reminder: the traveller is on the train.
		expect(pendingAlarms.size).toBe(1);

		// Re-opened before DB answered again - the id may not depend on the run.
		resolveJourneyLive.mockReturnValue(new Promise(() => undefined));
		const second = render(<JourneyCompanionView {...props} />);
		await user.click(await screen.findByRole("button", { name: /Ausstiegserinnerung/ }));
		const off = await screen.findByRole("button", { name: "Erinnerung ausschalten" });
		// "Aus" from the re-opened screen cancels the alarm the first one armed.
		await user.click(off);
		await waitFor(() => expect(pendingAlarms.size).toBe(0));
		expect(screen.getByRole("button", { name: /Ausstiegserinnerung Aus/ })).toBeTruthy();
		second.unmount();

		// The choice is remembered: a third open does not arm it again, and
		// "An" is the way back.
		const third = render(<JourneyCompanionView {...props} />);
		await user.click(await screen.findByRole("button", { name: /Ausstiegserinnerung/ }));
		const on = await screen.findByRole("button", { name: "Erinnerung einschalten" });
		expect(pendingAlarms.size).toBe(0);
		await user.click(on);
		await waitFor(() => expect(pendingAlarms.size).toBe(1));
		third.unmount();
	});

	it("turns a delay-eaten transfer into a concrete warning and rescue action", async () => {
		const first = {
			...leg(),
			to: "Hannover Hbf",
			toExtId: "8000152",
			departure: iso(10),
			arrival: iso(30),
			samePlatformAfter: false,
		};
		const onward = {
			...leg(),
			line: "ICE 579",
			number: "579",
			from: "Hannover Hbf",
			fromExtId: "8000152",
			departure: iso(35),
			arrival: iso(80),
		};
		resolveJourneyLive.mockResolvedValue({
			delays: [{ arrivalDelayMin: 10 }, {}],
			runs: [null, null],
			hasCoachSequence: [false, false],
		});
		// The reachable train arrives AFTER the unreachable booked one - the
		// realistic missed case, which the old earlier-only filter hid entirely.
		const alternative: Connection = {
			departure: iso(42),
			arrival: iso(95),
			durationMs: 53 * 60_000,
			changes: 0,
			price: 29.99,
			legs: [
				{
					...onward,
					line: "ICE 881",
					number: "881",
					departure: iso(42),
					arrival: iso(95),
				},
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
		};
		const station = (name: string, extId: string): Station => ({
			id: `A=1@O=${name}@`,
			extId,
			name,
		});
		const onTakeAlternative = vi.fn();
		const client = {
			locations: vi.fn(async (name: string) => [
				station(name, name === "Hannover Hbf" ? "8000152" : "8000261"),
			]),
			journeysAt: vi.fn(async () => [alternative]),
		};
		const user = userEvent.setup();

		const { unmount } = render(
			<JourneyCompanionView
				legs={[first, onward]}
				vendoApi={{} as never}
				api={client as never}
				options={defaultFareOptions()}
				title="Live-Begleitung"
				onClose={vi.fn()}
				onTakeAlternative={onTakeAlternative}
			/>,
		);

		expect(await screen.findByText("Anschluss gefährdet")).toBeTruthy();
		expect(screen.getByText("Umstieg Hannover Hbf")).toBeTruthy();
		// The bounded-ticket story: the booked train's own departure, then the
		// ticket answer, both inside the transfer card (2026-08 design).
		expect(
			screen.getByText(
				/ICE 579 fährt 5 min vor deiner Ankunft ab/,
			),
		).toBeTruthy();
		expect(
			screen.getByText(
				/Zugbindung ab \+20 min voraussichtlich aufgehoben/,
			),
		).toBeTruthy();
		expect(
			screen.getByText(
				/Dein gebuchter Zug · nach aktuellem Stand nicht erreichbar/,
			),
		).toBeTruthy();
		const urgent = screen.getByRole("region", {
			name: "Aktueller Anschluss in Hannover Hbf",
		});
		const arrival = screen.getByRole("group", {
			name: "Geplante Ankunft in München Hbf",
		});
		const itinerary = document.querySelector(".jc-legs");
		expect(
			arrival.compareDocumentPosition(urgent) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			arrival.compareDocumentPosition(itinerary!) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			urgent.compareDocumentPosition(itinerary!) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(screen.getAllByText("Anschluss gefährdet")).toHaveLength(1);
		// The urgent card carries the delay, so the generic notice stays away.
		expect(screen.queryByText(/Ab \+5 min/)).toBeNull();
		await user.click(
			screen.getByRole("button", { name: "Erreichbare Weiterfahrt suchen" }),
		);
		// Reachable options read in the search list's own row (F5): the clock,
		// the delay against the BOOKED arrival where the price would stand, and
		// the same reliability figure as the search list.
		expect(
			await screen.findByText("Erreichbare Alternativen ab Hannover Hbf"),
		).toBeTruthy();
		expect(document.querySelector(".connection-clock")?.textContent).toBe(
			`${formatClock(alternative.departure)}\u2013${formatClock(alternative.arrival)}`,
		);
		expect(screen.getByText("+15 min", { selector: ".connection-price .num" })).toBeTruthy();
		expect(await screen.findByText(/\d+\s% zuverlässig/)).toBeTruthy();
		expect(screen.getByText("Direkt")).toBeTruthy();
		expect(
			screen.getByText(/Ticketgültigkeit entscheidet DB/).textContent,
		).toContain("bleibt Fahrgastrechte-Basis");
		// The destination tile now reads over the next reachable train instead of
		// the unreachable booked ICE 579 (+15 against its planned arrival).
		const live = screen.getByRole("group", {
			name: "Voraussichtliche Ankunft in München Hbf",
		});
		expect(live.textContent).toContain(formatClock(alternative.arrival));
		expect(live.textContent).toContain(
			"über die nächste erreichbare Verbindung",
		);
		expect(live.textContent).toContain("+15");
		// The tile reads the first reachable train, so its chip is pressed.
		const follow = await screen.findByRole("button", { name: "Folgt dieser" });
		expect(follow.getAttribute("aria-pressed")).toBe("true");
		await user.click(follow);
		expect(onTakeAlternative).toHaveBeenCalledWith(0, alternative);
		unmount();
	});

	it("replaces the arrival time when the destination stop is cancelled", async () => {
		const one = leg();
		const cancelledRun = run(one);
		cancelledRun.stops[1] = { ...cancelledRun.stops[1], cancelled: true };
		resolveJourneyLive.mockResolvedValue({
			delays: [{ arrivalDelayMin: 25 }],
			runs: [cancelledRun],
			hasCoachSequence: [false],
		});

		const { unmount } = render(
			<JourneyCompanionView
				legs={[one]}
				vendoApi={{} as never}
				api={{} as never}
				options={defaultFareOptions()}
				title="Live-Begleitung"
				onClose={vi.fn()}
			/>,
		);

		const arrival = await screen.findByRole("group", {
			name: "Ankunft in M\u00fcnchen Hbf entf\u00e4llt",
		});
		expect(arrival.textContent).toContain("Ankunft entf\u00e4llt");
		expect(arrival.textContent).not.toContain(
			cancelledRun.stops[1].arrivalActual!.slice(11, 16),
		);
		unmount();
	});
});

describe("an adopted alternative (F10)", () => {
	const booked = (): Leg[] => {
		const first = {
			...leg(),
			to: "Hannover Hbf",
			toExtId: "8000152",
			departure: iso(-20),
			arrival: iso(30),
		};
		const onward = {
			...leg(),
			line: "ICE 579",
			number: "579",
			from: "Hannover Hbf",
			fromExtId: "8000152",
			departure: iso(35),
			arrival: iso(80),
		};
		return [first, onward];
	};
	const adopted = (plan: Leg[]): Leg[] => [
		plan[0],
		{
			...plan[1],
			line: "ICE 881",
			number: "881",
			departure: iso(42),
			arrival: iso(95),
			fromPlatform: "8",
		},
	];
	const alternativeOf = (plan: Leg[]): Connection => ({
		departure: plan[1].departure,
		arrival: plan[1].arrival,
		durationMs: 53 * 60_000,
		changes: 0,
		price: 29.99,
		legs: [plan[1]],
		stopovers: [],
		occupancy: null,
		departureRealtime: null,
		arrivalRealtime: null,
		disruption: null,
		notices: [],
		hasPartialPrice: false,
		cancelled: false,
		runsOn: null,
	});

	// User report 2026-09-08: a train that continues on the late train's own
	// line cannot overtake it - the transfer card names the shared corridor.
	it("names an onward train that runs the same corridor as the late train", async () => {
		const plan = booked();
		const arriving = run(plan[0]);
		arriving.stops.push({
			...arriving.stops[1],
			name: "M\u00fcnchen Hbf",
			evaNr: "8000261",
			arrival: iso(90),
			arrivalActual: iso(93),
		});
		resolveJourneyLive.mockResolvedValue({
			delays: [{ arrivalDelayMin: 3 }, {}],
			runs: [arriving, run(plan[1])],
			hasCoachSequence: [false, false],
		});
		const { unmount } = render(
			<JourneyCompanionView
				legs={plan}
				vendoApi={{} as never}
				api={{} as never}
				options={defaultFareOptions()}
				title="Live-Begleitung"
				native
				onClose={vi.fn()}
			/>,
		);
		// Two short sentences (14a, 2026-09-18): which train is stuck behind, and
		// who decides whether it waits.
		const hint = await screen.findByText(/ICE 579 f\u00e4hrt hinter deinem Zug und kann nicht \u00fcberholen/);
		expect(hint.textContent).toContain("Ob er wartet, entscheidet die DB.");
		expect(hint.textContent).not.toContain("Blick aufs Gleis");
		unmount();
	});

	it("moves the arrival reminder to the new arrival and keeps the booked one as the baseline", async () => {
		resolveJourneyLive.mockResolvedValue({
			delays: [{}, {}],
			runs: [null, null],
			hasCoachSequence: [false, false],
		});
		const plan = booked();
		const rerouted = adopted(plan);
		const view = render(
			<JourneyCompanionView
				legs={plan}
				vendoApi={{} as never}
				api={{} as never}
				options={defaultFareOptions()}
				title="Live-Begleitung"
				native
				onClose={vi.fn()}
			/>,
		);
		// Armed by itself for the booked arrival (store review, 2026-09-08).
		await waitFor(() => expect(scheduleArrivalAlarm.mock.calls.at(-1)?.[3]).toEqual(
			new Date(Date.parse(plan[1].arrival) - 5 * 60_000),
		));
		const armed = scheduleArrivalAlarm.mock.calls.length;

		view.rerender(
			<JourneyCompanionView
				legs={rerouted}
				bookedLegs={plan}
				vendoApi={{} as never}
				api={{} as never}
				options={defaultFareOptions()}
				title="Live-Begleitung"
				native
				onClose={vi.fn()}
			/>,
		);

		// The reminder follows the adopted train by itself, without a re-toggle.
		await waitFor(() => expect(scheduleArrivalAlarm.mock.calls.length).toBeGreaterThan(armed));
		expect(scheduleArrivalAlarm.mock.calls.at(-1)?.[3]).toEqual(
			new Date(Date.parse(rerouted[1].arrival) - 5 * 60_000),
		);
		expect(scheduleArrivalAlarm.mock.calls.at(-1)?.[2]).toContain("ICE 881");
		expect(screen.getByRole("button", { name: /Ausstiegserinnerung 5 Minuten vor Ankunft/ })).toBeTruthy();
		// The screen says which train it follows, and what stays the baseline.
		expect(screen.getByText(/Alternative aktiv/)).toBeTruthy();
		expect(screen.getByText("Deine Fahrt folgt jetzt ICE 881")).toBeTruthy();
		const tile = screen.getByRole("group", {
			name: "Voraussichtliche Ankunft in München Hbf",
		});
		expect(tile.textContent).toContain(formatClock(rerouted[1].arrival));
		expect(tile.textContent).toContain(
			`${formatClock(plan[1].arrival)} · bleibt Grundlage für Fahrgastrechte`,
		);
		expect(tile.textContent).toContain("ab Hannover Hbf");
		view.unmount();
	});

	it("re-opens the alternatives from the BOOKED change and marks the one it follows", async () => {
		resolveJourneyLive.mockResolvedValue({
			delays: [{}, {}],
			runs: [null, null],
			hasCoachSequence: [false, false],
		});
		const plan = booked();
		const rerouted = adopted(plan);
		const station = (name: string, extId: string): Station => ({
			id: `A=1@O=${name}@`,
			extId,
			name,
		});
		const client = {
			locations: vi.fn(async (name: string) => [
				station(name, name === "Hannover Hbf" ? "8000152" : "8000261"),
			]),
			journeysAt: vi.fn(async () => [alternativeOf(rerouted), alternativeOf(plan)]),
		};
		const onTakeAlternative = vi.fn();
		const user = userEvent.setup();
		const { unmount } = render(
			<JourneyCompanionView
				legs={rerouted}
				bookedLegs={plan}
				vendoApi={{} as never}
				api={client as never}
				options={defaultFareOptions()}
				title="Live-Begleitung"
				onClose={vi.fn()}
				onTakeAlternative={onTakeAlternative}
			/>,
		);

		await user.click(
			await screen.findByRole("button", { name: "Andere Alternative wählen" }),
		);
		expect(
			await screen.findByText("Erreichbare Alternativen ab Hannover Hbf"),
		).toBeTruthy();
		// The search leaves from the booked change and excludes the BOOKED
		// onward train, so the adopted ICE 881 is listed and marked.
		expect(client.journeysAt).toHaveBeenCalledOnce();
		const chips = screen.getAllByRole("button", { name: /Folgt dieser|Dieser folgen/ });
		expect(chips.map((chip) => chip.textContent)).toEqual(["Folgt dieser"]);
		unmount();
	});
});

describe("the Wagenreihung request", () => {
	const companion = (one: Leg, sequence: WagenreihungApi["sequence"]) => (
		<JourneyCompanionView
			legs={[one]}
			vendoApi={{} as never}
			wagenreihungApi={{ sequence }}
			api={{} as never}
			options={defaultFareOptions()}
			title="Live-Begleitung"
			inline
			onClose={vi.fn()}
		/>
	);

	it("tells the traveller where their class stops and excludes closed carriages", async () => {
		const one = leg();
		resolveJourneyLive.mockResolvedValue({
			delays: [{}],
			runs: [run(one)],
			hasCoachSequence: [true],
		});
		const sequence = vi.fn<WagenreihungApi["sequence"]>(async () => ({
			platform: "8",
			plannedPlatform: "6",
			platformChanged: true,
			wagons: [
				{
					number: 1,
					sector: "G",
					start: 0,
					end: 26,
					firstClass: false,
					economyClass: true,
					kind: "carriage",
					amenities: [],
					closed: false,
				},
				{
					number: 2,
					sector: "F",
					start: 26,
					end: 52,
					firstClass: false,
					economyClass: true,
					kind: "carriage",
					amenities: ["bike"],
					closed: false,
				},
				{
					number: 3,
					sector: "E",
					start: 52,
					end: 78,
					firstClass: false,
					economyClass: true,
					kind: "carriage",
					amenities: [],
					closed: true,
				},
			],
		}));

		const { unmount } = render(companion(one, sequence));

		const advice = await screen.findByText(/Abschnitte G und F/);
		// Only facts the data has: the bicycle carriage is named, nothing else.
		expect(advice.textContent).toBe(
			"2. Klasse: Abschnitte G und F \u00b7 Fahrrad in Wagen 2",
		);
		expect(screen.getByText("Gleis 8")).toBeTruthy();
		expect(screen.getByText("(statt 6)")).toBeTruthy();
		expect(screen.getByText(/Wagen 1.*Abschnitt G/)).toBeTruthy();
		expect(screen.queryByText(/2\. Klasse:.*E/)).toBeNull();
		unmount();
	});

	it("is spent for the train the traveller is about to board", async () => {
		const one = leg();
		resolveJourneyLive.mockResolvedValue({
			delays: [{}],
			runs: [run(one)],
			hasCoachSequence: [true],
		});
		const sequence = vi.fn<WagenreihungApi["sequence"]>(async () => null);

		const { unmount } = render(companion(one, sequence));

		await waitFor(() => expect(sequence).toHaveBeenCalledOnce());
		expect(sequence.mock.calls[0][0]).toMatchObject({
			category: "ICE",
			number: "691",
			evaNumber: "8011160",
			departure: one.departure,
		});
		unmount();
	});

	it("is NOT spent when the departure board says there is no carriage order", async () => {
		// The board row carries a `wagenreihung` flag, so a train DB has no
		// sequence for must cost nothing on the third host - measured 2026-08-17,
		// only 20 of 174 rows at Berlin Hbf had one.
		const one = leg();
		resolveJourneyLive.mockResolvedValue({
			delays: [{}],
			runs: [run(one)],
			hasCoachSequence: [false],
		});
		const sequence = vi.fn<WagenreihungApi["sequence"]>(async () => null);

		const { unmount } = render(companion(one, sequence));

		await waitFor(() => expect(screen.getByText("Gl. 9")).toBeTruthy());
		expect(sequence).not.toHaveBeenCalled();
		unmount();
	});

	it("is NOT spent on a journey that is still weeks away", async () => {
		// DB publishes a carriage order close to the travel day, so this request
		// could only 404 - and the budget in bahnsparer-db-api.md is not suspended
		// because the phase happens to be "before".
		const distant = {
			...leg(),
			departure: iso(60 * 24 * 21),
			arrival: iso(60 * 24 * 21 + 70),
		};
		resolveJourneyLive.mockResolvedValue({
			delays: [{}],
			runs: [null],
			hasCoachSequence: [false],
		});
		const sequence = vi.fn<WagenreihungApi["sequence"]>(async () => null);

		const { unmount } = render(companion(distant, sequence));

		await waitFor(() =>
			expect(screen.getByText(/DB-Zeit folgt vor der Abfahrt/)).toBeTruthy(),
		);
		expect(screen.queryByText(/Noch keine Live-Daten/)).toBeNull();
		// The tile says it, so the note does not repeat it; inline, the head collapses.
		expect(screen.queryByText(/Bahnsparer zeigt hier Live-Zeiten/)).toBeNull();
		expect(screen.getByRole("button", { name: "Zuklappen" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Schlie\u00dfen" })).toBeNull();
		expect(sequence).not.toHaveBeenCalled();
		unmount();
	});

	/*
	 * Riding, DB often answers with the run - stops, platforms, the next halt -
	 * without a delay figure for the destination. The screen then has to stay
	 * consistent with what it just drew: it may not point at a departure that
	 * has happened, and it may not claim DB delivered nothing.
	 */
	it("stays honest while riding when DB answers with the run but no delay", async () => {
		const riding = { ...leg(), departure: iso(-20), arrival: iso(50) };
		const stops = run(riding).stops.map(stop => ({
			...stop,
			arrivalActual: null,
			departureActual: null,
			delayMinutes: null,
		}));
		resolveJourneyLive.mockResolvedValue({
			delays: [{}],
			runs: [{ ...run(riding), stops }],
			hasCoachSequence: [false],
		});

		const { unmount } = render(
			<JourneyCompanionView
				legs={[riding]}
				vendoApi={{} as never}
				api={{} as never}
				options={defaultFareOptions()}
				title="Berlin Hbf \u2192 M\u00fcnchen Hbf"
				onClose={vi.fn()}
			/>,
		);

		expect(await screen.findByText(/Stand \d\d:\d\d/)).toBeTruthy();
		expect(screen.queryByText(/bei DB noch keine Live-Daten/)).toBeNull();
		expect(screen.queryByText(/vor der Abfahrt/)).toBeNull();
		unmount();
	});

	it("never promises background notifications on native when notification permission is blocked", async () => {
		const one = leg();
		resolveJourneyLive.mockResolvedValue({
			delays: [{ arrivalDelayMin: 12 }],
			runs: [run(one)],
			hasCoachSequence: [false],
		});
		const delayed = render(
			<JourneyCompanionView
				legs={[one]}
				vendoApi={{} as never}
				api={{} as never}
				options={defaultFareOptions()}
				title="Live-Begleitung"
				native
				notificationsBlocked
				onClose={vi.fn()}
			/>,
		);
		expect(await screen.findByText(/Ab \+5 min zeigt Bahnsparer die \u00c4nderung hier\./)).toBeTruthy();
		expect(screen.queryByText(/meldet sich Bahnsparer von selbst/)).toBeNull();
		delayed.unmount();

		resolveJourneyLive.mockResolvedValue({
			delays: [{ arrivalDelayMin: 0 }],
			runs: [run(one)],
			hasCoachSequence: [false],
		});
		const onTime = render(
			<JourneyCompanionView
				legs={[one]}
				vendoApi={{} as never}
				api={{} as never}
				options={defaultFareOptions()}
				title="Live-Begleitung"
				native
				notificationsBlocked
				onClose={vi.fn()}
			/>,
		);
		expect(await screen.findByText(/Bahnsparer zeigt hier Live-Zeiten, sobald DB sie liefert\./)).toBeTruthy();
		expect(screen.queryByText(/auch im Hintergrund/)).toBeNull();
		onTime.unmount();
	});
});

describe("the planning hint in the arrival tile", () => {
	it("keeps the trend behind a tap and stays plain text without one", async () => {
		const user = userEvent.setup();
		const withTrend = render(
			<PlanHint hint={{ clock: "14:30", reason: "In Fulda schon +23 min", trend: "In den letzten 3 Halten +16 min verloren" }} />,
		);
		expect(screen.getByText("Plane lieber mit").closest("strong")?.textContent).toBe("Plane lieber mit 14:30");
		const toggle = screen.getByRole("button", { name: "In Fulda schon +23 min" });
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByText(/letzten 3 Halten/)).toBeNull();
		await user.click(toggle);
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByText("In den letzten 3 Halten +16 min verloren")).toBeTruthy();
		withTrend.unmount();

		const plain = render(<PlanHint hint={{ clock: "14:30", reason: "ICE 600 kam bisher meist sp\u00e4ter an", trend: null }} />);
		expect(screen.queryByRole("button")).toBeNull();
		expect(screen.getByText("ICE 600 kam bisher meist sp\u00e4ter an")).toBeTruthy();
		plain.unmount();
	});
});
