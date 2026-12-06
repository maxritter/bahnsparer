import { InfoIcon } from './components/Icons.js'

/** The polite status line and the alert line under a tab's content. */
export const StatusLines = ({ status, error }: { status: string | null, error: string | null }) => (
	<>
		{status && <p className="summary-line" aria-live="polite">{status}</p>}
		{error && <p className="error" role="alert">{error}</p>}
	</>
)

/** Days restored from the stored summary keep their unfiltered price; this says how many. */
export const UnfilteredDaysNotice = ({ count }: { count: number }) => {
	const days = count === 1 ? 'Tag stammt' : 'Tage stammen'
	const show = count === 1 ? 'zeigt' : 'zeigen'
	return (
		<p className="notice">
			<InfoIcon /> {count} {days} aus
			dem Zwischenspeicher und {show} den
			ungefilterten Preis. Tippe oben auf {'\u201e'}1 Suche{'\u201c'} und starte
			die Suche neu, um den Filter auch darauf anzuwenden.
		</p>
	)
}
