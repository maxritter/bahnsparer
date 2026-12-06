import type { XmlTag } from './seller-fx-xml.js'

const NAME = '[A-Za-z_][A-Za-z0-9_.:-]*'
const XML_NAME = new RegExp(`^${NAME}`)
// One attribute preceded by whitespace; used sticky so attributes must be consecutive.
const ATTRIBUTE = String.raw`\s+(${NAME})\s*=\s*(?:"([^"]*)"|'([^']*)')`
const BLANK = /^\s*$/
const CLOSING_TAG = new RegExp(String.raw`^\/(${NAME})\s*$`)
const SELF_CLOSING_MARK = /\/\s*$/

export const xmlEntitiesAreValid = (value: string): boolean =>
	!value.replaceAll(/&(?:amp|lt|gt|apos|quot|#\d+|#x[0-9A-Fa-f]+);/g, '').includes('&')

const attributeValueIsValid = (value: string): boolean =>
	!value.includes('<') && xmlEntitiesAreValid(value)

/** Whitespace-separated, uniquely named and quoted attributes; anything else rejects the tag. */
const parseAttributes = (source: string): Record<string, string> | null => {
	const pattern = new RegExp(ATTRIBUTE, 'y')
	const matches: RegExpExecArray[] = []
	let consumed = 0
	for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
		matches.push(match)
		consumed = pattern.lastIndex
	}
	if (!BLANK.test(source.slice(consumed))) {
		return null
	}
	const attributes: Record<string, string> = {}
	for (const [, name, doubleQuoted, singleQuoted] of matches) {
		const value = doubleQuoted ?? singleQuoted ?? ''
		if (Object.hasOwn(attributes, name) || !attributeValueIsValid(value)) {
			return null
		}
		attributes[name] = value
	}
	return attributes
}

const isQuote = (character: string): boolean => character === '"' || character === '\''

/**
 * Index of the '>' that ends the tag starting at start, or -1. Quoted attribute
 * values may contain '<' and '>'; an unquoted '<' ends the scan.
 */
export const findTagEnd = (xml: string, start: number): number => {
	let cursor = start + 1
	while (cursor < xml.length) {
		const character = xml[cursor]
		if (character === '>') {
			return cursor
		}
		if (character === '<') {
			return -1
		}
		if (isQuote(character)) {
			const closingQuote = xml.indexOf(character, cursor + 1)
			if (closingQuote < 0) {
				return -1
			}
			cursor = closingQuote
		}
		cursor += 1
	}
	return -1
}

/** An end tag must close the innermost open element. */
export const closingTag = (inner: string, stack: string[]): XmlTag | null => {
	const match = CLOSING_TAG.exec(inner)
	// Text that is not an end tag must leave the open-element stack untouched.
	if (match === null) {
		return null
	}
	if (stack.pop() !== match[1]) {
		return null
	}
	return { kind: 'close', name: match[1], attributes: {}, depth: stack.length }
}

export const openingTag = (inner: string, depth: number): XmlTag | null => {
	const selfClosing = SELF_CLOSING_MARK.test(inner)
	const content = inner.replace(SELF_CLOSING_MARK, '')
	const name = XML_NAME.exec(content)?.[0]
	if (!name) {
		return null
	}
	const attributes = parseAttributes(content.slice(name.length))
	return attributes ? { kind: selfClosing ? 'self' : 'open', name, attributes, depth } : null
}
