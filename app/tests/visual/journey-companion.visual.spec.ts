import { expect, test } from "@playwright/test";
import {
	expectNoHorizontalOverflow,
	expectSafeScreenshot,
} from "./layout-guard.js";

test.beforeEach(async ({}, testInfo) => {
	testInfo.snapshotSuffix = process.platform === "linux" ? "-linux" : "";
});

/*
 * The live companion mid-ride (2026-08 design): the arrival leads, followed by
 * the next stop and urgent transfer, then the legs, carriage order,
 * active train, the transfer, the arrival reminder and the share action. The
 * fixture freezes the clock, so the times and the "riding" phase are stable.
 */
test("the live companion leads with the destination and shows the carriage order", async ({
	page,
}, testInfo) => {
	const dark = testInfo.project.name.includes("dark");
	const largeText = testInfo.project.name.includes("large-text");
	await page.goto(
		`http://127.0.0.1:${process.env.BAHNSPARER_VISUAL_PORT ?? 49173}/tests/visual/journey-companion.html?theme=${dark ? "dark" : "light"}&largeText=${largeText}`,
	);
	await expect(page.locator("html")).toHaveAttribute(
		"data-theme",
		dark ? "dark" : "light",
	);
	if (largeText) {
		await expect(page.locator("html")).toHaveCSS("--native-text-size", "32px");
	}

	await expect(page.getByText("Nächster Halt")).toBeVisible();
	const arrival = page.getByRole("group", {
		name: "Aktuelle DB-Ankunft in München Hbf",
	});
	await expect(arrival).toBeVisible();
	// The next stop is a row inside the Live-Stand tile (2026-08 design).
	await expect(arrival.getByText(/Nürnberg Hbf/)).toBeVisible();
	await expect(arrival.getByText("13:55", { exact: true })).toBeVisible();
	await expect(arrival.getByText(/^Plane lieber mit \d{2}:\d{2}$/)).toBeVisible();
	await expect(page.getByText("Wagenreihung und Platz")).toBeVisible({ timeout: 15_000 });
	await page.getByText("Wagenreihung und Platz").click();
	// The platform change and the delay both carry through from the live run.
	await expect(page.getByText("Gl. 9").first()).toBeVisible();
	await expect(page.getByText(/2\. Klasse:/)).toBeVisible();
	await page.getByText("Wagenreihung und Platz").click();
	const urgent = page.getByRole("region", { name: /Aktueller Anschluss/ });
	await expect(urgent).toBeVisible();
	await expect(
		urgent.getByRole("button", { name: "Frühere Alternative prüfen" }),
	).toBeVisible();
	// The evidence reads inline behind the action now (2026-08 design).
	// The same "N von 10" share as the search's transfer box (14a, 2026-09-18).
	await expect(urgent.getByText(/von 10 Fahrten verpass/)).toBeVisible();
	await expect(page.getByText(/^Knapp · \d+ min$/)).toHaveCount(1);
	await expect(page.getByText(/Strecken\u00ad?verlauf anzeigen/)).toBeVisible();
	await expect(page.locator(".route-map")).toBeHidden();
	const liveNote = page.locator(".jc-note");
	await expect(liveNote).toBeVisible();
	await expect(liveNote).toHaveCSS(
		"font-size",
		await page
			.locator(".journey-live-label")
			.evaluate((element) => getComputedStyle(element).fontSize),
	);
	expect(
		await page.locator(".jc").evaluate((element) => {
			const arrival = element.querySelector(".jc-arrival");
			const stress = element.querySelector(".jc-urgent-transfer");
			const legs = element.querySelector(".jc-legs");
			// One Live-Stand tile: the next stop is a row INSIDE the arrival tile
			// (2026-08 design), then the urgent transfer, then the trains.
			return Boolean(
				arrival &&
				stress &&
				legs &&
				/Nächster Halt/.test(arrival.textContent ?? "") &&
				arrival.compareDocumentPosition(stress) &
					Node.DOCUMENT_POSITION_FOLLOWING &&
				stress.compareDocumentPosition(legs) & Node.DOCUMENT_POSITION_FOLLOWING,
			);
		}),
	).toBe(true);
	await page.getByText(/Strecken\u00ad?verlauf anzeigen/).click();
	await expect(page.locator(".route-map")).toBeVisible();
	await page.getByText(/Strecken\u00ad?verlauf ausblenden/).click();
	await page.evaluate(() => window.scrollTo(0, 0));
	// No arrival reminder here: local notifications are mobile-only, so the
	// web-rendered fixture legitimately hides the toggle.

	await expectNoHorizontalOverflow(page, "Live-Begleitung");
	await expectSafeScreenshot(page, "fahrt-live-begleitung.png");
	if (testInfo.project.name === "tablet-light") {
		await page.setViewportSize({ width: 960, height: 720 });
		await expectSafeScreenshot(page, "fahrt-live-begleitung-desktop.png");
	}
});

