export const CHRISTMAS_CAMPAIGN = {
	id: 58225,
	href: 'https://www.betterplace.org/spenden/bahnsparer',
	destinationHref:
		'https://www.betterplace.org/de/fundraising-events/58225-bahnsparer-erfuellt-weihnachtswuensche-fuer-kinder-in-not',
	organisationHref: 'https://christkindl-ev.org/',
	receiptHref:
		'https://support.betterplace.org/hc/de/articles/19970088088220-Spendenbescheinigung-Wann-und-wie-du-deine-Zuwendungsbest%C3%A4tigung-erh%C3%A4ltst',
	image: '/campaigns/christmas-2026-combined.webp',
	heroImage: '/campaigns/christmas-2026-ride.webp',
	detailImage: '/campaigns/christmas-2026-wishes.webp',
	shareImage: '/campaigns/christmas-2026-social-v2.jpg',
	logo: '/campaigns/christmas-2026-logo.webp',
	goalEuros: 10_000,
	visibleFrom: Date.parse('2026-11-14T00:00:00+01:00'),
	endsAt: Date.parse('2026-12-16T00:00:00+01:00'),
	thanksEndsAt: Date.parse('2026-12-25T00:00:00+01:00'),
} as const

export const isChristmasCampaignActive = (now: number): boolean =>
	now >= CHRISTMAS_CAMPAIGN.visibleFrom && now < CHRISTMAS_CAMPAIGN.endsAt

export const christmasCampaignPhase = (now: number): 'active' | 'thanks' | 'normal' => {
	if (isChristmasCampaignActive(now)) return 'active'
	if (now >= CHRISTMAS_CAMPAIGN.endsAt && now < CHRISTMAS_CAMPAIGN.thanksEndsAt) return 'thanks'
	return 'normal'
}
