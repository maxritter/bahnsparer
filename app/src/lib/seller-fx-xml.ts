import { closingTag, findTagEnd, openingTag, xmlEntitiesAreValid } from './seller-fx-xml-tag.js'

/** One start, end or empty-element tag with its nesting depth. */
export interface XmlTag {
	kind: 'open' | 'close' | 'self'
	name: string
	attributes: Record<string, string>
	depth: number
}

interface TokenizerState {
	tags: XmlTag[]
	stack: string[]
	rootCount: number
}

const INVALID = -1

/** Character data is allowed only inside the root element and must use known entities. */
const textIsValid = (text: string, stack: readonly string[]): boolean =>
	(stack.length > 0 || text.trim().length === 0) && xmlEntitiesAreValid(text)

const commentEnd = (xml: string, start: number): number => {
	const end = xml.indexOf('-->', start + 4)
	return end < 0 || xml.slice(start + 4, end).includes('--') ? INVALID : end + 3
}

const instructionEnd = (xml: string, start: number): number => {
	const end = xml.indexOf('?>', start + 2)
	return end < 0 ? INVALID : end + 2
}

/** Where skipped markup ends, INVALID for unsupported markup, or null for an element tag. */
const skippedMarkupEnd = (xml: string, start: number): number | null => {
	if (xml.startsWith('<!--', start)) {
		return commentEnd(xml, start)
	}
	if (xml.startsWith('<?', start)) {
		return instructionEnd(xml, start)
	}
	return xml.startsWith('<!', start) ? INVALID : null
}

/** A document has exactly one root element. */
const acceptsRoot = (tag: XmlTag, state: TokenizerState): boolean => {
	if (tag.kind === 'close' || tag.depth > 0) {
		return true
	}
	state.rootCount += 1
	return state.rootCount <= 1
}

const readTag = (inner: string, state: TokenizerState): boolean => {
	const tag = inner.startsWith('/')
		? closingTag(inner, state.stack)
		: openingTag(inner, state.stack.length)
	if (!tag || !acceptsRoot(tag, state)) {
		return false
	}
	state.tags.push(tag)
	if (tag.kind === 'open') {
		state.stack.push(tag.name)
	}
	return true
}

const elementEnd = (xml: string, start: number, state: TokenizerState): number => {
	const end = findTagEnd(xml, start)
	if (end < 0) {
		return INVALID
	}
	return readTag(xml.slice(start + 1, end), state) ? end + 1 : INVALID
}

/** Consume the text and markup that start at cursor; returns the next cursor or INVALID. */
const readNext = (xml: string, cursor: number, state: TokenizerState): number => {
	const start = xml.indexOf('<', cursor)
	const textEnd = start < 0 ? xml.length : start
	if (!textIsValid(xml.slice(cursor, textEnd), state.stack)) {
		return INVALID
	}
	if (start < 0) {
		return xml.length
	}
	return skippedMarkupEnd(xml, start) ?? elementEnd(xml, start, state)
}

/** Tokenize a small, well-formed XML document; any unsupported construct yields null. */
export const tokenizeXml = (xml: string): XmlTag[] | null => {
	const state: TokenizerState = { tags: [], stack: [], rootCount: 0 }
	let cursor = 0
	while (cursor < xml.length) {
		cursor = readNext(xml, cursor, state)
		if (cursor < 0) {
			return null
		}
	}
	return state.stack.length === 0 && state.rootCount === 1 && state.tags.length > 0 ? state.tags : null
}
