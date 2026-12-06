/** How far from the leg's planned departure a board row may be to still match. */
export const MATCH_WINDOW_MS = 30 * 60_000

/** "ICE 148" and "ICE148" are the same train; compare without spacing. */
const normLine = (line: string): string => line.toLowerCase().replaceAll(/\s+/g, '')

const isDigit = (char: string): boolean => char >= '0' && char <= '9'

/** Where the trailing run of digits - a train's number - starts. */
const numberStart = (line: string): number => {
	let start = line.length
	while (start > 0 && isDigit(line[start - 1])) {
		start--
	}
	return start
}

/** The trailing run of digits - a train's number - or '' when there is none. */
const numberPart = (line: string): string => line.slice(numberStart(line))
/** Everything before that number, e.g. 'ice' in 'ice148'. */
const brandPart = (line: string): string => line.slice(0, numberStart(line))

export const linesMatch = (a: string, b: string): boolean => {
	const x = normLine(a)
	const y = normLine(b)
	if (x === y) {
		return true
	}
	// A bare 'endsWith' was too loose: 'rs1'.endsWith('s1') is true, so an RS
	// matched an S-Bahn and the leg took another train's delays. The number has
	// to be the SAME number, and the brand either absent on one side (the board
	// row is just '148') or identical.
	const number = numberPart(x)
	if (!number || number !== numberPart(y)) {
		return false
	}
	const brandX = brandPart(x)
	const brandY = brandPart(y)
	return brandX === '' || brandY === '' || brandX === brandY
}

/** The candidate nearest `targetMs` within the match window; the first one wins a tie. */
export const closestWithinWindow = <T>(
	candidates: T[], timeOf: (candidate: T) => string, targetMs: number,
): T | undefined => {
	let best: { candidate: T, gap: number } | undefined
	for (const candidate of candidates) {
		const gap = Math.abs(new Date(timeOf(candidate)).getTime() - targetMs)
		if (gap <= MATCH_WINDOW_MS && (!best || gap < best.gap)) {
			best = { candidate, gap }
		}
	}
	return best?.candidate
}
