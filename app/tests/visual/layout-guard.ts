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

interface HorizontalBox {
	left: number
	right: number
}

interface LineBox extends HorizontalBox {
	top: number
	bottom: number
}

interface RenderedTextLine {
	element: HTMLElement
	path: string
	text: string
	boundary: HTMLElement
	flowParent: HTMLElement | null
	rect: LineBox
}

interface LayoutScanOptions {
	tolerance: number
	boundarySelector: string
}

interface LayoutScan extends LayoutScanOptions {
	root: HTMLElement
	viewport: HorizontalBox
	result: LayoutOverflow[]
	renderedText: RenderedTextLine[]
	fragmentedWords: Set<string>
}

interface TextOwner {
	element: HTMLElement
	owner: HTMLElement | null
	textBoundary: HorizontalBox
}

const SCAN_OPTIONS: LayoutScanOptions = {
	tolerance: 1.5,
	boundarySelector: [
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
	].join(','),
}

// Everything from here to BROWSER_FUNCTIONS runs inside the page. Each function
// is sent as source, so it may only use DOM globals and the other functions in
// that list.

function describeElement(element: Element): string {
	const id = element.id ? `#${element.id}` : ''
	const classes = [...element.classList].slice(0, 3).map(name => `.${name}`).join('')
	return `${element.tagName.toLowerCase()}${id}${classes}`
}

function excerptText(text: string): string {
	return text.trim().replaceAll(/\s+/g, ' ').slice(0, 100)
}

function hasArea(rect: DOMRect): boolean {
	return rect.width > 0 && rect.height > 0
}

function boundaryFields(owner: HTMLElement | null, box: HorizontalBox): Pick<LayoutOverflow, 'boundary' | 'boundaryLeft' | 'boundaryRight'> {
	return {
		boundary: owner ? describeElement(owner) : 'viewport',
		boundaryLeft: Math.round(box.left),
		boundaryRight: Math.round(box.right),
	}
}

function isOutside(rect: HorizontalBox, boundary: HorizontalBox, tolerance: number): boolean {
	return rect.left < boundary.left - tolerance || rect.right > boundary.right + tolerance
}

function isHiddenInClosedDetails(element: HTMLElement): boolean {
	// Browser geometry can still expose descendants of a closed <details>
	// even though only its direct <summary> is painted. Counting those hidden
	// nodes creates collisions with the summary and with following content.
	const closedDetails = element.parentElement?.closest<HTMLDetailsElement>('details:not([open])')
	if (!closedDetails) {
		return false
	}
	const visibleSummary = element.closest<HTMLElement>('summary')
	return !visibleSummary || visibleSummary.parentElement !== closedDetails
}

function isExposed(element: HTMLElement): boolean {
	return !element.hidden
		&& element.getAttribute('aria-hidden') !== 'true'
		&& !element.classList.contains('sr-only')
}

function isPainted(style: CSSStyleDeclaration): boolean {
	return style.display !== 'none'
		&& style.visibility !== 'hidden'
		&& style.opacity !== '0'
}

function isVisible(element: HTMLElement): boolean {
	if (isHiddenInClosedDetails(element)) {
		return false
	}
	return isExposed(element)
		&& isPainted(getComputedStyle(element))
		&& hasArea(element.getBoundingClientRect())
}

function scrollsHorizontally(element: HTMLElement): boolean {
	const overflowX = getComputedStyle(element).overflowX
	const scrollable = overflowX === 'auto' || overflowX === 'scroll'
	return scrollable && element.scrollWidth > element.clientWidth + 1
}

function isInsideIntentionalScroller(element: HTMLElement, root: HTMLElement): boolean {
	for (let current = element.parentElement; current && current !== root.parentElement; current = current.parentElement) {
		if (current.hasAttribute('data-allow-horizontal-overflow') || scrollsHorizontally(current)) {
			return true
		}
	}
	return false
}

function textRange(node: Node, start: number, end: number): Range {
	const range = document.createRange()
	range.setStart(node, start)
	range.setEnd(node, end)
	return range
}

/** The painted line boxes of one word, one per visual line. */
function wordLineRects(node: Node, start: number, length: number, tolerance: number): DOMRect[] {
	return [...textRange(node, start, start + length).getClientRects()]
		.filter(rect => hasArea(rect))
		.filter((rect, index, all) => all.findIndex(candidate =>
			Math.abs(candidate.top - rect.top) <= tolerance) === index)
}

