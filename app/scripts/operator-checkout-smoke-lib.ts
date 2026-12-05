export const OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS = [
	'mav', 'cd', 'european-sleeper', 'snalltaget', 'pkp',
] as const

/** Providers currently offered in the app and therefore required to pass 5/5. */
export const ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS = [
	'mav', 'cd', 'european-sleeper', 'snalltaget', 'pkp',
] as const

export type OperatorCheckoutSmokeProviderId =
	typeof OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS[number]

export type CheckoutSmokeProviderId = OperatorCheckoutSmokeProviderId |
	'cd-reservation' | 'mav-reservation' | 'oebb-reservation'

export type OperatorCheckoutReadyState =
	'login-fare' | 'journey' |
	'fare-selection' | 'journey-fare' | 'seat-selection' | 'reservation'

export interface OperatorCheckoutSmokeProviderResult {
	providerId: OperatorCheckoutSmokeProviderId
	providerName: string
	corridor: string
	isoDay: string
	discoveredTrips: number
	selectedTrip: {
		completePrice: boolean
		priceCurrency: string
		exactFareHandoff: boolean
	}
	checkout: {
		result: 'ready' | 'error'
		oneUseHandoffConsumed: boolean
		fareBoundReady: boolean
		readyState: OperatorCheckoutReadyState | null
		officialOriginBound: boolean
		visibleAfterShow: boolean
		openedWebViews: number
		shownWebViews: number
		closedWebViews: number
		activeAfterClose: number
		networkRequests: number
		cartOrderPaymentRequests: number
	}
	error: string | null
}

export interface OperatorCheckoutSmokeArtifact {
	schemaVersion: 1
	benchmark: 'operator-checkout-smoke'
	collectedAt: string
	completed: boolean
	safety: {
		purchaseActions: number
		cartOrderPaymentRequests: number
		checkoutUrlsStored: number
		checkoutTokensStored: number
	}
	summary: {
		providers: number
		ready: number
		failed: number
		openedWebViews: number
		shownWebViews: number
		closedWebViews: number
	}
	providers: OperatorCheckoutSmokeProviderResult[]
}

export interface OperatorCheckoutSmokeBlockedArtifact {
	schemaVersion: 1
	benchmark: 'operator-checkout-smoke'
	collectedAt: string
	completed: false
	safety: OperatorCheckoutSmokeArtifact['safety']
	summary: {
		providers: number
		ready: number
		blocked: number
	}
	providers: OperatorCheckoutSmokeProviderResult[]
	blockers: Array<{
		providerId: OperatorCheckoutSmokeProviderId
		stage: 'discovery-or-checkout'
		error: string
	}>
}

const READY_STATES: Readonly<Record<OperatorCheckoutSmokeProviderId, OperatorCheckoutReadyState>> = {
	mav: 'login-fare',
	cd: 'journey',
	'european-sleeper': 'fare-selection',
	snalltaget: 'journey-fare',
	pkp: 'seat-selection',
}

const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

const validInstant = (value: string): boolean =>
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && Number.isFinite(Date.parse(value))

const cleanArtifactText = (value: unknown): boolean => {
	const source = JSON.stringify(value)
	return !/(?:https?:\/\/|bahnsparer:|handoff.?token|session.?id|cookie|authorization|access.?token)/i
		.test(source)
}

/** Derive aggregate checkout counts from provider observations. */
export const summarizeOperatorCheckoutSmoke = (
	providers: readonly OperatorCheckoutSmokeProviderResult[],
): OperatorCheckoutSmokeArtifact['summary'] => ({
	providers: providers.length,
	ready: providers.filter(provider => provider.checkout.result === 'ready').length,
	failed: providers.filter(provider => provider.checkout.result === 'error').length,
	openedWebViews: providers.reduce((sum, provider) => sum + provider.checkout.openedWebViews, 0),
	shownWebViews: providers.reduce((sum, provider) => sum + provider.checkout.shownWebViews, 0),
	closedWebViews: providers.reduce((sum, provider) => sum + provider.checkout.closedWebViews, 0),
})

