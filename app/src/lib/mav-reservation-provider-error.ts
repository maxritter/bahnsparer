export type MavReservationFailureCode =
	| 'network'
	| 'rate-limit'
	| 'access-block'
	| 'challenge'
	| 'server'
	| 'invalid-response'
	| 'incomplete-response'

/** A classified provider failure; unavailable exact trains remain a normal empty quote. */
export class MavReservationProviderError extends Error {
	readonly code: MavReservationFailureCode
	readonly retryable: boolean

	constructor (code: MavReservationFailureCode, retryable: boolean) {
		super(`MAV-Reservierungsanfrage fehlgeschlagen (${code})`)
		this.name = 'MavReservationProviderError'
		this.code = code
		this.retryable = retryable
	}
}

/** MAV answered with something this provider cannot read as an exact offer. */
export const invalidResponse = (): MavReservationProviderError =>
	new MavReservationProviderError('invalid-response', false)

/** MAV answered, but not with exactly one unambiguous, warning-free offer. */
export const incompleteResponse = (): MavReservationProviderError =>
	new MavReservationProviderError('incomplete-response', false)
