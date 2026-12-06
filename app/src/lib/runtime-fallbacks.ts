// ES2022 built-ins that WebKit added in Safari/iOS 15.4. The iOS deployment
// target is 15.0, and the background runner uses the system JavaScriptCore,
// so both entry points import this module first. Each fallback follows the
// ECMAScript algorithm and is installed only where the engine lacks the
// built-in; current engines keep their native implementation.

interface FallbackTargets {
	array: object
	string: object
	object: object
}

const requireObjectCoercible = (value: unknown, method: string): void => {
	if (value === null || value === undefined) {
		throw new TypeError(`${method} called on null or undefined`)
	}
}

/** ECMAScript ToIntegerOrInfinity. */
const toIntegerOrInfinity = (value: unknown): number => {
	const number = +(value as number)
	return Number.isNaN(number) || number === 0 ? 0 : Math.trunc(number)
}

/** The absolute position of a relative index, or -1 when it lies outside the length. */
const absoluteIndex = (length: number, index: unknown): number => {
	const relative = toIntegerOrInfinity(index)
	const position = relative >= 0 ? relative : length + relative
	return position >= 0 && position < length ? position : -1
}

/** Array.prototype.at */
export function arrayAt(this: unknown, index?: unknown): unknown {
	requireObjectCoercible(this, 'Array.prototype.at')
	const list = Object(this) as ArrayLike<unknown>
	const length = Math.min(Math.max(toIntegerOrInfinity(list.length), 0), Number.MAX_SAFE_INTEGER)
	const position = absoluteIndex(length, index)
	return position === -1 ? undefined : list[position]
}

/** String.prototype.at */
export function stringAt(this: string, index?: unknown): string | undefined {
	requireObjectCoercible(this, 'String.prototype.at')
	const text = String(this)
	const position = absoluteIndex(text.length, index)
	return position === -1 ? undefined : text.charAt(position)
}

/** Object.hasOwn: ToObject, then ToPropertyKey, then [[GetOwnProperty]]. */
export function objectHasOwn(object: unknown, key: PropertyKey): boolean {
	requireObjectCoercible(object, 'Object.hasOwn')
	return Object.getOwnPropertyDescriptor(object, key) !== undefined
}

const defineMissing = (target: object, name: string, value: (...args: never[]) => unknown): void => {
	if (typeof (target as Record<string, unknown>)[name] === 'function') {
		return
	}
	Object.defineProperty(target, name, { value, writable: true, enumerable: false, configurable: true })
}

const BUILT_INS: FallbackTargets = {
	array: Array.prototype,
	string: String.prototype,
	object: Object,
}

/** Installs each fallback whose built-in is missing; exported for tests with stand-in targets. */
export const installRuntimeFallbacks = (targets: FallbackTargets = BUILT_INS): void => {
	defineMissing(targets.array, 'at', arrayAt)
	defineMissing(targets.string, 'at', stringAt)
	defineMissing(targets.object, 'hasOwn', objectHasOwn)
}

installRuntimeFallbacks()
