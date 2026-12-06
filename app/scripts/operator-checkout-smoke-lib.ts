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

const isCount = (value: number): boolean => Number.isSafeInteger(value) && value >= 0

const hasValidIdentity = (provider: OperatorCheckoutSmokeProviderResult): boolean =>
	OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS.includes(provider.providerId) &&
	Boolean(provider.providerName) && Boolean(provider.corridor) &&
	/^\d{4}-\d{2}-\d{2}$/.test(provider.isoDay)

const isExactCompleteTrip = (trip: OperatorCheckoutSmokeProviderResult['selectedTrip']): boolean =>
	trip.completePrice === true && trip.exactFareHandoff === true && /^\p{Lu}{3}$/u.test(trip.priceCurrency)

const hasValidSelection = (provider: OperatorCheckoutSmokeProviderResult): boolean =>
	Number.isSafeInteger(provider.discoveredTrips) && provider.discoveredTrips >= 1 &&
	isExactCompleteTrip(provider.selectedTrip)

const hasValidCheckoutCounts = ({ checkout }: OperatorCheckoutSmokeProviderResult): boolean =>
	['ready', 'error'].includes(checkout.result) &&
	[checkout.openedWebViews, checkout.shownWebViews, checkout.closedWebViews, checkout.activeAfterClose,
		checkout.networkRequests, checkout.cartOrderPaymentRequests].every(isCount)

const isValidObservation = (provider: OperatorCheckoutSmokeProviderResult): boolean =>
	hasValidIdentity(provider) && hasValidSelection(provider) && hasValidCheckoutCounts(provider)

/** Ready means bound to the fare and the official origin, shown once and closed once. */
const isFareBound = (provider: OperatorCheckoutSmokeProviderResult): boolean =>
	provider.checkout.oneUseHandoffConsumed === true && provider.checkout.fareBoundReady === true &&
	provider.checkout.readyState === READY_STATES[provider.providerId]

const isShownOnOfficialOrigin = ({ checkout }: OperatorCheckoutSmokeProviderResult): boolean =>
	checkout.officialOriginBound === true && checkout.visibleAfterShow === true

const isBoundReadyCheckout = (provider: OperatorCheckoutSmokeProviderResult): boolean =>
	provider.error === null && isFareBound(provider) && isShownOnOfficialOrigin(provider)

const showedOnceAndClosed = ({ checkout }: OperatorCheckoutSmokeProviderResult): boolean =>
	checkout.openedWebViews === 1 && checkout.shownWebViews === 1 &&
	checkout.closedWebViews === 1 && checkout.activeAfterClose === 0

const isValidFailure = (provider: OperatorCheckoutSmokeProviderResult): boolean =>
	Boolean(provider.error) && !provider.checkout.fareBoundReady && provider.checkout.readyState === null

const assertProviderResult = (provider: OperatorCheckoutSmokeProviderResult): void => {
	if (!isValidObservation(provider)) {
		throw new Error('Invalid checkout provider observation')
	}
	if (provider.checkout.cartOrderPaymentRequests !== 0) {
		throw new Error('Checkout smoke made a purchase-side request')
	}
	if (provider.checkout.result === 'ready') {
		if (!isBoundReadyCheckout(provider) || !showedOnceAndClosed(provider)) {
			throw new Error('Ready checkout was not shown and closed exactly once')
		}
		return
	}
	if (!isValidFailure(provider)) {
		throw new Error('Invalid failed checkout observation')
	}
}

/** The shared header of a finished (`completed: true`) or blocked (`false`) artifact. */
const isSmokeArtifact = (root: Record<string, unknown>): boolean =>
	root.schemaVersion === 1 && root.benchmark === 'operator-checkout-smoke' &&
	typeof root.collectedAt === 'string' && validInstant(root.collectedAt)

const hasArtifactHeader = (root: Record<string, unknown> | null, completed: boolean): root is Record<string, unknown> =>
	root !== null && isSmokeArtifact(root) && root.completed === completed && Array.isArray(root.providers)

const isReadOnly = (safety: OperatorCheckoutSmokeArtifact['safety'] | undefined): boolean =>
	safety?.purchaseActions === 0 && safety.cartOrderPaymentRequests === 0 &&
	safety.checkoutUrlsStored === 0 && safety.checkoutTokensStored === 0

