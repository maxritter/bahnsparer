// Verifies every foreground/background pair the design system actually produces,
// in both themes, against WCAG AA. Exits non-zero on failure so the build catches
// a regression rather than a person noticing it later.
//
// The classic failure this guards against: a muted token that passes on the page
// background but fails on an elevated surface (card, grid row, accent wash).

import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { contrast, readTokens } from './check-contrast-colour.mjs'
import { checkBrandHue, checkUndefinedTokens } from './check-contrast-guards.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP_CSS = readFileSync(join(HERE, '..', 'src', 'styles.css'), 'utf8')
// The site is checked from here when present in the checkout, so the two
// halves cannot drift apart quietly.
const SITE_CSS_PATH = join(HERE, '..', '..', 'site', 'src', 'styles.css')
const SITE_CSS = existsSync(SITE_CSS_PATH) ? readFileSync(SITE_CSS_PATH, 'utf8') : null

// Token names used across the pair tables and the shared-token list.
const SURFACE_SUNKEN = '--surface-sunken'
const INK_MUTED = '--ink-muted'
const CHEAPEST_WASH = '--cheapest-wash'
const CHEAPEST = '--cheapest'
const BOARD_BG = '--board-bg'

// [foreground, background, minimum, description]
// Every pair here uses tokens BOTH halves declare, so it runs against the app
// and the site alike.
const PAIRS = [
	['--ink', '--bg', 4.5, 'body text on page'],
	['--ink', '--surface', 4.5, 'body text on card'],
	['--ink', SURFACE_SUNKEN, 4.5, 'body text on alternating grid row'],
	[INK_MUTED, '--bg', 4.5, 'muted text on page'],
	[INK_MUTED, '--surface', 4.5, 'muted text on card'],
	[INK_MUTED, SURFACE_SUNKEN, 4.5, 'muted text on alternating grid row'],
	['--brand', '--bg', 4.5, 'wordmark on page'],
	['--brand', '--surface', 4.5, 'brand text on card'],
	['--brand-ink', '--brand', 4.5, 'button label on brand fill'],
	['--accent', '--bg', 3, 'accent chrome against page (non-text)'],
	['--accent', '--surface', 3, 'accent chrome against card (non-text)'],
	[CHEAPEST, CHEAPEST_WASH, 3, 'cheapest fare on its wash (large text)'],
	['--brand', CHEAPEST_WASH, 3, 'selected-day ring on cheapest-day wash'],
	[CHEAPEST, '--bg', 4.5, 'cheapest text on page'],
	[CHEAPEST, '--surface', 4.5, 'cheapest text on card'],
	['--fare', '--surface', 3, 'fare figures on card (large text)'],
	['--fare', SURFACE_SUNKEN, 3, 'fare figures on alternating grid row (large text)'],
	['--fare', '--bg', 3, 'fare figures on page (large text)'],
	['--danger', '--bg', 4.5, 'error text on page'],
	['--danger', '--surface', 4.5, 'error text on card'],
	['--line', '--bg', 1.4, 'border against page (non-text)'],
	// The price bands live in `bandPairs` below - the two halves name the same
	// three steps differently (--tier-* / --band-*), so they cannot be listed
	// here without one surface reporting the other's tokens as missing.
	['--ink', CHEAPEST_WASH, 4.5, 'text on the cheapest-day wash'],
	[INK_MUTED, CHEAPEST_WASH, 4.5, 'muted text on the cheapest-day wash'],
	// Fares are not always the big grid figure. In the time-of-day strip and the
	// fare ladder they are normal-size text and owe the full 4.5:1, which is what
	// this pair guards - the large-text rows above cannot catch that regression.
	['--fare', '--surface', 4.5, 'fare text at normal size (interval strip, fare ladder)'],
	[CHEAPEST, '--surface', 4.5, 'cheapest interval price at normal size'],
]

/** The price bands, which the two halves name differently for historical reasons. */
const bandPairs = (cheap, dear) => [
	[`--fare`, cheap, 3, 'fare figures on the cheap band (large text)'],
	[`--fare`, dear, 3, 'fare figures on the dear band (large text)'],
	[INK_MUTED, cheap, 4.5, 'cell metadata on the cheap band'],
	[INK_MUTED, dear, 4.5, 'cell metadata on the dear band'],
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
			['--fare', BOARD_BG, 3, 'fare figures on the board (large text)'],
			['--ink', BOARD_BG, 4.5, 'board text on the board'],
			[INK_MUTED, BOARD_BG, 4.5, 'board caption on the board'],
		],
	}]),
]

