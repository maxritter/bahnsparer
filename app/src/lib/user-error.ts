const RETRY = 'Die Daten konnten nicht geladen werden. Pr\u00fcfe deine Verbindung und versuche es erneut.'

/** A short user-facing message that never exposes transport or response details. */
export const userErrorMessage = (error: unknown): string => (
	error instanceof Error && error.name === 'BlockedError'
		// The edge does not reveal whether the remaining verdict belongs to the
		// network, client fingerprint or time, so the recovery stays cause-neutral.
		? 'Die Datenquelle lehnt den Datenabruf ab. Versuche es sp\u00e4ter oder \u00fcber ein anderes Netzwerk erneut.'
		: RETRY
)
