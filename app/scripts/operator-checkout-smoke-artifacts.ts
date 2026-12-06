// The JSON artifact and German report the checkout smoke writes, complete or blocked.

import {
	assertOperatorCheckoutSmokeArtifact, assertOperatorCheckoutSmokeBlockedArtifact,
	operatorCheckoutSmokeMarkdown, summarizeOperatorCheckoutSmoke,
	type OperatorCheckoutSmokeArtifact, type OperatorCheckoutSmokeBlockedArtifact,
	type OperatorCheckoutSmokeProviderResult,
} from './operator-checkout-smoke-lib.js'
import { writeAtomic } from './operator-checkout-smoke-live.js'
import type { CheckoutSmokeSample } from './operator-checkout-smoke-providers.js'

export type CheckoutBlocker = OperatorCheckoutSmokeBlockedArtifact['blockers'][number]

export interface ArtifactPaths {
	outputPath: string
	reportPath: string
}

/** The read-only boundary as observed: no purchase action, no stored URL or token. */
const observedSafety = (providers: readonly OperatorCheckoutSmokeProviderResult[]) => ({
	purchaseActions: 0,
	cartOrderPaymentRequests: providers.reduce((sum, provider) =>
		sum + provider.checkout.cartOrderPaymentRequests, 0),
	checkoutUrlsStored: 0,
	checkoutTokensStored: 0,
})

export const writeBlockedArtifact = async (
	paths: ArtifactPaths,
	samples: readonly CheckoutSmokeSample[],
	providers: OperatorCheckoutSmokeProviderResult[],
	blockers: CheckoutBlocker[],
): Promise<void> => {
	const blocked: OperatorCheckoutSmokeBlockedArtifact = {
		schemaVersion: 1,
		benchmark: 'operator-checkout-smoke',
		collectedAt: new Date().toISOString(),
		completed: false,
		safety: observedSafety(providers),
		summary: { providers: samples.length, ready: providers.length, blocked: blockers.length },
		providers,
		blockers,
	}
	assertOperatorCheckoutSmokeBlockedArtifact(blocked)
	const encoded = JSON.stringify(blocked, null, 2)
	await writeAtomic(paths.outputPath, `${encoded}\n`)
	const blockedList = blockers.map(blocker => `${blocker.providerId}: ${blocker.error}`).join('; ')
	await writeAtomic(paths.reportPath, `# Anbieter-Checkout-Smoke\n\n` +
		`${providers.length} von ${samples.length} Anbieter-Checkouts live bereit.\n\n` +
		`Blockiert: ${blockedList}.\n\n` +
		`Kauf-, Warenkorb-, Bestell- oder Zahlungsaufrufe: 0.\n`)
}

export const writeCompleteArtifact = async (
	paths: ArtifactPaths,
	providers: OperatorCheckoutSmokeProviderResult[],
): Promise<void> => {
	const artifact: OperatorCheckoutSmokeArtifact = {
		schemaVersion: 1,
		benchmark: 'operator-checkout-smoke',
		collectedAt: new Date().toISOString(),
		completed: true,
		safety: observedSafety(providers),
		summary: summarizeOperatorCheckoutSmoke(providers),
		providers,
	}
	assertOperatorCheckoutSmokeArtifact(artifact)
	await writeAtomic(paths.outputPath, `${JSON.stringify(artifact, null, 2)}\n`)
	await writeAtomic(paths.reportPath, operatorCheckoutSmokeMarkdown(artifact))
	process.stdout.write(`Wrote ${paths.outputPath}\nWrote ${paths.reportPath}\n`)
}