/*
 * The disruption case (2026-08 design): the booked onward train leaves before
 * the traveller arrives, the transfer tile tells the bounded-ticket story, and
 * after the search the destination tile reads over the next REACHABLE train
 * instead of the unreachable booked one. Each option carries the same
 * reliability score as the search list.
 */
test("a missed transfer reads the arrival over the next reachable train", async ({
	page,
}, testInfo) => {
	const dark = testInfo.project.name.includes("dark");
	const largeText = testInfo.project.name.includes("large-text");
	await page.goto(
		`http://127.0.0.1:${process.env.BAHNSPARER_VISUAL_PORT ?? 49173}/tests/visual/journey-companion.html?theme=${dark ? "dark" : "light"}&largeText=${largeText}&missed=true`,
	);

	const urgent = page.getByRole("region", {
		name: "Aktueller Anschluss in Nürnberg Hbf",
	});
	await expect(urgent.getByText("Anschluss gefährdet")).toBeVisible();
	await expect(
		urgent.getByText(
			/ICE 1601 fährt \d+ min vor deiner Ankunft ab/,
		),
	).toBeVisible();
	await expect(
		urgent.getByText(
			/Zugbindung ab \+20 min voraussichtlich aufgehoben/,
		),
	).toBeVisible();
	// The unreachable booked train is marked in the train list, one
	// disclosure down; opened for the check, closed again for the frame.
	await page.getByText("Alle Züge und Gleise").click();
	await expect(
		page.getByText(
			"Dein gebuchter Zug · nach aktuellem Stand nicht erreichbar.",
		),
	).toBeVisible();
	await page.getByText("Alle Züge und Gleise").click();
	await urgent
		.getByRole("button", { name: "Erreichbare Weiterfahrt suchen" })
		.click();
	// The alternatives use the search list's own row (F5): clock, duration,
	// the delay against the BOOKED arrival where the price would stand.
	const alternatives = page.getByRole("region", {
		name: "Erreichbare Alternativen ab Nürnberg Hbf",
	});
	await expect(alternatives.getByText("13:15–14:26")).toBeVisible();
	await expect(alternatives.getByText("+39 min", { exact: true })).toBeVisible();
	await expect(alternatives.getByText("13:21–14:47")).toBeVisible();
	await expect(alternatives.getByText("Umstieg 9 min")).toBeVisible();
	await expect(alternatives.getByText(/\d+\s% zuverlässig/).first()).toBeVisible();
	await expect(alternatives.getByRole("button", { name: "Folgt dieser" })).toHaveAttribute("aria-pressed", "true");
	await expect(alternatives.getByRole("button", { name: "Dieser folgen" })).toBeVisible();
	await expect(alternatives.getByText(/gebuchte Ankunft 13:47 bleibt Fahrgastrechte-Basis/)).toBeVisible();
	// The destination tile strikes the unreachable 13:47 and reads 14:26.
	const arrival = page.getByRole("group", {
		name: "Voraussichtliche Ankunft in München Hbf",
	});
	await expect(arrival.locator("s")).toHaveText("13:47");
	await expect(arrival.getByText("14:26", { exact: true })).toBeVisible();
	await expect(arrival.getByText(/Anschluss in Nürnberg Hbf/)).toBeVisible();
	await expect(
		arrival.getByText(/über die nächste erreichbare Verbindung/),
	).toBeVisible();
	// The planning hint belongs to the booked train's DB time, so it goes quiet.
	await expect(arrival.getByText(/Plane lieber mit/)).toHaveCount(0);

	await expectNoHorizontalOverflow(page, "Anschluss verpasst");
	await page.evaluate(() => window.scrollTo(0, 0));
	await expectSafeScreenshot(page, "fahrt-anschluss-verpasst.png");
});

