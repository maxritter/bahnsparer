import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
	arrayAt, installRuntimeFallbacks, objectHasOwn, stringAt,
} from '../../src/lib/runtime-fallbacks.js'

const INDICES: unknown[] = [
	0, 1, 2, 3, 4, -1, -2, -3, -4, -5, 1.9, -1.9, -0, Number.NaN, Infinity, -Infinity,
	'1', '-1', '', 'x', null, undefined, true, false, [], [2], {}, 2 ** 53, -(2 ** 53),
]

describe('runtime fallbacks', () => {
	it('Array.prototype.at fallback matches the native method', () => {
		const lists: ArrayLike<unknown>[] = [[], ['a'], ['a', 'b', 'c'], [undefined, null, 0], { length: 2, 0: 'x', 1: 'y' }]
		for (const list of lists) {
			for (const index of INDICES) {
				expect(arrayAt.call(list, index)).toBe(Array.prototype.at.call(list, index as number))
			}
		}
	})

	it('Array.prototype.at fallback reads holes and odd lengths like the native method', () => {
		const odd = { length: '3', 0: 'a', 2: 'c' }
		for (const index of INDICES) {
			expect(arrayAt.call(odd, index)).toBe(Array.prototype.at.call(odd, index as number))
		}
		// eslint-disable-next-line no-sparse-arrays
		expect(arrayAt.call([1, , 3], 1)).toBeUndefined()
		expect(arrayAt.call({ length: -4 }, 0)).toBeUndefined()
	})

	it('String.prototype.at fallback matches the native method', () => {
		const umlaut = `K${String.fromCodePoint(0xf6)}ln`
		const astral = `${String.fromCodePoint(0x1f686)}x`
		for (const text of ['', 'a', 'abc', umlaut, astral]) {
			for (const index of INDICES) {
				expect(stringAt.call(text, index)).toBe(String.prototype.at.call(text, index as number))
			}
		}
		expect(stringAt.call(42 as unknown as string, -1)).toBe('2')
	})

	it('Object.hasOwn fallback matches the native method', () => {
		const symbol = Symbol('key')
		const inherited = Object.create({ shared: 1 }) as Record<PropertyKey, unknown>
		inherited.own = undefined
		inherited[symbol] = 1
		const subjects: unknown[] = [inherited, [1, 2], 'text', 5, Object.create(null)]
		for (const subject of subjects) {
			for (const key of ['own', 'shared', 'length', '0', '1', 0, symbol, 'missing']) {
				expect(objectHasOwn(subject, key)).toBe(Object.hasOwn(subject as object, key))
			}
		}
	})

	it('throws on null and undefined receivers like the native methods', () => {
		for (const receiver of [null, undefined]) {
			expect(() => arrayAt.call(receiver, 0)).toThrow(TypeError)
			expect(() => stringAt.call(receiver as unknown as string, 0)).toThrow(TypeError)
			expect(() => objectHasOwn(receiver, 'x')).toThrow(TypeError)
		}
	})

	it('installs only missing methods, non-enumerable like built-ins', () => {
		const array = {}
		const string = {}
		const object = {}
		installRuntimeFallbacks({ array, string, object })
		expect(Object.getOwnPropertyDescriptor(array, 'at')).toEqual({
			value: arrayAt, writable: true, enumerable: false, configurable: true,
		})
		expect(Object.getOwnPropertyDescriptor(string, 'at')?.value).toBe(stringAt)
		expect(Object.getOwnPropertyDescriptor(object, 'hasOwn')?.value).toBe(objectHasOwn)

		const native = (): string => 'native'
		const present = { at: native, hasOwn: native }
		installRuntimeFallbacks({ array: present, string: present, object: present })
		expect(present.at).toBe(native)
		expect(present.hasOwn).toBe(native)
	})

	it('keeps the native built-ins on current engines', () => {
		installRuntimeFallbacks()
		expect(Array.prototype.at).not.toBe(arrayAt)
		expect(String.prototype.at).not.toBe(stringAt)
		expect(Object.hasOwn).not.toBe(objectHasOwn)
	})

	it('is the first import of the app and the background runner', () => {
		const entries = {
			'src/main.tsx': "import './lib/runtime-fallbacks.js'",
			'src/runner/background.ts': "import '../lib/runtime-fallbacks.js'",
		}
		for (const [entry, expected] of Object.entries(entries)) {
			const firstImport = readFileSync(entry, 'utf8').split('\n').find(line => line.startsWith('import '))
			expect(firstImport, entry).toBe(expected)
		}
	})
})
