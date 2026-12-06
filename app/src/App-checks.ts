import type { RunReport } from './components/WatchList.js'
import { countLabel } from './App-status.js'
import { formatEuro } from './lib/filters.js'
import type { BackgroundRunSummary } from './lib/storage.js'

export const PRICE_CHECK_FAILED = 'Die Preispr\u00fcfung ist fehlgeschlagen. Die Bahn ist m\u00f6glicherweise gerade nicht erreichbar.'
const NO_ANSWER = 'Pr\u00fcfung ohne Antwort; Preise neu geladen.'
const NO_ACTIVE_ALERT = 'Kein aktiver Preisalarm vorhanden.'

/** What one manual price check tells the traveller: an error line or a status line. */
export interface CheckOutcome {
	kind: 'error' | 'status'
	text: string
}

const newAlertsStatus = (count: number): string =>
	count > 0 ? `${countLabel(count, 'neue Meldung', 'neue Meldungen')}.` : 'Aktuell nichts Neues.'

/** What the settings test run reports once the runner answered, or did not. */
export const backgroundTestReport = (summary: BackgroundRunSummary | null): RunReport => {
	if (!summary) {
		// A foreground dispatch is documented as possibly never resolving.
		// The run itself carried on, so the honest answer names what was
		// reloaded rather than claiming a count nobody measured.
		return { kind: 'warn', text: NO_ANSWER }
	}
	if (summary.failed) {
		return { kind: 'warn', text: PRICE_CHECK_FAILED }
	}
	if (summary.skipped === 'empty') {
		return { kind: 'warn', text: NO_ACTIVE_ALERT }
	}
	const found = summary.low === null ? '' : ` G\u00fcnstigster Preis: ${formatEuro(summary.low)} \u20ac.`
	const checked = `${countLabel(summary.watches, 'Preisalarm', 'Preisalarme')} gepr\u00fcft`
	const outcome = summary.alerts > 0
		? `${countLabel(summary.alerts, 'Benachrichtigung', 'Benachrichtigungen')} gesendet`
		: 'nichts Neues'
	return { kind: 'ok', text: `${checked}, ${outcome}.${found}` }
}

/** A manual check that the native runner carried out. */
export const backgroundCheckOutcome = (summary: BackgroundRunSummary | null): CheckOutcome => {
	if (!summary) {
		return { kind: 'error', text: NO_ANSWER }
	}
	if (summary.failed) {
		return { kind: 'error', text: PRICE_CHECK_FAILED }
	}
	if (summary.skipped === 'empty') {
		return { kind: 'status', text: NO_ACTIVE_ALERT }
	}
	return { kind: 'status', text: newAlertsStatus(summary.alerts) }
}

/** A manual check that this WebView carried out itself. */
export const foregroundCheckOutcome = (failedDays: number, checkedDays: number, alerts: number): CheckOutcome => {
	if (failedDays > 0) {
		return { kind: 'error', text: PRICE_CHECK_FAILED }
	}
	if (checkedDays === 0) {
		return { kind: 'status', text: NO_ACTIVE_ALERT }
	}
	return { kind: 'status', text: newAlertsStatus(alerts) }
}
