export const FEEDBACK_TO = 'mail@maxritter.net'

const bounded = (value: string, max = 160): string =>
	value.replaceAll(/[\r\n]+/g, ' ').trim().slice(0, max) || 'unbekannt'

export interface FeedbackEnvironment {
	version: string | null
	distribution?: string | null
	userAgent: string | null
}

/** Build a reviewable local mail draft; this function never sends anything. */
export const buildFeedbackHref = (environment: FeedbackEnvironment): string => {
	const body = [
		'Was m\u00f6chtest du mitteilen?',
		'',
		'',
		'---',
		'Automatisch aus Bahnsparer',
		`Version: ${bounded(environment.version ?? 'unbekannt', 80)}`,
		`Kanal: ${bounded(environment.distribution ?? 'unbekannt', 40)}`,
		`System: ${bounded(environment.userAgent ?? 'unbekannt', 240)}`,
	].join('\n')
	return `mailto:${FEEDBACK_TO}?subject=${encodeURIComponent('Bahnsparer Feedback')}` +
		`&body=${encodeURIComponent(body)}`
}