/*
 * Commuter design 1 (2026-12-06): the late train is an RE on the
 * Deutschlandticket, so the ICE Sparpreis stays bound to the missed train
 * (bahn.de FAQ "deutschlandticket-kombi-fv-dt"). No "aufgehoben" anywhere;
 * the list and the tile say the next ICE needs a new ticket.
 */
test("a missed change after a Deutschlandticket feeder keeps the Sparpreis bound", async ({
	page,
}, testInfo) => {
	const dark = testInfo.project.name.includes("dark");
	const largeText = testInfo.project.name.includes("large-text");
	await page.goto(
		`http://127.0.0.1:${process.env.BAHNSPARER_VISUAL_PORT ?? 49173}/tests/visual/journey-companion.html?theme=${dark ? "dark" : "light"}&largeText=${largeText}&missed=true&feeder=re&dticket=true`,
	);
	const urgent = page.getByRole("region", {
		name: "Aktueller Anschluss in Nürnberg Hbf",
	});
	await expect(urgent.getByText("Anschluss gefährdet")).toBeVisible();
	await expect(urgent.locator(".jc-transfer-binding")).toHaveText(
		"Sparpreis bleibt an ICE 1601 gebunden. Der RE 4 zählt zum Deutschlandticket, nicht zu deinem ICE-Ticket. Für einen späteren ICE brauchst du ein neues Ticket; ein Flexpreis gilt weiter.",
	);
	await urgent
		.getByRole("button", { name: "Erreichbare Weiterfahrt suchen" })
		.click();
	const alternatives = page.getByRole("region", {
		name: "Erreichbare Alternativen ab Nürnberg Hbf",
	});
	await expect(
		alternatives.getByText("Fernzüge mit Sparpreis nur mit neuem Ticket · Nahverkehr mit Deutschlandticket"),
	).toBeVisible();
	const arrival = page.getByRole("group", {
		name: "Voraussichtliche Ankunft in München Hbf",
	});
	await expect(arrival.getByText(/nächste Verbindung braucht ein neues Ticket/)).toBeVisible();
	await expect(page.getByText(/aufgehoben/)).toHaveCount(0);
	await expectNoHorizontalOverflow(page, "Anschluss verpasst mit Deutschlandticket");
	await page.evaluate(() => window.scrollTo(0, 0));
	await expectSafeScreenshot(page, "fahrt-anschluss-verpasst-dticket.png");
});

test("a cancelled destination replaces the arrival clock", async ({
	page,
}, testInfo) => {
	const dark = testInfo.project.name.includes("dark");
	const largeText = testInfo.project.name.includes("large-text");
	await page.goto(
		`http://127.0.0.1:${process.env.BAHNSPARER_VISUAL_PORT ?? 49173}/tests/visual/journey-companion.html?theme=${dark ? "dark" : "light"}&largeText=${largeText}&cancelled=true`,
	);

	const arrival = page.getByRole("group", {
		name: "Ankunft in München Hbf entfällt",
	});
	await expect(
		arrival.getByText("Ankunft entfällt", { exact: true }),
	).toBeVisible();
	await expect(arrival.getByText("13:55", { exact: true })).toHaveCount(0);
	await expect(page.getByText("ICE 1601 fällt zwischen Nürnberg Hbf und München Hbf aus.")).toBeVisible();
	await expect(page.getByRole("button", { name: "Erreichbare Alternative suchen" })).toBeVisible();
	await expectNoHorizontalOverflow(page, "Ausgefallene Zielankunft");
	await arrival.scrollIntoViewIfNeeded();
	await expectSafeScreenshot(page, "fahrt-zielausfall.png");
});

