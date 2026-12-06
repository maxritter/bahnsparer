import type { SellerCheckoutBrowserClient } from './seller-checkout-runtime.js'
import type { CdFareEvidenceResolver } from './seller-cd-types.js'
import { cdWebInputCheck } from './seller-cd-checkout-web-input.js'
import { defaultRandomBytes, hexToken } from './seller-cd-checkout-handoff.js'
import { CdFareEvidenceRun, type CdDiagnose, type CdFareEvidenceDiagnostic } from './seller-cd-checkout-run.js'

export type { CdFareEvidenceDiagnostic } from './seller-cd-checkout-run.js'

const DEFAULT_QUOTE_TIMEOUT_MS = 45_000
const REQUEST_ID = /^[a-f0-9]{32}$/

export interface CdWebFareEvidenceResolverOptions {
	client: SellerCheckoutBrowserClient
	timeoutMs?: number
	randomBytes?: (length: number) => Uint8Array
	onDiagnostic?: (diagnostic: CdFareEvidenceDiagnostic) => void
}

const safeDiagnose = (onDiagnostic: CdDiagnose | undefined): CdDiagnose => diagnostic => {
	try {
		onDiagnostic?.(diagnostic)
	} catch {
		/* Diagnostics never affect quoting. */
	}
}

const validTimeout = (timeoutMs: number): boolean =>
	Number.isFinite(timeoutMs) && timeoutMs >= 1000 && timeoutMs <= 120_000

const newRequestId = (randomBytes: (length: number) => Uint8Array): string | null => {
	let requestId: string
	try {
		requestId = hexToken(randomBytes(16))
	} catch {
		return null
	}
	return REQUEST_ID.test(requestId) ? requestId : null
}

/** Resolve fare identity and conditions in an isolated official CD session, then close it. */
export const createCdWebFareEvidenceResolver = ({
	client,
	timeoutMs = DEFAULT_QUOTE_TIMEOUT_MS,
	randomBytes = defaultRandomBytes,
	onDiagnostic,
}: CdWebFareEvidenceResolverOptions): CdFareEvidenceResolver => async context => {
	const diagnose = safeDiagnose(onDiagnostic)
	const checked = cdWebInputCheck(context)
	if (!checked.input) {
		diagnose({ phase: 'input-rejected', reason: checked.rejection })
		return null
	}
	diagnose({ phase: 'input-accepted' })
	if (!validTimeout(timeoutMs)) {
		return null
	}
	const requestId = newRequestId(randomBytes)
	if (!requestId) {
		diagnose({ phase: 'random-rejected' })
		return null
	}
	return new CdFareEvidenceRun(client, checked.input, requestId, diagnose).run(timeoutMs)
}
