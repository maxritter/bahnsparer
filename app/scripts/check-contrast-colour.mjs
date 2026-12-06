// Palette parsing and colour maths for check-contrast.mjs.

/**
 * Every `selector { body }` block without nested braces, in source order. The
 * same blocks as matching /([^{}]+)\{([^{}]*)\}/g, found in one linear pass.
 */
const cssBlocks = css => {
	const parts = css.split(/([{}])/)
	const blocks = []
	// parts alternate text, brace, text, brace, ...: text at even indices.
	for (let index = 0; index + 3 < parts.length; index += 2) {
		const [selector, open, body, close] = parts.slice(index, index + 4)
		if (selector !== '' && open === '{' && close === '}') {
			blocks.push({ selector, body })
			index += 2
		}
	}
	return blocks
}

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
export const readTokens = (css, dark) => {
	const tokens = {}
	const palettes = cssBlocks(css)
		.filter(({ selector, body }) => /--bg:\s*#/.test(body) && /dark/.test(selector) === dark)
	if (palettes.length === 0) {
		throw new Error(`no ${dark ? 'dark' : 'light'} palette block found - the selectors must have changed`)
	}
	for (const { body } of palettes) {
		for (const [, name, value] of body.matchAll(/(?<![\w-])(--[\w-]+):\s*(#[0-9a-fA-F]{3,8}|transparent|rgb\([^;]+\))\s*;/g)) {
			tokens[name] = value
		}
	}
	return tokens
}

export const toRgb = (hex) => {
	let h = hex.replace('#', '')
	if (h.length === 3) {
		h = h.split('').map(c => c + c).join('')
	}
	return [0, 2, 4].map(i => Number.parseInt(h.slice(i, i + 2), 16))
}

const relativeLuminance = (hex) => {
	const [r, g, b] = toRgb(hex).map(v => {
		const s = v / 255
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
	})
	return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export const contrast = (a, b) => {
	const [l1, l2] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x)
	return (l1 + 0.05) / (l2 + 0.05)
}

export const hue = (hex) => {
	const [r, g, b] = toRgb(hex).map(v => v / 255)
	const max = Math.max(r, g, b)
	const min = Math.min(r, g, b)
	if (max === min) {
		return 0
	}
	const d = max - min
	let h
	if (max === r) {
		h = ((g - b) / d) % 6
	} else if (max === g) {
		h = (b - r) / d + 2
	} else {
		h = (r - g) / d + 4
	}
	return (h * 60 + 360) % 360
}

export const saturation = (hex) => {
	const [r, g, b] = toRgb(hex)
	return (Math.max(r, g, b) - Math.min(r, g, b)) / 255
}

// The palette must not drift toward DB red. See the brand/legal rule.
const RED_HUE_MIN = 345
const RED_HUE_MAX = 15

/** A saturated colour whose hue sits in the DB-red band. */
export const isDbRed = (hex) => {
	const h = hue(hex)
	return saturation(hex) > 0.15 && (h >= RED_HUE_MIN || h <= RED_HUE_MAX)
}
