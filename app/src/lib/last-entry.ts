/** The last entry of a list the caller knows is non-empty; the guard makes that invariant explicit. */
export const lastEntry = <T>(items: readonly T[]): T => {
	const last: T | undefined = items.at(-1)
	if (last === undefined) {
		throw new Error('Expected a non-empty list')
	}
	return last
}
