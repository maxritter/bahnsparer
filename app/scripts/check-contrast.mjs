// Verifies every foreground/background pair the design system actually produces,
// in both themes, against WCAG AA. Exits non-zero on failure so the build catches
// a regression rather than a person noticing it later.
//
// The classic failure this guards against: a muted token that passes on the page
// background but fails on an elevated surface (card, grid row, accent wash).

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP_CSS = readFileSync(join(HERE, '..', 'src', 'styles.css'), 'utf8')
// The site is checked from here when present in the checkout, so the two
// halves cannot drift apart quietly.
const SITE_CSS_PATH = join(HERE, '..', '..', 'site', 'src', 'styles.css')
const SITE_CSS = existsSync(SITE_CSS_PATH) ? readFileSync(SITE_CSS_PATH, 'utf8') : null

/**
 * The palette declared for one theme.
 *
 * Parsed as declaration BLOCKS rather than by slicing the file at the dark
 * selector, because slicing was wrong in three separate ways on the site:
 * its `@custom-variant dark (...)` line mentions the selector before any tokens
 * exist, its light block is `:root, [data-theme="light"]`, and its
 * `.board`-scoped `--surface-sunken` overrides sit AFTER the dark block and so
 * overwrote the real value. The result read as a clean pass on numbers that
 * were never compared.
 *
 * A block counts as a palette only if it declares `--bg`, which is exactly the
 * two root blocks and neither of the scoped overrides.
 */
const readTokens = (css, dark) => {
	const tokens = {}
	let found = false
	for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
		if (!/--bg:\s*#/.test(body)) continue
		if (/dark/.test(selector) !== dark) continue
		found = true
		for (const [, name, value] of body.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{3,8}|transparent|rgb\([^;]+\))\s*;/g)) {
			tokens[name] = value
		}
	}
	if (!found) throw new Error(`no ${dark ? 'dark' : 'light'} palette block found - the selectors must have changed`)
	return tokens
}

const toRgb = (hex) => {
	let h = hex.replace('#', '')
	if (h.length === 3) h = h.split('').map(c => c + c).join('')
	return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16))
}

const relativeLuminance = (hex) => {
	const [r, g, b] = toRgb(hex).map(v => {
		const s = v / 255
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
	})
	return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

const contrast = (a, b) => {
	const [l1, l2] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x)
	return (l1 + 0.05) / (l2 + 0.05)
}

// [foreground, background, minimum, description]
// Every pair here uses tokens BOTH halves declare, so it runs against the app
// and the site alike.
const PAIRS = [
	['--ink', '--bg', 4.5, 'body text on page'],
	['--ink', '--surface', 4.5, 'body text on card'],
	['--ink', '--surface-sunken', 4.5, 'body text on alternating grid row'],
	['--ink-muted', '--bg', 4.5, 'muted text on page'],
	['--ink-muted', '--surface', 4.5, 'muted text on card'],
	['--ink-muted', '--surface-sunken', 4.5, 'muted text on alternating grid row'],
	['--brand', '--bg', 4.5, 'wordmark on page'],
	['--brand', '--surface', 4.5, 'brand text on card'],
	['--brand-ink', '--brand', 4.5, 'button label on brand fill'],
	['--accent', '--bg', 3, 'accent chrome against page (non-text)'],
	['--accent', '--surface', 3, 'accent chrome against card (non-text)'],
	['--cheapest', '--cheapest-wash', 3, 'cheapest fare on its wash (large text)'],
	['--brand', '--cheapest-wash', 3, 'selected-day ring on cheapest-day wash'],
	['--cheapest', '--bg', 4.5, 'cheapest text on page'],
	['--cheapest', '--surface', 4.5, 'cheapest text on card'],
	['--fare', '--surface', 3, 'fare figures on card (large text)'],
	['--fare', '--surface-sunken', 3, 'fare figures on alternating grid row (large text)'],
	['--fare', '--bg', 3, 'fare figures on page (large text)'],
	['--danger', '--bg', 4.5, 'error text on page'],
	['--danger', '--surface', 4.5, 'error text on card'],
	['--line', '--bg', 1.4, 'border against page (non-text)'],
	// The price bands live in `bandPairs` below - the two halves name the same
	// three steps differently (--tier-* / --band-*), so they cannot be listed
	// here without one surface reporting the other's tokens as missing.
	['--ink', '--cheapest-wash', 4.5, 'text on the cheapest-day wash'],
	['--ink-muted', '--cheapest-wash', 4.5, 'muted text on the cheapest-day wash'],
	// Fares are not always the big grid figure. In the time-of-day strip and the
	// fare ladder they are normal-size text and owe the full 4.5:1, which is what
	// this pair guards - the large-text rows above cannot catch that regression.
	['--fare', '--surface', 4.5, 'fare text at normal size (interval strip, fare ladder)'],
	['--cheapest', '--surface', 4.5, 'cheapest interval price at normal size'],
]

