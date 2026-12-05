import { describe, expect, it } from 'vitest'
import {
	activeBahnCardCampaign, bahnCardCampaignRecommendation,
} from '../../src/lib/savings-campaigns.js'

describe('verified savings campaigns', () => {
	it('activates the DB BahnCard campaign for the exact Berlin booking window and class', () => {
		const secondClass = activeBahnCardCampaign(false, new Date('2026-08-31T22:00:00Z'))
		const firstClass = activeBahnCardCampaign(true, new Date('2026-09-30T21:59:59Z'))

		expect(secondClass).toMatchObject({
			id: 'db-bahncard-25-september-2026',
			priceEur: 29.99,
			regularPriceEur: 62.9,
		})
		expect(firstClass).toMatchObject({ priceEur: 59.99, regularPriceEur: 125 })
		expect(activeBahnCardCampaign(false, new Date('2026-08-31T21:59:59Z'))).toBeNull()
		expect(activeBahnCardCampaign(false, new Date('2026-09-30T22:00:00Z'))).toBeNull()
	})

	it('uses the campaign price only for a BahnCard-25-compatible fare saving', () => {
		const recommendation = bahnCardCampaignRecommendation({
			fareName: 'Super Sparpreis',
			farePriceEur: 75.99,
			savingPerTripEur: 19,
			firstClass: false,
			now: new Date('2026-09-10T10:00:00+02:00'),
		})

		expect(recommendation).toMatchObject({
			priceEur: 29.99,
			tripsToBreakEven: 2,
			validityMonths: 12,
			autoRenews: true,
			cancellationDeadlineWeeks: 4,
			existingProductCredit: false,
		})
	})

	it('does not attach the BahnCard 25 campaign to a 50 percent Flexpreis saving', () => {
		expect(bahnCardCampaignRecommendation({
			fareName: 'Flexpreis',
			farePriceEur: 100,
			savingPerTripEur: 50,
			firstClass: false,
			now: new Date('2026-09-10T10:00:00+02:00'),
		})).toBeNull()
	})
})
