import { formatEuro, otherClassDelta, type ClassDelta } from '../lib/filters.js'
import {
	bahnCardCampaignRecommendation, numericCampaignDate, type BahnCardCampaignRecommendation,
} from '../lib/savings-campaigns.js'
import type { FareOffer } from '../lib/types.js'
import { AlertIcon, TicketIcon } from './Icons.js'
import type { Async } from './TripPanels.js'

const classLabel = (firstClass: boolean): string => (firstClass ? '1. Klasse' : '2. Klasse')

interface LadderModel {
	tickets: FareOffer[]
	saving: number | null
	campaign: BahnCardCampaignRecommendation | null
	otherClass: ClassDelta | null
	cheapestCard: FareOffer | null
}

// A fare carrying an "Ersparnis durch BahnCard" line is what someone WITH a
// card would pay. For a traveller without one that is a hypothetical, and
// listing it beside the real fares reads as two available prices - so it
// moves into the break-even hint instead. For a traveller who DOES hold a
// card those same entries are their actual fares, and filtering them out
// would empty the ladder completely.
const ladderTickets = (offers: FareOffer[], hasBahnCard: boolean): FareOffer[] => offers
	.filter(offer => !offer.isBahnCardOffer && (hasBahnCard || offer.bahncardSaving === null))
	.sort((a, b) => (Number(a.firstClass) - Number(b.firstClass)) || (a.price - b.price))

// The saving that matters is the one on the fare this traveller would buy,
// not the largest in the response. DB also quotes a BahnCard 50 Flexpreis
// saving of 70.90 EUR on the same journey; presenting that next to a 17.99
// EUR Sparpreis would overstate the case by fifteen times.
const matchingSaving = (
	offers: FareOffer[],
	cheapestTicket: FareOffer | null,
	hasBahnCard: boolean,
): number | null => {
	if (!cheapestTicket || hasBahnCard) {
		return null
	}
	const matchingDiscount = offers.find(offer =>
		offer.bahncardSaving !== null &&
		offer.name === cheapestTicket.name &&
		offer.firstClass === cheapestTicket.firstClass)
	return matchingDiscount?.bahncardSaving ?? null
}

const cheapestOf = (offers: FareOffer[]): FareOffer | null => offers.reduce<FareOffer | null>(
	(best, offer) => (best === null || offer.price < best.price ? offer : best),
	null,
)

const ladderModel = (
	offers: FareOffer[],
	hasBahnCard: boolean,
	firstClass: boolean,
	now: Date,
): LadderModel => {
	const tickets = ladderTickets(offers, hasBahnCard)
	const cheapestTicket = tickets[0] ?? null
	const saving = matchingSaving(offers, cheapestTicket, hasBahnCard)
	const campaign = saving !== null && cheapestTicket
		? bahnCardCampaignRecommendation({
			fareName: cheapestTicket.name,
			farePriceEur: cheapestTicket.price,
			savingPerTripEur: saving,
			firstClass,
			now,
		})
		: null
	return {
		tickets,
		saving,
		campaign,
		// The same tariff in the other class, from the response already in hand.
		otherClass: otherClassDelta(offers, firstClass, hasBahnCard),
		cheapestCard: cheapestOf(offers.filter(offer => offer.isBahnCardOffer)),
	}
}

const LadderTicket = ({ offer }: { offer: FareOffer }) => (
	<li>
		<div className="ladder-head">
			<span>
				<strong>{offer.name}</strong>
				<span className="caption"> {classLabel(offer.firstClass)}</span>
				{offer.bahncardRequirement && (
					<span className="caption ladder-requirement">mit {offer.bahncardRequirement}</span>
				)}
				{offer.reservationIncluded && (
					<span className="caption ladder-tag is-included">Sitzplatz inkl.</span>
				)}
				{offer.reservationRequired && !offer.reservationIncluded && !offer.reservationSoldOut && (
					<span className="caption ladder-tag is-warn">Reservierungspflicht</span>
				)}
			</span>
			<span className="num ladder-price">{formatEuro(offer.price)} {'\u20ac'}</span>
		</div>
		{/*
		  * Above the conditions, not inside them: DB states the
		  * requirement in one line among five, and a traveller reading a
		  * price list needs to know before the price that this one is a
		  * supplement rather than a ticket.
		  */}
		{offer.requiresSecondClassTicket && (
			<p className="notice is-warn">
				<AlertIcon />
				Aufpreis zur 1. Klasse; Ticket der 2. Klasse zus&auml;tzlich n&ouml;tig.
			</p>
		)}
		{offer.reservationSoldOut && (
			<p className="notice is-warn">
				<AlertIcon />
				Ausreserviert: f&uuml;r diese Verbindung sind keine Sitzpl&auml;tze mehr reservierbar.
			</p>
		)}
		{offer.conditions.length > 0 && (
			<p className="caption">{offer.conditions.join(' \u00b7 ')}</p>
		)}
	</li>
)

