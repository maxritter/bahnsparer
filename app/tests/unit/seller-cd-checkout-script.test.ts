import { createContext, runInContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { CD_BASE_PATH, type CdWebInput } from '../../src/lib/seller-cd-checkout-input.js'
import { cdPageScript } from '../../src/lib/seller-cd-checkout-script.js'

const PAGE_GUID = '01234567-89ab-cdef-0123-456789abcdef'

const input: CdWebInput = {
	originId: 'origin',
	destinationId: 'destination',
	originSearchListId: 1,
	destinationSearchListId: 2,
	originSearchName: 'Praha hl.n.',
	destinationSearchName: 'Brno hl.n.',
	isoDay: '2026-12-10',
	departureDate: '10.12.2026',
	departureTime: '08:00',
	priceHellers: 19900,
	legs: [],
}

interface PostedMessage {
	detail: { kind: string, message?: string }
}

/** Runs the CD list page script against one inline page script and returns what it posted. */
const runListScript = async (inlineScript: string): Promise<PostedMessage[]> => {
	const posted: PostedMessage[] = []
	const context = createContext({
		location: { pathname: `${CD_BASE_PATH}spojeni-tam/${PAGE_GUID}` },
		document: { scripts: [{ textContent: inlineScript }] },
		mobileApp: {
			postMessage: (message: PostedMessage) => {
				posted.push(message)
			},
		},
	})
	context.window = context
	runInContext(cdPageScript(input, 'list', 'checkout', null, null), context)
	await new Promise(resolve => setTimeout(resolve, 0))
	return posted
}

// The model guid differs from the page guid, so an accepted model stops at the guid check.
const MODEL_JSON = '{"guid":"not-a-guid","list":[]}'

describe('CD page script model reader', () => {
	it('emits a parseable script with a real whitespace class and the escaped-quote check', () => {
		for (const page of ['entry', 'list', 'fare', 'journey'] as const) {
			expect(() => new Function(cdPageScript(input, page, 'checkout', null, null))).not.toThrow()
		}
		const script = cdPageScript(input, 'list', 'checkout', null, null)
		expect(script).toContain(String.raw`while(first<tail.length&&/\s/.test(tail[first]))first++;`)
		expect(script).toContain(String.raw`else if(char==='\\')escaped=true;`)
	})

	it('accepts a model assignment whose opening brace follows whitespace', async () => {
		const posted = await runListScript(`var model = \n  \t ${MODEL_JSON};\nvar isBackNavigation = false;`)
		expect(posted).toHaveLength(1)
		expect(posted[0]?.detail.kind).toBe('bahnsparer-seller-error')
		expect(posted[0]?.detail.message).toContain('[guid]')
	})

	it('accepts a model assignment whose opening brace follows directly', async () => {
		const posted = await runListScript(`var model = ${MODEL_JSON};\nvar isBackNavigation = false;`)
		expect(posted[0]?.detail.message).toContain('[guid]')
	})

	it('skips only whitespace before the model, not the letter s', async () => {
		const posted = await runListScript(`var model = s${MODEL_JSON};\nvar isBackNavigation = false;`)
		expect(posted[0]?.detail.message).toContain('[model-open]')
	})

	it('keeps escaped quotes inside model strings balanced', async () => {
		const model = String.raw`{"guid":"not-a-guid","list":[],"note":"s \"}\" s"}`
		const posted = await runListScript(`var model = ${model};\nvar isBackNavigation = false;`)
		expect(posted[0]?.detail.message).toContain('[guid]')
	})

	it('rejects a model assignment that does not open an object or array', async () => {
		const posted = await runListScript('var model = null;\nvar isBackNavigation = false;')
		expect(posted[0]?.detail.message).toContain('[model-open]')
	})
})

describe('CD journey page script', () => {
	it('compacts cart counters by whitespace only', () => {
		const script = cdPageScript(input, 'journey', 'checkout', null, null)
		expect(script).toContain(String.raw`.replace(/[\s\u00a0\u202f]+/g,'')`)
	})

	it('emits the operator names as characters, as the released v1.28.5 script did', () => {
		const script = cdPageScript(input, 'journey', 'checkout', null, null)
		expect(script).toContain("['Deutsche Bahn AG','\u010cesk\u00e9 dr\u00e1hy, a.s.','\u00d6BB Personenverkehr']")
	})
})