function reportFragmentedWords(scan: LayoutScan, context: TextOwner, node: Node, content: string): void {
	for (const match of content.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}\u00ad-]*/gu)) {
		const word = match[0]
		const wordStart = match.index
		if (word.length < 5 || wordStart === undefined) {
			continue
		}
		const wordLines = wordLineRects(node, wordStart, word.length, scan.tolerance)
		if (wordLines.length <= 2) {
			continue
		}
		const key = `${describeElement(context.element)}|${word}|${Math.round(wordLines[0].top)}`
		if (scan.fragmentedWords.has(key)) {
			continue
		}
		scan.fragmentedWords.add(key)
		scan.result.push({
			kind: 'fragmentation',
			path: describeElement(context.element),
			text: word,
			left: Math.round(Math.min(...wordLines.map(rect => rect.left))),
			right: Math.round(Math.max(...wordLines.map(rect => rect.right))),
			...boundaryFields(context.owner, context.textBoundary),
		})
	}
}

function flowsInline(element: HTMLElement): boolean {
	const style = getComputedStyle(element)
	return style.display === 'inline' && style.position === 'static'
}

function laysOutChildren(element: HTMLElement): boolean {
	const display = getComputedStyle(element).display
	return display.includes('flex') || display.includes('grid')
}

/** The block an inline text run flows in, unless flex or grid places it. */
function inlineFlowParent(element: HTMLElement): HTMLElement | null {
	const parent = element.parentElement
	if (!parent || !flowsInline(element) || laysOutChildren(parent)) {
		return null
	}
	return parent
}

function recordRenderedText(scan: LayoutScan, context: TextOwner, rects: DOMRect[], content: string): void {
	const { element, owner } = context
	if (!owner || element.closest('[data-allow-text-overlap]')) {
		return
	}
	const flowParent = inlineFlowParent(element)
	for (const rect of rects) {
		scan.renderedText.push({
			element,
			path: describeElement(element),
			text: excerptText(content),
			boundary: owner,
			flowParent,
			rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
		})
	}
}

function reportEscapedText(scan: LayoutScan, context: TextOwner, rects: DOMRect[], content: string): void {
	const escaped = rects.find(rect =>
		isOutside(rect, scan.viewport, scan.tolerance) || isOutside(rect, context.textBoundary, scan.tolerance),
	)
	if (!escaped) {
		return
	}
	scan.result.push({
		kind: 'text',
		path: describeElement(context.element),
		text: excerptText(content),
		left: Math.round(escaped.left),
		right: Math.round(escaped.right),
		...boundaryFields(context.owner, context.textBoundary),
	})
}

function scanTextNode(scan: LayoutScan, context: TextOwner, node: ChildNode): void {
	const content = node.nodeType === Node.TEXT_NODE ? node.textContent ?? '' : ''
	const start = content.length - content.trimStart().length
	const end = content.trimEnd().length
	if (start >= end) {
		return
	}
	const rects = [...textRange(node, start, end).getClientRects()].filter(rect => hasArea(rect))
	reportFragmentedWords(scan, context, node, content)
	recordRenderedText(scan, context, rects, content)
	reportEscapedText(scan, context, rects, content)
}

function reportViewportOverflow(scan: LayoutScan, element: HTMLElement): void {
	const rect = element.getBoundingClientRect()
	if (!isOutside(rect, scan.viewport, scan.tolerance)) {
		return
	}
	scan.result.push({
		kind: 'element',
		path: describeElement(element),
		text: excerptText(element.textContent ?? ''),
		left: Math.round(rect.left),
		right: Math.round(rect.right),
		...boundaryFields(null, scan.viewport),
	})
}

function scanElement(scan: LayoutScan, element: HTMLElement): void {
	if (!isVisible(element) || isInsideIntentionalScroller(element, scan.root)) {
		return
	}
	reportViewportOverflow(scan, element)
	const owner = element.closest<HTMLElement>(scan.boundarySelector)
	const ownerRect = owner?.getBoundingClientRect()
	const textBoundary = ownerRect ? { left: ownerRect.left, right: ownerRect.right } : scan.viewport
	const context: TextOwner = { element, owner, textBoundary }
	for (const node of element.childNodes) {
		scanTextNode(scan, context, node)
	}
}

function canCollide(left: RenderedTextLine, right: RenderedTextLine): boolean {
	if (left.boundary !== right.boundary || left.element === right.element) {
		return false
	}
	if (left.element.contains(right.element) || right.element.contains(left.element)) {
		return false
	}
	return !left.flowParent || left.flowParent !== right.flowParent
}

