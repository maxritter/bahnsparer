import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { englishNumbers, translateAppText } from '../../src/lib/i18n-core.js'

/** The original implementation, kept as the reference (Node supports lookbehind). */
const referenceEnglishNumbers = (text: string): string => text.replaceAll(
	/(?<![\d.])(\d{1,3}(?:\.\d{3})*|\d+),(\d+)\b/g,
	(_, whole: string, fraction: string) => `${whole.replaceAll('.', ',')}.${fraction}`,
)

const ALPHABET = '0123456789.,ab -'

const corpus = (count: number): string[] => {
	let seed = 0x2545f491
	const next = (): number => {
		seed ^= seed << 13
		seed >>>= 0
		seed ^= seed >>> 17
		seed ^= seed << 5
		seed >>>= 0
		return seed
	}
	const strings: string[] = []
	for (let index = 0; index < count; index += 1) {
		const length = next() % 15
		let value = ''
		for (let position = 0; position < length; position += 1) {
			value += ALPHABET[next() % ALPHABET.length]
		}
		strings.push(value)
	}
	return strings
}

describe('englishNumbers without lookbehind', () => {
	it('matches the lookbehind reference on a pseudo-random corpus', () => {
		const realistic = [
			'1.234,56 EUR', 'ab 12,99', '3,5 h', 'Gleis 1,2', '', ',', '1,2,3', '1.234.567,89', '12.34,5',
			'.1,5', '1,5,5', ',5', '1,', '1,5a2,5', '1,5 2,5', '-1,5', '\n1,5\n2,5', '1.2.3,4', '1,5.5',
		]
		const strings = [...realistic, ...corpus(30000)]
		expect(strings.length).toBeGreaterThanOrEqual(20000)
		for (const value of strings) {
			expect(englishNumbers(value), JSON.stringify(value)).toBe(referenceEnglishNumbers(value))
		}
	})

	it('still localizes amounts through translateAppText', () => {
		expect(translateAppText('en', '59,99')).toBe('59.99')
		expect(englishNumbers('1.234,56 EUR')).toBe('1,234.56 EUR')
	})

	it('converts grouped German numbers exactly once', () => {
		// v1.28.5 converted twice, so 1.234,56 became 1,234.56 and then 1.234.56.
		expect(translateAppText('en', '1.234,56')).toBe('1,234.56')
		expect(translateAppText('en', '58.680,36')).toBe('58,680.36')
		expect(translateAppText('en', '76.448')).toBe('76,448')
		expect(translateAppText('en', '  1.234,56  ')).toBe('  1,234.56  ')
		expect(translateAppText('en', '12,5')).toBe('12.5')
	})
})

describe('iOS 15 syntax floor', () => {
	const sourceFiles = (directory: string): string[] => readdirSync(directory).flatMap((name) => {
		const path = join(directory, name)
		if (statSync(path).isDirectory()) {
			return sourceFiles(path)
		}
		return /\.(ts|tsx)$/.test(name) ? [path] : []
	})

	it('has no regex lookbehind in app/src', () => {
		const offenders = sourceFiles(join(__dirname, '../../src'))
			.filter((path) => /\(\?<[=!]/.test(readFileSync(path, 'utf8')))
		expect(offenders).toEqual([])
	})
})
