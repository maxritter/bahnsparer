import campaignDocument from '../data/savings-campaigns.json'
import { todayInBerlin } from './calendar.js'

interface BahnCardCampaignOffer {
	firstClass: boolean
	priceEur: number
	regularPriceEur: number
}

interface BahnCardCampaign {
	id: string
	kind: 'bahncard-25'
	provider: 'DB'
	bookingFrom: string
	bookingThrough: string
	latestStartDate: string
	validityMonths: number
	discountPercent: number
	eligibleFareNames: string[]
	eligibleTravellers: 'all'
	cityTicketExcluded: boolean
	autoRenews: boolean
	cancellationDeadlineWeeks: number
	existingProductCredit: boolean
	offers: BahnCardCampaignOffer[]
	sourceUrl: string
	verifiedAt: string
}

interface SavingsCampaignDocument {
	schemaVersion: 1
	campaigns: BahnCardCampaign[]
}

/** The repository validator owns the schema; this import is a reviewed build asset. */
const campaigns = (campaignDocument as SavingsCampaignDocument).campaigns

export interface ActiveBahnCardCampaign extends Omit<BahnCardCampaign, 'offers'>, BahnCardCampaignOffer {}

export const activeBahnCardCampaign = (
	firstClass: boolean,
	now: Date = new Date(),
): ActiveBahnCardCampaign | null => {
	const today = todayInBerlin(now)
	const candidates = campaigns.flatMap(campaign => {
		if (campaign.bookingFrom > today || campaign.bookingThrough < today) {
			return []
		}
		const offer = campaign.offers.find(candidate => candidate.firstClass === firstClass)
		return offer ? [{ ...campaign, ...offer }] : []
	})

	candidates.sort((left, right) =>
		(left.priceEur - right.priceEur) || left.id.localeCompare(right.id))
	return candidates[0] ?? null
}

export interface BahnCardCampaignRecommendation extends ActiveBahnCardCampaign {
	tripsToBreakEven: number
}

/**
 * A campaign may change only the card's purchase price in the recommendation.
 * The per-trip saving remains DB's exact figure for this connection. A saving
 * above the BahnCard 25 ceiling is likely a BahnCard 50 Flexpreis and fails
 * closed instead of borrowing the cheaper card's campaign price.
 */
export const bahnCardCampaignRecommendation = ({
	fareName, farePriceEur, savingPerTripEur, firstClass, now = new Date(),
}: {
	fareName: string
	farePriceEur: number
	savingPerTripEur: number
	firstClass: boolean
	now?: Date
}): BahnCardCampaignRecommendation | null => {
	if (farePriceEur <= 0 || savingPerTripEur <= 0) {
		return null
	}
	const campaign = activeBahnCardCampaign(firstClass, now)
	if (!campaign?.eligibleFareNames.some(name => fareName.includes(name))) {
		return null
	}
	if (savingPerTripEur > farePriceEur * (campaign.discountPercent / 100 + 0.01)) {
		return null
	}

	return {
		...campaign,
		tripsToBreakEven: Math.ceil(campaign.priceEur / savingPerTripEur),
	}
}

export const numericCampaignDate = (isoDay: string): string => {
	const [year, month, day] = isoDay.split('-')
	return year && month && day ? `${day}.${month}.${year}` : isoDay
}