const assertProviderResult = (provider: OperatorCheckoutSmokeProviderResult): void => {
	if (!OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS.includes(provider.providerId) ||
		!provider.providerName || !provider.corridor || !/^\d{4}-\d{2}-\d{2}$/.test(provider.isoDay) ||
		!Number.isSafeInteger(provider.discoveredTrips) || provider.discoveredTrips < 1 ||
		provider.selectedTrip.completePrice !== true || provider.selectedTrip.exactFareHandoff !== true ||
		!/^\p{Lu}{3}$/u.test(provider.selectedTrip.priceCurrency) ||
		!['ready', 'error'].includes(provider.checkout.result) ||
		![provider.checkout.openedWebViews, provider.checkout.shownWebViews,
			provider.checkout.closedWebViews, provider.checkout.activeAfterClose,
			provider.checkout.networkRequests, provider.checkout.cartOrderPaymentRequests]
			.every(value => Number.isSafeInteger(value) && value >= 0)) {
		throw new Error('Invalid checkout provider observation')
	}
	if (provider.checkout.cartOrderPaymentRequests !== 0) {
		throw new Error('Checkout smoke made a purchase-side request')
	}
	if (provider.checkout.result === 'ready') {
		if (provider.error !== null || provider.checkout.oneUseHandoffConsumed !== true ||
			provider.checkout.fareBoundReady !== true ||
			provider.checkout.readyState !== READY_STATES[provider.providerId] ||
			provider.checkout.officialOriginBound !== true || provider.checkout.visibleAfterShow !== true ||
			provider.checkout.openedWebViews !== 1 || provider.checkout.shownWebViews !== 1 ||
			provider.checkout.closedWebViews !== 1 || provider.checkout.activeAfterClose !== 0) {
			throw new Error('Ready checkout was not shown and closed exactly once')
		}
		return
	}
	if (!provider.error || provider.checkout.fareBoundReady || provider.checkout.readyState !== null) {
		throw new Error('Invalid failed checkout observation')
	}
}

/** Reject incomplete, unsafe or secret-bearing checkout-smoke artifacts. */
export function assertOperatorCheckoutSmokeArtifact (
	value: unknown,
): asserts value is OperatorCheckoutSmokeArtifact {
	const root = objectValue(value)
	if (!root || root.schemaVersion !== 1 || root.benchmark !== 'operator-checkout-smoke' ||
		typeof root.collectedAt !== 'string' || !validInstant(root.collectedAt) ||
		root.completed !== true || !Array.isArray(root.providers)) {
		throw new Error('Invalid operator checkout smoke artifact')
	}
	const artifact = value as OperatorCheckoutSmokeArtifact
	if (artifact.providers.length !== ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS.length ||
		new Set(artifact.providers.map(provider => provider.providerId)).size !== artifact.providers.length ||
		ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS.some(id =>
			!artifact.providers.some(provider => provider.providerId === id))) {
		throw new Error('Checkout artifact does not contain every active provider')
	}
	for (const provider of artifact.providers) assertProviderResult(provider)
	if (artifact.safety?.purchaseActions !== 0 || artifact.safety.cartOrderPaymentRequests !== 0 ||
		artifact.safety.checkoutUrlsStored !== 0 || artifact.safety.checkoutTokensStored !== 0) {
		throw new Error('Checkout artifact violates the read-only boundary')
	}
	const summary = summarizeOperatorCheckoutSmoke(artifact.providers)
	if (JSON.stringify(summary) !== JSON.stringify(artifact.summary)) {
		throw new Error('Checkout artifact summary does not match providers')
	}
	if (!cleanArtifactText(artifact)) throw new Error('Checkout artifact contains a URL or secret')
}

