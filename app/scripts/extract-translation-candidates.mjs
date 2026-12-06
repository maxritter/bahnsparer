import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(resolve(process.cwd(), 'package.json'))
let loadedTypeScript
try {
	loadedTypeScript = require('typescript-compiler')
} catch {
	loadedTypeScript = require('typescript')
}
const ts = loadedTypeScript.default ?? loadedTypeScript

const SEMANTIC_PROPERTIES = new Set([
	'a',
	'alt',
	'answer',
	'connection',
	'caption',
	'compactLabel',
	'description',
	'detail',
	'eyebrow',
	'featureList',
	'headline',
	'intro',
	'jobTitle',
	'label',
	'legend',
	'mark',
	'message',
	'q',
	'question',
	'slogan',
	'text',
	'title',
	'word',
])
const SEMANTIC_VARIABLES =
	/(?:CHECKS|COLUMNS|CONTENT|DESCRIPTION|FAQ_ITEMS|FEATURES|FINDINGS|INDEPENDENCE|ITEMS|LINKS|PLATFORMS|RECEIPT|SECTIONS|SELLERS|STOPS|THRESHOLDS|TITLE)$/
const TRANSLATABLE_ATTRIBUTES = new Set(['alt', 'aria-label', 'caption', 'placeholder', 'title'])
const TRANSLATABLE_COMPONENT_PROPERTIES = new Set([...SEMANTIC_PROPERTIES, 'value'])

function isTranslatableJsxAttribute (node, sourceFile) {
	if (!ts.isJsxAttribute(node)) {
		return false
	}
	const name = node.name.getText(sourceFile)
	if (TRANSLATABLE_ATTRIBUTES.has(name)) {
		return true
	}
	const opening = node.parent.parent
	if (!ts.isJsxOpeningElement(opening) && !ts.isJsxSelfClosingElement(opening)) {
		return false
	}
	const tag = opening.tagName.getText(sourceFile)
	return /^[A-Z]/.test(tag) && TRANSLATABLE_COMPONENT_PROPERTIES.has(name)
}

function propertyName (node, sourceFile) {
	if (!ts.isPropertyAssignment(node)) {
		return null
	}
	return node.name.getText(sourceFile).replaceAll('"', '').replaceAll("'", '')
}

function isSemanticVariable (node) {
	return ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && SEMANTIC_VARIABLES.test(node.name.text)
}

/** The nearest property name or semantic variable above `node` decides; undefined walks on. */
function semanticVerdict (parent, sourceFile) {
	const name = propertyName(parent, sourceFile)
	if (name) {
		return SEMANTIC_PROPERTIES.has(name)
	}
	return isSemanticVariable(parent) ? true : undefined
}

/** The first defined verdict from `node`'s ancestors below the source file, or false. */
function nearestVerdict (node, sourceFile, verdict) {
	for (let parent = node.parent; parent && parent !== sourceFile; parent = parent.parent) {
		const result = verdict(parent, sourceFile)
		if (result !== undefined) {
			return result
		}
	}
	return false
}

function hasSemanticContext (node, sourceFile) {
	return nearestVerdict(node, sourceFile, semanticVerdict)
}

/** Comparisons and `in` checks use a string as a key, not as visible text. */
const NON_RENDERING_OPERATORS = new Set([
	ts.SyntaxKind.EqualsEqualsEqualsToken,
	ts.SyntaxKind.EqualsEqualsToken,
	ts.SyntaxKind.ExclamationEqualsEqualsToken,
	ts.SyntaxKind.ExclamationEqualsToken,
	ts.SyntaxKind.InKeyword,
])

function renderVerdict (parent, sourceFile) {
	if (ts.isJsxAttribute(parent)) {
		return isTranslatableJsxAttribute(parent, sourceFile)
	}
	if (ts.isBinaryExpression(parent) && NON_RENDERING_OPERATORS.has(parent.operatorToken.kind)) {
		return false
	}
	if (ts.isJsxExpression(parent)) {
		return ts.isJsxAttribute(parent.parent) ? isTranslatableJsxAttribute(parent.parent, sourceFile) : true
	}
	if (ts.isFunctionLike(parent) || ts.isVariableStatement(parent)) {
		return false
	}
	return undefined
}

function isRenderedExpression (node, sourceFile) {
	return nearestVerdict(node, sourceFile, renderVerdict)
}

function normalized (value) {
	return value.replaceAll(/\s+/g, ' ').trim()
}

function isVisibleString (node, sourceFile) {
	if (isRenderedExpression(node, sourceFile)) {
		return true
	}
	const isTranslatedAttribute =
		ts.isJsxAttribute(node.parent) && isTranslatableJsxAttribute(node.parent, sourceFile)
	return isTranslatedAttribute || hasSemanticContext(node, sourceFile)
}

async function extract (file) {
	const source = await readFile(file, 'utf8')
	const sourceFile = ts.createSourceFile(
		file,
		source,
		ts.ScriptTarget.Latest,
		true,
		file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
	)
	const candidates = []

	function add (value, node) {
		const message = normalized(value)
		if (!message || !/[A-Za-z\u00c4\u00d6\u00dc\u00e4\u00f6\u00fc\u00df]/.test(message)) {
			return
		}
		candidates.push({
			file,
			line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
			message,
		})
	}

	function visit (node) {
		if (ts.isJsxText(node)) {
			add(node.text, node)
		} else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
			if (isVisibleString(node, sourceFile)) {
				add(node.text, node)
			}
		} else if (ts.isTemplateExpression(node) && hasSemanticContext(node, sourceFile)) {
			add(node.head.text, node)
			for (const span of node.templateSpans) {
				add(span.literal.text, span.literal)
			}
		}
		ts.forEachChild(node, visit)
	}

	visit(sourceFile)
	return candidates
}

/** Extract deduplicated visitor-facing source strings from TypeScript and TSX files. */
export async function extractTranslationCandidates (files) {
	const seen = new Set()
	const candidates = []
	for (const file of files) {
		for (const candidate of await extract(file)) {
			if (seen.has(candidate.message)) {
				continue
			}
			seen.add(candidate.message)
			candidates.push(candidate)
		}
	}
	return candidates
}

async function main () {
	const files = process.argv.slice(2)
	if (files.length === 0) {
		throw new Error('Pass one or more TypeScript or TSX files')
	}

	const candidates = await extractTranslationCandidates(files)
	for (const candidate of candidates) {
		console.log(`${candidate.file}:${candidate.line}\t${JSON.stringify(candidate.message)}`)
	}
	console.error(`COUNT ${candidates.length}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	await main()
}