// Both classes ride in the ONE recon response the ladder already
// fetched, so this is arithmetic rather than a request. Asking the
// same question through the search options flips `klasse`, changes
// the cache key and spends a fresh 28-request scan.
const OtherClassNote = ({ otherClass }: { otherClass: ClassDelta }) => (
	<p className="caption">
		{classLabel(otherClass.firstClass)} ab{' '}
		<span className="num">{formatEuro(otherClass.price)} {'\u20ac'}</span>
		{' '}({otherClass.difference > 0 ? '+' : '\u2212'}
		<span className="num">{formatEuro(Math.abs(otherClass.difference))} {'\u20ac'}</span>
		{' '}gegen&uuml;ber {otherClass.name})
	</p>
)

const CampaignBreakEven = ({ campaign, saving }: {
	campaign: BahnCardCampaignRecommendation
	saving: number
}) => (
	<>
		<strong>BahnCard 25:</strong> {formatEuro(campaign.priceEur)} {'\u20ac'} f&uuml;r{' '}
		{campaign.validityMonths} Monate {'\u00b7'} Start bis{' '}
		{numericCampaignDate(campaign.latestStartDate)}.
		<br />
		Bei {formatEuro(saving)} {'\u20ac'} weniger pro Fahrt lohnt sie sich ab Fahrt{' '}
		{campaign.tripsToBreakEven}.
		<br />
		<span className="caption">
			Abo {'\u00b7'} {campaign.cancellationDeadlineWeeks} Wochen K&uuml;ndigungsfrist
			{' \u00b7 '}bestehende Karte nicht anrechenbar {'\u00b7'}{' '}
			<a href={campaign.sourceUrl} target="_blank" rel="noreferrer">
				DB-Details
			</a>
		</span>
	</>
)

const CardBreakEven = ({ card, saving }: { card: FareOffer, saving: number }) => (
	<>
		Mit {card.name} ({formatEuro(card.price)} {'\u20ac'}) kostet diese
		Fahrt {formatEuro(saving)} {'\u20ac'} weniger
		{saving >= card.price
			? ' \u2013 sie h\u00e4tte sich schon mit dieser Fahrt bezahlt gemacht.'
			: ` \u2013 ab der ${Math.ceil(card.price / saving)}. Fahrt dieser Art lohnt sie sich.`}
	</>
)

// DB computes the discount itself, so the break-even is arithmetic on
// its own numbers rather than a guess at what a BahnCard is worth. A
// verified campaign may replace only the card purchase price.
const BahnCardHint = ({ saving, campaign, cheapestCard }: Omit<LadderModel, 'tickets' | 'otherClass'>) => {
	if (saving === null || saving <= 0) {
		return null
	}
	if (campaign) {
		return <p className="hint"><TicketIcon /><CampaignBreakEven campaign={campaign} saving={saving} /></p>
	}
	if (cheapestCard) {
		return <p className="hint"><TicketIcon /><CardBreakEven card={cheapestCard} saving={saving} /></p>
	}
	return null
}

const LadderBody = ({ offers, hasBahnCard, firstClass, now }: {
	offers: FareOffer[]
	hasBahnCard: boolean
	firstClass: boolean
	now: Date
}) => {
	const { tickets, saving, campaign, otherClass, cheapestCard } = ladderModel(offers, hasBahnCard, firstClass, now)
	return (
		<div className="ladder">
			<ul>
				{tickets.map(offer => (
					<LadderTicket key={`${offer.name}-${offer.firstClass}-${offer.price}`} offer={offer} />
				))}
			</ul>
			{otherClass && <OtherClassNote otherClass={otherClass} />}
			<BahnCardHint saving={saving} campaign={campaign} cheapestCard={cheapestCard} />
		</div>
	)
}

export const FareLadder = ({ state, hasBahnCard, firstClass, now = new Date() }: {
	state: Async<FareOffer[]>
	hasBahnCard: boolean
	/** The class this search asked for, so the hint names the OTHER one. */
	firstClass: boolean
	/** Injectable only so campaign boundaries remain deterministic in tests. */
	now?: Date
}) => {
	if (state.kind === 'idle') {
		return null
	}
	if (state.kind === 'loading') {
		return <p className="caption">Die App l&auml;dt die Tarife ...</p>
	}
	if (state.kind === 'error') {
		return <p className="error">{state.message}</p>
	}
	if (state.kind === 'none') {
		return <p className="caption">DB liefert f&uuml;r diese Verbindung keine Tarifliste.</p>
	}
	return <LadderBody offers={state.value} hasBahnCard={hasBahnCard} firstClass={firstClass} now={now} />
}