/*
 * F4 (2026-08 design): the delayed train strikes the booked time inside the
 * navy tile, the model window stays a planning row, the tight change wears
 * the ink chip with its one action, and the app says it will speak up itself.
 */
test("a delayed train strikes the booked time and marks the tight change", async ({
	page,
}, testInfo) => {
	const dark = testInfo.project.name.includes("dark");
	const largeText = testInfo.project.name.includes("large-text");
	await page.goto(
		`http://127.0.0.1:${process.env.BAHNSPARER_VISUAL_PORT ?? 49173}/tests/visual/journey-companion.html?theme=${dark ? "dark" : "light"}&largeText=${largeText}&delayed=true`,
	);

	const arrival = page.getByRole("group", {
		name: "Aktuelle DB-Ankunft in München Hbf",
	});
	await expect(arrival.locator("s")).toHaveText("13:47");
	await expect(arrival.getByText("13:55", { exact: true })).toBeVisible();
	await expect(arrival.getByText("+8 min", { exact: true })).toBeVisible();
	await expect(arrival.getByText(/^Plane lieber mit \d{2}:\d{2}$/)).toBeVisible();
	const urgent = page.getByRole("region", {
		name: "Aktueller Anschluss in Nürnberg Hbf",
	});
	await expect(urgent.getByText("Umstieg Nürnberg Hbf")).toBeVisible();
	await expect(urgent.getByText(/Knapp · 5 min/)).toBeVisible();
	// Times and platforms only: beside a measured share the tier phrase said
	// the same thing a second time (14a, 2026-09-18).
	await expect(urgent.getByText(/an 12:42 \(\+7\) Gl\. 9 · ab 12:47 Gl\. 8/)).toBeVisible();
	await expect(urgent.getByText(/wird oft knapp/)).toHaveCount(0);
	await expect(
		urgent.getByRole("button", { name: "Frühere Alternative prüfen" }),
	).toBeVisible();
	await expect(
		page.getByText(/Ab \+5 min meldet sich Bahnsparer von selbst/),
	).toHaveCount(0);
	// The reminder is one line that armed itself (store review, 2026-09-08),
	// and the RE-behind-the-ICE dependency is named on the tight transfer.
	await expect(page.getByRole("button", { name: /Ausstiegserinnerung 5 Minuten vor Ankunft/ })).toBeVisible();

	await expectNoHorizontalOverflow(page, "Verspätet");
	await page.evaluate(() => window.scrollTo(0, 0));
	await expectSafeScreenshot(page, "fahrt-verspaetet.png");
});

/*
 * F10: after adopting the reachable train the whole companion follows it -
 * the tile reads the new arrival, the booked one stays as the Fahrgastrechte
 * baseline, the reminder says which time it now means, and the original
 * change can be re-opened for another pick.
 */
test("an adopted alternative keeps the booked arrival as the baseline", async ({
	page,
}, testInfo) => {
	const dark = testInfo.project.name.includes("dark");
	const largeText = testInfo.project.name.includes("large-text");
	await page.goto(
		`http://127.0.0.1:${process.env.BAHNSPARER_VISUAL_PORT ?? 49173}/tests/visual/journey-companion.html?theme=${dark ? "dark" : "light"}&largeText=${largeText}&adopted=true`,
	);

	await expect(page.getByText(/Alternative aktiv/)).toBeVisible();
	await expect(page.getByText(/jetzt über/)).toContainText("ICE 703 → ICE 605");
	const arrival = page.getByRole("group", {
		name: "Voraussichtliche Ankunft in München Hbf",
	});
	await expect(arrival.getByText("14:26", { exact: true })).toBeVisible();
	await expect(arrival.getByText(/ICE 605 · nach aktuellem Stand pünktlich/)).toBeVisible();
	await expect(arrival.getByText("Gebuchte Ankunft")).toBeVisible();
	await expect(arrival.getByText(/13:47/)).toBeVisible();
	await expect(arrival.getByText(/bleibt Grundlage für Fahrgastrechte/)).toBeVisible();
	await expect(page.getByText("Deine Fahrt folgt jetzt ICE 605")).toBeVisible();
	await expect(page.getByRole("button", { name: /Ausstiegserinnerung 5 Minuten vor Ankunft/ })).toBeVisible();
	await expectNoHorizontalOverflow(page, "Alternative übernommen");
	await page.evaluate(() => window.scrollTo(0, 0));
	await expectSafeScreenshot(page, "fahrt-alternative-aktiv.png");

	await page.getByRole("button", { name: "Andere Alternative wählen" }).click();
	await expect(page.getByText("Erreichbare Alternativen ab Nürnberg Hbf")).toBeVisible();
	await expect(page.getByRole("button", { name: "Folgt dieser" })).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByRole("button", { name: "Dieser folgen" })).toBeVisible();
	await expectNoHorizontalOverflow(page, "Alternativen erneut");
});

