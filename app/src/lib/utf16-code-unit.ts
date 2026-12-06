/**
 * The UTF-16 code unit at `index`. codePointAt joins a surrogate pair at its
 * first unit; this returns that first unit itself, so hashes built from it
 * (and the fare ids derived from them) stay stable.
 */
export const utf16CodeUnitAt = (value: string, index: number): number => {
	const codePoint = value.codePointAt(index) ?? 0
	return codePoint > 0xffff ? 0xd800 + ((codePoint - 0x10000) >> 10) : codePoint
}