/** The price bands, which the two halves name differently for historical reasons. */
const bandPairs = (cheap, dear) => [
	[`--fare`, cheap, 3, 'fare figures on the cheap band (large text)'],
	[`--fare`, dear, 3, 'fare figures on the dear band (large text)'],
	[`--ink-muted`, cheap, 4.5, 'cell metadata on the cheap band'],
	[`--ink-muted`, dear, 4.5, 'cell metadata on the dear band'],
]

const SURFACES = [
	{
		name: 'app',
		css: APP_CSS,
		pairs: [...PAIRS, ...bandPairs('--tier-cheap', '--tier-dear')],
	},
	...(SITE_CSS === null ? [] : [{
		name: 'site',
		css: SITE_CSS,
		pairs: [
			...PAIRS,
			...bandPairs('--band-cheap', '--band-dear'),
			// The departure board is its own ground, and the amber on it is the
			// tightest pair on the page - measured 4.32:1, so it is checked as
			// large text, which is what the figures on the board actually are.
			['--fare', '--board-bg', 3, 'fare figures on the board (large text)'],
			['--ink', '--board-bg', 4.5, 'board text on the board'],
			['--ink-muted', '--board-bg', 4.5, 'board caption on the board'],
		],
	}]),
]

let failures = 0
for (const surface of SURFACES) {
	for (const dark of [false, true]) {
		const tokens = readTokens(surface.css, dark)
		console.log(`\n${surface.name} - ${dark ? 'dark' : 'light'} theme`)
		for (const [fg, bg, min, label] of surface.pairs) {
			const fgHex = tokens[fg]
			const bgHex = tokens[bg]
			if (!fgHex || !bgHex) {
				console.log(`  MISSING ${fg} or ${bg}`)
				failures++
				continue
			}
			const ratio = contrast(fgHex, bgHex)
			const ok = ratio >= min
			if (!ok) failures++
			console.log(`  ${ok ? 'pass' : 'FAIL'}  ${ratio.toFixed(2).padStart(5)}:1  (min ${min})  ${label}`)
		}
	}
}

/**
 * The tokens both halves declare must hold the same value.
 *
 * This is the check that would have caught the light-mode price bands: they had
 * drifted while a comment in the site's CSS still claimed they were "exactly as
 * the app shades them". A shared name with two values is not a design system.
 */
const SHARED = [
	'--bg', '--surface', '--surface-sunken', '--ink', '--ink-muted',
	'--line', '--brand', '--brand-ink', '--accent', '--fare', '--cheapest', '--cheapest-wash', '--danger',
]

const PALETTE_B = {
	light: {
		'--bg': '#f5f4f1', '--surface': '#ffffff', '--surface-sunken': '#eceae5',
		'--ink': '#161f27', '--ink-muted': '#484e55', '--line': '#c9cbc6',
		'--brand': '#161f27', '--brand-ink': '#ffffff', '--accent': '#789361',
		'--fare': '#9a5b00', '--cheapest': '#54713d', '--cheapest-wash': '#e4ecd6', '--danger': '#9b1c1c',
		'--tier-cheap': '#eef2e6', '--tier-mid': 'transparent', '--tier-dear': '#f1ece1',
	},
	dark: {
		'--bg': '#0e1116', '--surface': '#171c24', '--surface-sunken': '#11151b',
		'--ink': '#eef1f5', '--ink-muted': '#a8b1bb', '--line': '#2b323c',
		'--brand': '#dfe4ea', '--brand-ink': '#131820', '--accent': '#8fa878',
		'--fare': '#f0a63a', '--cheapest': '#a3c487', '--cheapest-wash': '#213021', '--danger': '#fca5a5',
		'--tier-cheap': '#161d12', '--tier-mid': 'transparent', '--tier-dear': '#201b13',
	},
}

const SITE_PALETTE_B = {
	light: {
		'--board-bg': '#e9e5dd', '--board-shadow': 'rgb(0 0 0 / 0.18)',
		'--band-cheap': '#eef2e6', '--band-dear': '#f1ece1',
	},
	dark: {
		'--board-bg': '#0f1115', '--board-shadow': 'rgb(0 0 0 / 0.6)',
		'--band-cheap': '#161d12', '--band-dear': '#201b13',
	},
}

console.log('\napp uses Palette B')
for (const dark of [false, true]) {
	const theme = dark ? 'dark' : 'light'
	const tokens = readTokens(APP_CSS, dark)
	for (const [name, expected] of Object.entries(PALETTE_B[theme])) {
		const actual = tokens[name]
		if (actual?.toLowerCase() === expected) continue
		console.log(`  FAIL  ${name} (${theme}): expected ${expected}, got ${actual ?? 'missing'}`)
		failures++
	}
}