// The basemap is deterministic; our actual route, controls and labels render
// through the real lazy library and worker. Live tiles get a separate smoke.
test('the own train map keeps readable facts on phone and tablet', async ({ page }, testInfo) => {
	const { mockTrainBasemap } = await import('./train-map-fixture.js')
	await mockTrainBasemap(page)
	const dark = testInfo.project.name.includes('dark')
	const largeText = testInfo.project.name.includes('large-text')
	await page.goto(`http://127.0.0.1:${process.env.BAHNSPARER_VISUAL_PORT ?? 49173}/tests/visual/journey-companion.html?theme=${dark ? 'dark' : 'light'}&largeText=${largeText}`)
	await page.getByRole('button', { name: 'Meinen Zug auf der Karte ansehen' }).click()
	await expect(page.locator('.train-map-canvas')).toHaveAttribute('data-map-status', 'ready')
	await page.evaluate(() => window.scrollTo(0, 0))
	await expect(page.getByRole('region', { name: 'Karte ICE 703' })).toBeVisible()
	const viewport = await page.locator('.train-map-ground').boundingBox()
	expect(viewport?.height).toBeGreaterThan(250)
	await expectSafeScreenshot(page, 'fahrt-eigene-zugkarte.png')
})

test('arrival reminder settings remain reachable at large text', async ({ page }, testInfo) => {
	const dark = testInfo.project.name.includes('dark')
	const largeText = testInfo.project.name.includes('large-text')
	await page.goto(`http://127.0.0.1:${process.env.BAHNSPARER_VISUAL_PORT ?? 49173}/tests/visual/journey-companion.html?theme=${dark ? 'dark' : 'light'}&largeText=${largeText}`)
	await page.getByRole('button', { name: /Ausstiegserinnerung/ }).click()
	const dialog = page.getByRole('dialog', { name: 'Erinnerung vor Ankunft' })
	await expect(dialog).toBeVisible()
	await dialog.getByRole('button', { name: '10 Minuten vor Ankunft' }).click()
	await expect(dialog.getByRole('button', { name: '10 Minuten vor Ankunft' })).toHaveAttribute('aria-pressed', 'true')
	// The sheet controls are the subject; the dimmed document stays at its origin.
	await page.evaluate(() => window.scrollTo(0, 0))
	await expectSafeScreenshot(page, 'fahrt-erinnerung-einstellungen.png')
	if (largeText) {
		const last = dialog.getByRole('button', { name: 'Erinnerung ausschalten' })
		await last.scrollIntoViewIfNeeded()
		// Keep the document at its screenshot origin; only the sheet body scrolls.
		await page.evaluate(() => window.scrollTo(0, 0))
		await expect(last).toBeVisible()
		const clearance = await last.evaluate(element => {
			const body = element.closest('.sheet-body')!
			return body.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom
		})
		expect(clearance).toBeGreaterThanOrEqual(32)
		await expectSafeScreenshot(page, 'fahrt-erinnerung-einstellungen-ende.png')
	}
	await dialog.getByRole('button', { name: 'Fertig' }).click()
	await expect(page.getByRole('button', { name: /Ausstiegserinnerung 10 Minuten vor Ankunft/ })).toBeVisible()
})
