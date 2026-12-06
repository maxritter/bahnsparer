/**
 * The UTF-16 unit the former `char.charCodeAt(0)` read for one code point:
 * the code point itself in the BMP, its high surrogate above it.
 */
const firstCodeUnit = (char: string): number => {
	const point = char.codePointAt(0) ?? 0
	return point > 0xffff ? 0xd800 + ((point - 0x10000) >> 10) : point
}

/**
 * A stable, NEGATIVE local notification id for a string key.
 *
 * Java-style 31-multiplier string hash with signed 32-bit wraparound: the
 * Int32Array slot wraps every step exactly like the former `| 0`, and each
 * code point contributes its first UTF-16 unit like the former `charCodeAt(0)`,
 * so ids from older builds still resolve. Fare alerts own the non-negative range.
 */
export const negativeNotificationId = (key: string): number => {
	const hash = new Int32Array(1)
	for (const char of key) {
		hash[0] = Math.imul(hash[0], 31) + firstCodeUnit(char)
	}
	return -(Math.abs(hash[0]) % 2147483646) - 1
}