if (SITE_CSS !== null) {
	console.log('\nsite uses Palette B surfaces')
	for (const dark of [false, true]) {
		const theme = dark ? 'dark' : 'light'
		const tokens = readTokens(SITE_CSS, dark)
		for (const [name, expected] of Object.entries(SITE_PALETTE_B[theme])) {
			const actual = tokens[name]
			if (actual?.toLowerCase() === expected) continue
			console.log(`  FAIL  ${name} (${theme}): expected ${expected}, got ${actual ?? 'missing'}`)
			failures++
		}
	}

	console.log('\nshared tokens agree between app and site')
	for (const dark of [false, true]) {
		const app = readTokens(APP_CSS, dark)
		const site = readTokens(SITE_CSS, dark)
		for (const name of SHARED) {
			const a = app[name]
			const b = site[name]
			if (a && b && a.toLowerCase() === b.toLowerCase()) continue
			console.log(`  FAIL  ${name} (${dark ? 'dark' : 'light'}): app ${a ?? 'missing'} vs site ${b ?? 'missing'}`)
			failures++
		}
	}
	if (failures === 0) console.log('  pass  all 13 shared tokens identical in both themes')
}

// The palette must not drift toward DB red. See the brand/legal rule.
const RED_HUE_MIN = 345
const RED_HUE_MAX = 15
const isBrandish = name => ['--brand', '--accent', '--fare', '--cheapest'].includes(name)
const hue = (hex) => {
	const [r, g, b] = toRgb(hex).map(v => v / 255)
	const max = Math.max(r, g, b)
	const min = Math.min(r, g, b)
	if (max === min) return 0
	const d = max - min
	let h
	if (max === r) h = ((g - b) / d) % 6
	else if (max === g) h = (b - r) / d + 2
	else h = (r - g) / d + 4
	return (h * 60 + 360) % 360
}

console.log('\nbrand-hue guard (no DB red)')
for (const surface of SURFACES) {
	for (const dark of [false, true]) {
		const tokens = readTokens(surface.css, dark)
		for (const [name, value] of Object.entries(tokens)) {
			if (!isBrandish(name)) continue
			const h = hue(value)
			const [r, g, b] = toRgb(value)
			const saturation = (Math.max(r, g, b) - Math.min(r, g, b)) / 255
			const red = saturation > 0.15 && (h >= RED_HUE_MIN || h <= RED_HUE_MAX)
			const where = `${surface.name}/${dark ? 'dark' : 'light'}`
			if (red) {
				console.log(`  FAIL  ${name} ${value} in ${where} is hue ${h.toFixed(0)} - too close to DB red`)
				failures++
			} else {
				console.log(`  pass  ${name} ${value} (${where}) hue ${h.toFixed(0)} sat ${saturation.toFixed(2)}`)
			}
		}
	}
}

// A var(--x) whose token is defined nowhere is invalid at computed-value time,
// so the whole declaration silently becomes `unset` - a pressed state with no
// fill, an archive row with no background. That shipped in 1.2.0 as the
// "Nur direkt" button not reflecting its state, so it is checked mechanically.
// Tokens set from TSX inline styles (style={{ '--i': n }}) count as defined.
const inlineTokens = (dir) => {
	const found = new Set()
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name)
		if (entry.isDirectory()) {
			for (const token of inlineTokens(path)) found.add(token)
		} else if (/\.(tsx?|css)$/.test(entry.name)) {
			for (const match of readFileSync(path, 'utf8').matchAll(/["'](--[\w-]+)["']\s*:/g)) {
				found.add(match[1])
			}
		}
	}
	return found
}

console.log('\nundefined-token guard (every var() resolves)')
for (const { name, css, srcDir } of [
	{ name: 'app', css: APP_CSS, srcDir: join(HERE, '..', 'src') },
	...(SITE_CSS === null ? [] : [{ name: 'site', css: SITE_CSS, srcDir: join(HERE, '..', '..', 'site', 'src') }]),
]) {
	const defined = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map(match => match[1]))
	for (const token of inlineTokens(srcDir)) defined.add(token)
	// Only fallback-less references: var(--x, y) has said what to do when --x
	// is absent, so it is a deliberate choice rather than a broken one.
	const missing = [...new Set(
		[...css.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)].map(match => match[1])
			.filter(token => !defined.has(token)),
	)].sort()
	if (missing.length > 0) {
		for (const token of missing) {
			console.log(`  FAIL  ${name}: var(${token}) is referenced but the token is defined nowhere`)
			failures++
		}
	} else {
		console.log(`  pass  ${name}: every var() reference resolves to a defined token`)
	}
}

console.log(failures === 0 ? '\nall contrast and brand checks passed' : `\n${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