/** Validate an honest partial run without weakening the active-provider 5/5 validator. */
export function assertOperatorCheckoutSmokeBlockedArtifact (
	value: unknown,
): asserts value is OperatorCheckoutSmokeBlockedArtifact {
	const root = objectValue(value)
	if (!root || root.schemaVersion !== 1 || root.benchmark !== 'operator-checkout-smoke' ||
		typeof root.collectedAt !== 'string' || !validInstant(root.collectedAt) ||
		root.completed !== false || !Array.isArray(root.providers) || !Array.isArray(root.blockers)) {
		throw new Error('Invalid blocked operator checkout smoke artifact')
	}
	const artifact = value as OperatorCheckoutSmokeBlockedArtifact
	if (artifact.providers.length < 1 || artifact.blockers.length < 1 ||
		artifact.providers.some(provider => provider.checkout.result !== 'ready') ||
		new Set(artifact.providers.map(provider => provider.providerId)).size !== artifact.providers.length ||
		new Set(artifact.blockers.map(blocker => blocker.providerId)).size !== artifact.blockers.length ||
		artifact.blockers.some(blocker =>
			!OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS.includes(blocker.providerId) ||
			blocker.stage !== 'discovery-or-checkout' || !blocker.error.trim() ||
			artifact.providers.some(provider => provider.providerId === blocker.providerId)) ||
		artifact.providers.length + artifact.blockers.length !==
			ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS.length ||
		ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS.some(providerId =>
			!artifact.providers.some(provider => provider.providerId === providerId) &&
			!artifact.blockers.some(blocker => blocker.providerId === providerId))) {
		throw new Error('Blocked checkout artifact does not partition every active provider')
	}
	for (const provider of artifact.providers) assertProviderResult(provider)
	if (artifact.safety?.purchaseActions !== 0 || artifact.safety.cartOrderPaymentRequests !== 0 ||
		artifact.safety.checkoutUrlsStored !== 0 || artifact.safety.checkoutTokensStored !== 0) {
		throw new Error('Blocked checkout artifact violates the read-only boundary')
	}
	if (artifact.summary.providers !== ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS.length ||
		artifact.summary.ready !== artifact.providers.length ||
		artifact.summary.blocked !== artifact.blockers.length) {
		throw new Error('Blocked checkout artifact summary does not match observations')
	}
	if (!cleanArtifactText(artifact)) {
		throw new Error('Blocked checkout artifact contains a URL or secret')
	}
}

const READY_LABELS: Readonly<Record<OperatorCheckoutReadyState, string>> = {
	'login-fare': 'Tarif vor Anmeldung',
	journey: 'Reise mit Tarif',
	'fare-selection': 'Tarifauswahl',
	'journey-fare': 'Fahrt und Tarif',
	'seat-selection': 'Sitzplatzauswahl',
	reservation: 'Reservierung',
}

/** Render the secret-free human-readable checkout smoke report. */
export const operatorCheckoutSmokeMarkdown = (artifact: OperatorCheckoutSmokeArtifact): string => {
	assertOperatorCheckoutSmokeArtifact(artifact)
	const rows = artifact.providers.map(provider =>
		`| ${provider.providerName} | ${provider.checkout.result === 'ready' ? 'bereit' : 'Fehler'} | ` +
		`${provider.checkout.readyState ? READY_LABELS[provider.checkout.readyState] : '-'} | ` +
		`${provider.checkout.networkRequests} |`,
	)
	return `# Anbieter-Checkout-Smoke\n\n` +
		`${artifact.summary.ready} von ${artifact.summary.providers} Anbieter-Checkouts bereit. ` +
		`Jeder erfolgreiche Fall wurde unsichtbar vorbereitet, exakt einmal sichtbar gemacht und danach ` +
		`gezielt geschlossen.\n\n` +
		`| Anbieter | Ergebnis | Sichtbarer Endzustand | Netzaufrufe |\n` +
		`|---|---|---|---:|\n${rows.join('\n')}\n\n` +
		`Kauf-, Warenkorb-, Bestell- oder Zahlungsaufrufe: 0. ` +
		`Das Artefakt speichert keine Checkout-Adressen, Kennungen oder Sitzungsdaten.\n`
}
