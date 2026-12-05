import { expect, type Page } from '@playwright/test'

export interface LayoutOverflow {
	kind: 'element' | 'text' | 'collision' | 'fragmentation'
	path: string
	text: string
	left: number
	right: number
	boundary: string
	boundaryLeft: number
	boundaryRight: number
}

/** Find visible content that escapes, collides, or fragments inside its UI surface. */
export const collectHorizontalOverflows = async (page: Page): Promise<LayoutOverflow[]> => page.evaluate(() => {
	// A modal dialog makes the document behind it inert. Inspecting both layers as
	// one surface reports intentional backdrop overlap as colliding text.
	const root = document.querySelector<HTMLElement>('dialog[open]')
		?? document.querySelector<HTMLElement>('#root')
		?? document.body
	const viewport = { left: 0, right: document.documentElement.clientWidth }
	const tolerance = 1.5
	const boundarySelector = [
		'[data-layout-boundary]',
		'[role="dialog"]',
		'.onboarding-panel',
		'.connection',
		'.connection-metrics',
		'.overview-card',
		'.journey-row',
		'.watch-card',
		'.watch-row',
		'.card',
		'.sheet',
		'button',
		'summary',
		'label',
		'fieldset',
		'article',
	].join(',')

	const describe = (element: Element): string => {
		const id = element.id ? `#${element.id}` : ''
		const classes = [...element.classList].slice(0, 3).map(name => `.${name}`).join('')
		return `${element.tagName.toLowerCase()}${id}${classes}`
	}
	const excerpt = (element: Element): string => (element.textContent ?? '')
		.trim()
		.replace(/\s+/g, ' ')
		.slice(0, 100)
	const isVisible = (element: HTMLElement): boolean => {
		// Browser geometry can still expose descendants of a closed <details>
		// even though only its direct <summary> is painted. Counting those hidden
		// nodes creates collisions with the summary and with following content.
		const closedDetails = element.parentElement?.closest<HTMLDetailsElement>('details:not([open])')
		if (closedDetails) {
			const visibleSummary = element.closest<HTMLElement>('summary')
			if (!visibleSummary || visibleSummary.parentElement !== closedDetails) return false
		}
		const style = getComputedStyle(element)
		const rect = element.getBoundingClientRect()
		return !element.hidden
			&& element.getAttribute('aria-hidden') !== 'true'
			&& !element.classList.contains('sr-only')
			&& style.display !== 'none'
			&& style.visibility !== 'hidden'
			&& style.opacity !== '0'
			&& rect.width > 0
			&& rect.height > 0
	}
	const isInsideIntentionalScroller = (element: HTMLElement): boolean => {
		for (let current = element.parentElement; current && current !== root.parentElement; current = current.parentElement) {
			if (current.hasAttribute('data-allow-horizontal-overflow')) return true
			const overflowX = getComputedStyle(current).overflowX
			if ((overflowX === 'auto' || overflowX === 'scroll') && current.scrollWidth > current.clientWidth + 1) return true
		}
		return false
	}
	const outside = (rect: DOMRect, boundary: { left: number, right: number }): boolean =>
		rect.left < boundary.left - tolerance || rect.right > boundary.right + tolerance
	const result: LayoutOverflow[] = []
	const renderedText: Array<{
		element: HTMLElement
		path: string
		text: string
		boundary: HTMLElement
		flowParent: HTMLElement | null
		rect: { left: number, right: number, top: number, bottom: number }
	}> = []
	const fragmentedWords = new Set<string>()

	for (const element of [root, ...root.querySelectorAll<HTMLElement>('*')]) {
		if (!isVisible(element) || isInsideIntentionalScroller(element)) continue
		const elementRect = element.getBoundingClientRect()
		if (outside(elementRect, viewport)) {
			result.push({
				kind: 'element',
				path: describe(element),
				text: excerpt(element),
				left: Math.round(elementRect.left),
				right: Math.round(elementRect.right),
				boundary: 'viewport',
				boundaryLeft: viewport.left,
				boundaryRight: viewport.right,
			})
		}

		const owner = element.closest<HTMLElement>(boundarySelector)
		const ownerRect = owner?.getBoundingClientRect() ?? viewport
		const textBoundary = owner
			? { left: ownerRect.left, right: ownerRect.right }
			: viewport
		for (const node of element.childNodes) {
			if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue
			const content = node.textContent
			const start = content.length - content.trimStart().length
			const end = content.trimEnd().length
			if (start >= end) continue
			const range = document.createRange()
			range.setStart(node, start)
			range.setEnd(node, end)
			const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0)
			for (const match of content.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}\u00ad-]*/gu)) {
				const word = match[0]
				const wordStart = match.index
				if (word.length < 5 || wordStart === undefined) continue
				const wordRange = document.createRange()
				wordRange.setStart(node, wordStart)
				wordRange.setEnd(node, wordStart + word.length)
				const wordLines = [...wordRange.getClientRects()]
					.filter(rect => rect.width > 0 && rect.height > 0)
					.filter((rect, index, all) => all.findIndex(candidate =>
						Math.abs(candidate.top - rect.top) <= tolerance) === index)
				if (wordLines.length <= 2) continue
				const key = `${describe(element)}|${word}|${Math.round(wordLines[0].top)}`
				if (fragmentedWords.has(key)) continue
				fragmentedWords.add(key)
				result.push({
					kind: 'fragmentation',
					path: describe(element),
					text: word,
					left: Math.round(Math.min(...wordLines.map(rect => rect.left))),
					right: Math.round(Math.max(...wordLines.map(rect => rect.right))),
					boundary: owner ? describe(owner) : 'viewport',
					boundaryLeft: Math.round(textBoundary.left),
					boundaryRight: Math.round(textBoundary.right),
				})
			}
			if (owner && !element.closest('[data-allow-text-overlap]')) {
				const style = getComputedStyle(element)
				const parent = element.parentElement
				const parentDisplay = parent ? getComputedStyle(parent).display : ''
				const flowParent = style.display === 'inline'
					&& style.position === 'static'
					&& parent
					&& !parentDisplay.includes('flex')
					&& !parentDisplay.includes('grid')
					? parent
					: null
				for (const rect of rects) {
					renderedText.push({
						element,
						path: describe(element),
						text: content.slice(start, end).replace(/\s+/g, ' ').slice(0, 100),
						boundary: owner,
						flowParent,
						rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
					})
				}
			}
			const escaped = rects.find(rect =>
				outside(rect, viewport) || outside(rect, textBoundary),
			)
			if (!escaped) continue
			result.push({
				kind: 'text',
				path: describe(element),
				text: node.textContent.trim().replace(/\s+/g, ' ').slice(0, 100),
				left: Math.round(escaped.left),
				right: Math.round(escaped.right),
				boundary: owner ? describe(owner) : 'viewport',
				boundaryLeft: Math.round(textBoundary.left),
				boundaryRight: Math.round(textBoundary.right),
			})
		}
	}

	// Pixel baselines can accidentally bless two labels painted on top of each
	// other: both still fit inside their card, so a plain overflow check cannot
	// see the failure. Compare rendered text lines that share the same UI surface.
	// Restricting the comparison to one explicit surface avoids treating a modal
	// and the intentionally obscured page behind it as a collision.
	const collisions = new Set<string>()
	for (let first = 0; first < renderedText.length; first++) {
		const left = renderedText[first]
		for (let second = first + 1; second < renderedText.length; second++) {
			const right = renderedText[second]
			if (left.boundary !== right.boundary || left.element === right.element) continue
			if (left.element.contains(right.element) || right.element.contains(left.element)) continue
			if (left.flowParent && left.flowParent === right.flowParent) continue
			const overlapLeft = Math.max(left.rect.left, right.rect.left)
			const overlapRight = Math.min(left.rect.right, right.rect.right)
			const overlapTop = Math.max(left.rect.top, right.rect.top)
			const overlapBottom = Math.min(left.rect.bottom, right.rect.bottom)
			const overlapHeight = overlapBottom - overlapTop
			const shorterLine = Math.min(
				left.rect.bottom - left.rect.top,
				right.rect.bottom - right.rect.top,
			)
			const centerDistance = Math.abs(
				(left.rect.top + left.rect.bottom) / 2
				- (right.rect.top + right.rect.bottom) / 2,
			)
			// Adjacent lines from different font sizes can have line boxes that
			// overlap by a few pixels without painting glyphs on top of each other.
			// A real same-line collision covers most of the shorter text line and
			// shares the same vertical centre/baseline.
			if (overlapRight - overlapLeft <= tolerance
				|| overlapHeight <= tolerance
				|| overlapHeight / shorterLine < 0.5
				|| centerDistance > Math.max(tolerance, shorterLine * 0.2)) continue
			const key = `${left.path}|${left.text}|${right.path}|${right.text}`
			if (collisions.has(key)) continue
			collisions.add(key)
			const boundaryRect = left.boundary.getBoundingClientRect()
			result.push({
				kind: 'collision',
				path: left.path,
				text: `${left.text} \u2194 ${right.text}`,
				left: Math.round(overlapLeft),
				right: Math.round(overlapRight),
				boundary: describe(left.boundary),
				boundaryLeft: Math.round(boundaryRect.left),
				boundaryRight: Math.round(boundaryRect.right),
			})
		}
	}

	return result
})

/** Assert geometry before accepting a visual baseline. */
export const expectNoHorizontalOverflow = async (page: Page, screen: string): Promise<void> => {
	const overflows = await collectHorizontalOverflows(page)
	expect(overflows, `${screen} contains escaped, colliding, or over-fragmented content`).toEqual([])
}

/** Take a screenshot only after its visible geometry passes. */
export const expectSafeScreenshot = async (page: Page, name: string): Promise<void> => {
	await expectNoHorizontalOverflow(page, name)
	// Collect every state in this flow; mismatches still fail the test.
	await expect.soft(page).toHaveScreenshot(name)
}