const hasUniqueIds = (items: ReadonlyArray<{ providerId: string }>): boolean =>
	new Set(items.map(item => item.providerId)).size === items.length

const includesProvider = (items: ReadonlyArray<{ providerId: string }>, providerId: string): boolean =>
	items.some(item => item.providerId === providerId)

const coversActiveProviders = (providers: readonly OperatorCheckoutSmokeProviderResult[]): boolean =>
	providers.length === ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS.length && hasUniqueIds(providers) &&
	ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS.every(id => includesProvider(providers, id))

/** Reject incomplete, unsafe or secret-bearing checkout-smoke artifacts. */
export function assertOperatorCheckoutSmokeArtifact (
	value: unknown,
): asserts value is OperatorCheckoutSmokeArtifact {
	if (!hasArtifactHeader(objectValue(value), true)) {
		throw new Error('Invalid operator checkout smoke artifact')
	}
	const artifact = value as OperatorCheckoutSmokeArtifact
	if (!coversActiveProviders(artifact.providers)) {
		throw new Error('Checkout artifact does not contain every active provider')
	}
	for (const provider of artifact.providers) {
		assertProviderResult(provider)
	}
	if (!isReadOnly(artifact.safety)) {
		throw new Error('Checkout artifact violates the read-only boundary')
	}
	const summary = summarizeOperatorCheckoutSmoke(artifact.providers)
	if (JSON.stringify(summary) !== JSON.stringify(artifact.summary)) {
		throw new Error('Checkout artifact summary does not match providers')
	}
	if (!cleanArtifactText(artifact)) {
		throw new Error('Checkout artifact contains a URL or secret')
	}
}

type Blocker = OperatorCheckoutSmokeBlockedArtifact['blockers'][number]

const isValidBlocker = (blocker: Blocker, providers: readonly OperatorCheckoutSmokeProviderResult[]): boolean =>
	OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS.includes(blocker.providerId) &&
	blocker.stage === 'discovery-or-checkout' && Boolean(blocker.error.trim()) &&
	!includesProvider(providers, blocker.providerId)

/** Every active provider is either a ready observation or a blocker, and none is both. */
const partitionsActiveProviders = ({ providers, blockers }: OperatorCheckoutSmokeBlockedArtifact): boolean => {
	if (providers.length < 1 || blockers.length < 1) {
		return false
	}
	if (!providers.every(provider => provider.checkout.result === 'ready')) {
		return false
	}
	if (!hasUniqueIds(providers) || !hasUniqueIds(blockers)) {
		return false
	}
	if (!blockers.every(blocker => isValidBlocker(blocker, providers))) {
		return false
	}
	return providers.length + blockers.length === ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS.length &&
		ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS.every(providerId =>
			includesProvider(providers, providerId) || includesProvider(blockers, providerId))
}

const blockedSummaryMatches = ({ summary, providers, blockers }: OperatorCheckoutSmokeBlockedArtifact): boolean =>
	summary.providers === ACTIVE_OPERATOR_CHECKOUT_SMOKE_PROVIDER_IDS.length &&
	summary.ready === providers.length &&
	summary.blocked === blockers.length

/** Validate an honest partial run without weakening the active-provider 5/5 validator. */
export function assertOperatorCheckoutSmokeBlockedArtifact (
	value: unknown,
): asserts value is OperatorCheckoutSmokeBlockedArtifact {
	const root = objectValue(value)
	if (!hasArtifactHeader(root, false) || !Array.isArray(root.blockers)) {
		throw new Error('Invalid blocked operator checkout smoke artifact')
	}
	const artifact = value as OperatorCheckoutSmokeBlockedArtifact
	if (!partitionsActiveProviders(artifact)) {
		throw new Error('Blocked checkout artifact does not partition every active provider')
	}
	for (const provider of artifact.providers) {
		assertProviderResult(provider)
	}
	if (!isReadOnly(artifact.safety)) {
		throw new Error('Blocked checkout artifact violates the read-only boundary')
	}
	if (!blockedSummaryMatches(artifact)) {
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
