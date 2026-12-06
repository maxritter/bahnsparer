// The brand-hue and undefined-token guards of check-contrast.mjs.

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { hue, isDbRed, readTokens, saturation } from './check-contrast-colour.mjs'

const THEMES = [false, true]
const themeName = dark => dark ? 'dark' : 'light'

const BRANDISH = new Set(['--brand', '--accent', '--fare', '--cheapest'])

export const checkBrandHue = surface => {
	let failed = 0
	for (const dark of THEMES) {
		const tokens = readTokens(surface.css, dark)
		const where = `${surface.name}/${themeName(dark)}`
		for (const [name, value] of Object.entries(tokens).filter(([token]) => BRANDISH.has(token))) {
			const h = hue(value)
			if (isDbRed(value)) {
				console.log(`  FAIL  ${name} ${value} in ${where} is hue ${h.toFixed(0)} - too close to DB red`)
				failed++
			} else {
				console.log(`  pass  ${name} ${value} (${where}) hue ${h.toFixed(0)} sat ${saturation(value).toFixed(2)}`)
			}
		}
	}
	return failed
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
			for (const token of inlineTokens(path)) {
				found.add(token)
			}
		} else if (/\.(tsx?|css)$/.test(entry.name)) {
			for (const match of readFileSync(path, 'utf8').matchAll(/["'](--[\w-]+)["']\s*:/g)) {
				found.add(match[1])
			}
		}
	}
	return found
}

export const checkUndefinedTokens = ({ name, css, srcDir }) => {
	const defined = new Set([...css.matchAll(/(?<![\w-])(--[\w-]+)\s*:/g)].map(match => match[1]))
	for (const token of inlineTokens(srcDir)) {
		defined.add(token)
	}
	// Only fallback-less references: var(--x, y) has said what to do when --x
	// is absent, so it is a deliberate choice rather than a broken one.
	const missing = [...new Set(
		[...css.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)].map(match => match[1])
			.filter(token => !defined.has(token)),
	)].sort()
	if (missing.length === 0) {
		console.log(`  pass  ${name}: every var() reference resolves to a defined token`)
	}
	for (const token of missing) {
		console.log(`  FAIL  ${name}: var(${token}) is referenced but the token is defined nowhere`)
	}
	return missing.length
}
