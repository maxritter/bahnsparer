import type { EcbRateTable } from './seller-fx.js'
import { tokenizeXml, type XmlTag } from './seller-fx-xml.js'

export const ISO_CURRENCY = /^[A-Z]{3}$/
const DECIMAL_RATE = /^(?:0|[1-9]\d*)(?:\.\d+)?$/
const CUBE = 'Cube'

interface RateCollection {
	observedOn: string | null
	/** Depth of the open time Cube whose children are the rates, while it is open. */
	activeRateDepth: number | null
	unitsPerEuro: Record<string, number>
	rateCount: number
}

/** Milliseconds of a real calendar day in UTC, or null. */
export const isoDayMs = (isoDay: string): number | null => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDay)) {
		return null
	}
	const milliseconds = Date.parse(`${isoDay}T00:00:00Z`)
	if (!Number.isFinite(milliseconds)) {
		return null
	}
	return new Date(milliseconds).toISOString().slice(0, 10) === isoDay ? milliseconds : null
}

const localName = (name: string): string => name.slice(name.lastIndexOf(':') + 1)

const hasOnlyAttributes = (attributes: Record<string, string>, names: string[]): boolean => {
	const actual = Object.keys(attributes)
	return actual.length === names.length && names.every(name => Object.hasOwn(attributes, name))
}

const isEnvelope = (tag: XmlTag | undefined, kind: XmlTag['kind']): boolean =>
	tag?.kind === kind && localName(tag.name) === 'Envelope'

const nestedInRateCube = (tag: XmlTag, state: RateCollection): boolean =>
	state.activeRateDepth !== null && tag.depth > state.activeRateDepth

const closeTag = (tag: XmlTag, state: RateCollection): boolean => {
	if (state.activeRateDepth === tag.depth && localName(tag.name) === CUBE) {
		state.activeRateDepth = null
	}
	return true
}

const applyTimeCube = (tag: XmlTag, state: RateCollection): boolean => {
	if (tag.kind !== 'open' || state.observedOn !== null || state.activeRateDepth !== null) {
		return false
	}
	if (!hasOnlyAttributes(tag.attributes, ['time']) || isoDayMs(tag.attributes.time) === null) {
		return false
	}
	state.observedOn = tag.attributes.time
	state.activeRateDepth = tag.depth
	return true
}

const rateCubeIsPlaced = (tag: XmlTag, state: RateCollection): boolean =>
	state.activeRateDepth !== null && tag.depth === state.activeRateDepth + 1 && tag.kind === 'self'

const parsedRate = (currency: string, rateText: string, known: Record<string, number>): number | null => {
	if (!ISO_CURRENCY.test(currency) || !DECIMAL_RATE.test(rateText)) {
		return null
	}
	const rate = Number(rateText)
	return Number.isFinite(rate) && rate > 0 && !Object.hasOwn(known, currency) ? rate : null
}

const applyRateCube = (tag: XmlTag, state: RateCollection): boolean => {
	if (!rateCubeIsPlaced(tag, state) || !hasOnlyAttributes(tag.attributes, ['currency', 'rate'])) {
		return false
	}
	const currency = tag.attributes.currency
	const rate = parsedRate(currency, tag.attributes.rate, state.unitsPerEuro)
	if (rate === null) {
		return false
	}
	state.unitsPerEuro[currency] = rate
	state.rateCount += 1
	return true
}

const applyCube = (tag: XmlTag, state: RateCollection): boolean => {
	if (Object.hasOwn(tag.attributes, 'time')) {
		return applyTimeCube(tag, state)
	}
	if (Object.hasOwn(tag.attributes, 'currency') || Object.hasOwn(tag.attributes, 'rate')) {
		return applyRateCube(tag, state)
	}
	return !nestedInRateCube(tag, state)
}

/** Fold one tag into the collection; false means the document is not the ECB shape. */
const applyTag = (tag: XmlTag, state: RateCollection): boolean => {
	if (tag.kind === 'close') {
		return closeTag(tag, state)
	}
	return localName(tag.name) === CUBE ? applyCube(tag, state) : !nestedInRateCube(tag, state)
}

/** Parse and fully validate the official ECB daily XML shape. */
export const parseEcbDailyRates = (xml: string): EcbRateTable | null => {
	const tags = tokenizeXml(xml)
	if (!tags || !isEnvelope(tags[0], 'open') || !isEnvelope(tags.at(-1), 'close')) {
		return null
	}
	const state: RateCollection = { observedOn: null, activeRateDepth: null, unitsPerEuro: { EUR: 1 }, rateCount: 0 }
	if (!tags.every(tag => applyTag(tag, state))) {
		return null
	}
	const { observedOn, activeRateDepth, unitsPerEuro, rateCount } = state
	if (observedOn === null || activeRateDepth !== null || rateCount === 0) {
		return null
	}
	return Object.freeze({
		source: 'ECB' as const,
		baseCurrency: 'EUR' as const,
		observedOn,
		unitsPerEuro: Object.freeze(unitsPerEuro),
	})
}