function sharesTextLine(left: LineBox, right: LineBox, tolerance: number): boolean {
	const overlapHeight = Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top)
	const shorterLine = Math.min(left.bottom - left.top, right.bottom - right.top)
	const centerDistance = Math.abs((left.top + left.bottom) / 2 - (right.top + right.bottom) / 2)
	// Adjacent lines from different font sizes can have line boxes that
	// overlap by a few pixels without painting glyphs on top of each other.
	// A real same-line collision covers most of the shorter text line and
	// shares the same vertical centre/baseline.
	if (overlapHeight <= tolerance || overlapHeight / shorterLine < 0.5) {
		return false
	}
	return centerDistance <= Math.max(tolerance, shorterLine * 0.2)
}

/** The horizontal overlap of two lines painted on top of each other, if any. */
function lineCollision(left: LineBox, right: LineBox, tolerance: number): HorizontalBox | null {
	const overlap = { left: Math.max(left.left, right.left), right: Math.min(left.right, right.right) }
	if (overlap.right - overlap.left <= tolerance || !sharesTextLine(left, right, tolerance)) {
		return null
	}
	return overlap
}

function reportCollision(scan: LayoutScan, seen: Set<string>, left: RenderedTextLine, right: RenderedTextLine): void {
	if (!canCollide(left, right)) {
		return
	}
	const overlap = lineCollision(left.rect, right.rect, scan.tolerance)
	if (!overlap) {
		return
	}
	const key = `${left.path}|${left.text}|${right.path}|${right.text}`
	if (seen.has(key)) {
		return
	}
	seen.add(key)
	scan.result.push({
		kind: 'collision',
		path: left.path,
		text: `${left.text} \u2194 ${right.text}`,
		left: Math.round(overlap.left),
		right: Math.round(overlap.right),
		...boundaryFields(left.boundary, left.boundary.getBoundingClientRect()),
	})
}

function reportCollisions(scan: LayoutScan): void {
	const seen = new Set<string>()
	const lines = scan.renderedText
	for (let first = 0; first < lines.length; first++) {
		for (let second = first + 1; second < lines.length; second++) {
			reportCollision(scan, seen, lines[first], lines[second])
		}
	}
}

function scanLayout(options: LayoutScanOptions): LayoutOverflow[] {
	// A modal dialog makes the document behind it inert. Inspecting both layers as
	// one surface reports intentional backdrop overlap as colliding text.
	const root = document.querySelector<HTMLElement>('dialog[open]')
		?? document.querySelector<HTMLElement>('#root')
		?? document.body
	const scan: LayoutScan = {
		...options,
		root,
		viewport: { left: 0, right: document.documentElement.clientWidth },
		result: [],
		renderedText: [],
		fragmentedWords: new Set<string>(),
	}
	for (const element of [root, ...root.querySelectorAll<HTMLElement>('*')]) {
		scanElement(scan, element)
	}
	// Pixel baselines can accidentally bless two labels painted on top of each
	// other: both still fit inside their card, so a plain overflow check cannot
	// see the failure. Compare rendered text lines that share the same UI surface.
	// Restricting the comparison to one explicit surface avoids treating a modal
	// and the intentionally obscured page behind it as a collision.
	reportCollisions(scan)
	return scan.result
}

// Playwright serializes only the function it evaluates, so the scanner and its
// helpers travel as source and are declared together in the page.
const BROWSER_FUNCTIONS = [
	describeElement, excerptText, hasArea, boundaryFields, isOutside,
	isHiddenInClosedDetails, isExposed, isPainted, isVisible, scrollsHorizontally,
	isInsideIntentionalScroller, textRange, wordLineRects, reportFragmentedWords,
	flowsInline, laysOutChildren, inlineFlowParent, recordRenderedText,
	reportEscapedText, scanTextNode, reportViewportOverflow, scanElement,
	canCollide, sharesTextLine, lineCollision, reportCollision, reportCollisions,
	scanLayout,
]

const layoutScanScript = (options: LayoutScanOptions): string => `(() => {
${BROWSER_FUNCTIONS.map(String).join('\n')}
return scanLayout(${JSON.stringify(options)})
})()`

/** Find visible content that escapes, collides, or fragments inside its UI surface. */
export const collectHorizontalOverflows = async (page: Page): Promise<LayoutOverflow[]> =>
	page.evaluate<LayoutOverflow[]>(layoutScanScript(SCAN_OPTIONS))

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
