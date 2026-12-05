import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createDbApi } from '../../src/lib/db-api.js'
import { otherClassDelta } from '../../src/lib/filters.js'
import { defaultFareOptions, type FareOffer } from '../../src/lib/types.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const RECON = readFileSync(join(HERE, '..', 'fixtures', 'recon.json'), 'utf8')

const ladder = () => createDbApi({ transport: vi.fn(async () => ({ status: 200, body: RECON })) })
	.fareLadder('ctx', '2026-08-20T08:00:00', defaultFareOptions())

/**
 * The rule the day detail depends on: a fare carrying an "Ersparnis durch
 * BahnCard" line is what a card HOLDER would pay. Mixing those into the list a
 * traveller without a card is reading turns a hypothetical into an offer, and
 * quoting the largest of them overstates a BahnCard by an order of magnitude -
 * DB quotes a 70.90 EUR Flexpreis saving on the same journey whose Sparpreis
 * saving is 4.50 EUR.
 */
describe('separating own fares from BahnCard-conditional ones', () => {
	it('takes the required card from the adjacent DB card product, including the Flexpreis BahnCard 50', async () => {
		const offers = await ladder()
		expect(offers.find(offer => offer.name === 'Super Sparpreis' && offer.bahncardSaving !== null)?.bahncardRequirement)
			.toBe('BahnCard 25')
		expect(offers.find(offer => offer.name === 'Flexpreis' && offer.bahncardSaving !== null)?.bahncardRequirement)
			.toBe('BahnCard 50')
		expect(offers.filter(offer => offer.bahncardSaving === null).every(offer => offer.bahncardRequirement === undefined)).toBe(true)
	})

	it('marks exactly the conditional offers with a saving figure', async () => {
		const offers = await ladder()
		const conditional = offers.filter(offer => offer.bahncardSaving !== null)
		expect(conditional.length).toBeGreaterThan(0)
		for (const offer of conditional) {
			expect(offer.conditions.join(' ')).toMatch(/BahnCard/)
			expect(offer.bahncardSaving).toBeGreaterThan(0)
		}
	})

	it('leaves a plain fare with no saving figure at all', async () => {
		const offers = await ladder()
		const own = offers.filter(offer => !offer.isBahnCardOffer && offer.bahncardSaving === null)
		expect(own.length).toBeGreaterThan(0)
		expect(own.some(offer => /Sparpreis/.test(offer.name))).toBe(true)
	})

	it('pairs the cheapest own fare with a discount of the same name and class', async () => {
		const offers = await ladder()
		const own = offers
			.filter(offer => !offer.isBahnCardOffer && offer.bahncardSaving === null)
			.sort((a, b) => (Number(a.firstClass) - Number(b.firstClass)) || (a.price - b.price))
		const cheapest = own[0]
		const match = offers.find(offer =>
			offer.bahncardSaving !== null && offer.name === cheapest.name && offer.firstClass === cheapest.firstClass)
		expect(match).toBeDefined()
		// The saving must be the gap between the two, not some other fare's gap.
		expect(match!.bahncardSaving).toBeCloseTo(cheapest.price - match!.price, 2)
	})
})

/**
 * The other class costs nothing to answer.
 *
 * One recon response carries BOTH classes - measured in this very fixture:
 * Super Sparpreis 75.99 (KLASSE_2) next to 99.99 (KLASSE_1). Asking the same
 * question through the search options instead flips `klasse`, which changes the
 * cache key and costs a fresh 28-request scan for a number already on screen.
 */
describe('the other class, from the same response', () => {
	const offer = (over: Partial<FareOffer>): FareOffer => ({
		name: 'Super Sparpreis', firstClass: false, price: 75.99, conditions: [],
		partial: false, bahncardSaving: null, isBahnCardOffer: false, ...over,
	})

	it('compares the card holders actual discounted fare while keeping a non-holder on the regular fare', () => {
		const offers = [
			offer({ price: 50.24, bahncardSaving: 16.75 }),
			offer({ price: 66.99 }),
			offer({ price: 98.99, firstClass: true }),
		]
		expect(otherClassDelta(offers, false, true)?.price).toBe(98.99)
		expect(otherClassDelta(offers, false, true)?.difference).toBeCloseTo(48.75, 2)
		expect(otherClassDelta(offers, false)?.difference).toBeCloseTo(32, 2)
	})

	it('quotes the same tariff in the other class, and the gap between them', async () => {
		const delta = otherClassDelta(await ladder(), false)
		expect(delta).not.toBeNull()
		expect(delta!.name).toBe('Super Sparpreis')
		expect(delta!.price).toBe(99.99)
		expect(delta!.difference).toBeCloseTo(24, 2)
	})

	it('works in the other direction for a first-class search', async () => {
		const delta = otherClassDelta(await ladder(), true)
		expect(delta!.price).toBe(75.99)
		expect(delta!.difference).toBeCloseTo(-24, 2)
	})

	it('compares the SAME tariff, never the cheapest of the other class', () => {
		// Sparpreis 1st at 112.99 is dearer than Super Sparpreis 1st at 99.99, so a
		// naive "cheapest of the other class" would answer 99.99 here and understate
		// the upgrade by 13 EUR.
		const delta = otherClassDelta([
			offer({ name: 'Sparpreis', price: 84.99 }),
			offer({ name: 'Sparpreis', firstClass: true, price: 112.99 }),
			offer({ name: 'Super Sparpreis', firstClass: true, price: 99.99 }),
		], false)
		expect(delta!.name).toBe('Sparpreis')
		expect(delta!.price).toBe(112.99)
	})

	it('says nothing when either side is a partial fare', () => {
		expect(otherClassDelta([
			offer({}),
			offer({ firstClass: true, price: 99.99, partial: true }),
		], false)).toBeNull()
	})

	it('says nothing when the other class is absent', () => {
		expect(otherClassDelta([offer({})], false)).toBeNull()
	})

	it('ignores BahnCard products and card-conditional rows', () => {
		// A Probe BahnCard is not a ticket, and a card-conditional fare is what a
		// HOLDER would pay - quoting either as "the other class" invents an offer.
		expect(otherClassDelta([
			offer({}),
			offer({ name: 'Probe BahnCard 50', firstClass: true, price: 76.9, isBahnCardOffer: true }),
			offer({ firstClass: true, price: 56.99, bahncardSaving: 43 }),
		], false)).toBeNull()
	})
})