/**
 * The tokens both halves declare must hold the same value.
 *
 * This is the check that would have caught the light-mode price bands: they had
 * drifted while a comment in the site's CSS still claimed they were "exactly as
 * the app shades them". A shared name with two values is not a design system.
 */
const SHARED = [
	'--bg', '--surface', SURFACE_SUNKEN, '--ink', INK_MUTED,
	'--line', '--brand', '--brand-ink', '--accent', '--fare', CHEAPEST, CHEAPEST_WASH, '--danger',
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

const THEMES = [false, true]
const themeName = dark => dark ? 'dark' : 'light'

/** Checks every contrast pair of one surface in both themes; returns the failure count. */
const checkPairs = surface => {
	let failed = 0
	for (const dark of THEMES) {
		const tokens = readTokens(surface.css, dark)
		console.log(`\n${surface.name} - ${themeName(dark)} theme`)
		for (const [fg, bg, min, label] of surface.pairs) {
			const fgHex = tokens[fg]
			const bgHex = tokens[bg]
			if (!fgHex || !bgHex) {
				console.log(`  MISSING ${fg} or ${bg}`)
				failed++
				continue
			}
			const ratio = contrast(fgHex, bgHex)
			const ok = ratio >= min
			if (!ok) {
				failed++
			}
			console.log(`  ${ok ? 'pass' : 'FAIL'}  ${ratio.toFixed(2).padStart(5)}:1  (min ${min})  ${label}`)
		}
	}
	return failed
}

/** Checks that `css` declares every value of `palette` in both themes. */
const checkPalette = (css, palette) => {
	let failed = 0
	for (const dark of THEMES) {
		const theme = themeName(dark)
		const tokens = readTokens(css, dark)
		for (const [name, expected] of Object.entries(palette[theme])) {
			const actual = tokens[name]
			if (actual?.toLowerCase() === expected) {
				continue
			}
			console.log(`  FAIL  ${name} (${theme}): expected ${expected}, got ${actual ?? 'missing'}`)
			failed++
		}
	}
	return failed
}

const sameToken = (a, b) => Boolean(a && b) && a.toLowerCase() === b.toLowerCase()

const checkSharedTokens = (appCss, siteCss) => {
	let failed = 0
	for (const dark of THEMES) {
		const app = readTokens(appCss, dark)
		const site = readTokens(siteCss, dark)
		for (const name of SHARED) {
			const a = app[name]
			const b = site[name]
			if (sameToken(a, b)) {
				continue
			}
			console.log(`  FAIL  ${name} (${themeName(dark)}): app ${a ?? 'missing'} vs site ${b ?? 'missing'}`)
			failed++
		}
	}
	return failed
}

let failures = 0
for (const surface of SURFACES) {
	failures += checkPairs(surface)
}

console.log('\napp uses Palette B')
failures += checkPalette(APP_CSS, PALETTE_B)

if (SITE_CSS !== null) {
	console.log('\nsite uses Palette B surfaces')
	failures += checkPalette(SITE_CSS, SITE_PALETTE_B)

	console.log('\nshared tokens agree between app and site')
	failures += checkSharedTokens(APP_CSS, SITE_CSS)
	if (failures === 0) {
		console.log('  pass  all 13 shared tokens identical in both themes')
	}
}

console.log('\nbrand-hue guard (no DB red)')
for (const surface of SURFACES) {
	failures += checkBrandHue(surface)
}

console.log('\nundefined-token guard (every var() resolves)')
const SOURCES = [
	{ name: 'app', css: APP_CSS, srcDir: join(HERE, '..', 'src') },
	...(SITE_CSS === null ? [] : [{ name: 'site', css: SITE_CSS, srcDir: join(HERE, '..', '..', 'site', 'src') }]),
]
for (const source of SOURCES) {
	failures += checkUndefinedTokens(source)
}

console.log(failures === 0 ? '\nall contrast and brand checks passed' : `\n${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
