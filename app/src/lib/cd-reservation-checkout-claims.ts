/** One-use handoff claims: the first matching state takes the stored handoff and keeps it until finish. */
export interface HandoffClaims<State, Handoff> {
	claim (token: string | undefined, state: State): Handoff | null
	release (token: string): void
}

export const createHandoffClaims = <State, Handoff>(
	take: (token: string) => Handoff | null,
	matches: (handoff: Handoff, state: State) => boolean,
): HandoffClaims<State, Handoff> => {
	const claimed = new Map<string, Handoff>()
	const freshClaim = (token: string, state: State): Handoff | null => {
		const handoff = take(token)
		if (handoff === null || !matches(handoff, state)) {
			return null
		}
		claimed.set(token, handoff)
		return handoff
	}
	return {
		claim (token, state) {
			if (!token) {
				return null
			}
			const existing = claimed.get(token)
			if (existing === undefined) {
				return freshClaim(token, state)
			}
			return matches(existing, state) ? existing : null
		},
		release (token) {
			claimed.delete(token)
		},
	}
}
