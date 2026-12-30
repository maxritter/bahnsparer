import { snalltagetSearchValueKnown } from './operator-snalltaget-stations.js'
import { exactTrenitaliaPage, TRENITALIA_ORIGIN } from './seller-trenitalia-checkout-page.js'
import { record } from './seller-checkout-desktop-shared.js'

export const MAX_DESKTOP_CHECKOUT_URL_LENGTH = 8192

export type DesktopCheckoutProviderId =
	'mav' | 'cd' | 'oebb' | 'european-sleeper' | 'snalltaget' | 'pkp' | 'trenitalia'

const CD_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAV_ORIGIN = 'https://jegy.mav.hu'
const CD_ORIGIN = 'https://www.cd.cz'
const OEBB_ORIGIN = 'https://shop.oebbtickets.at'
const EUROPEAN_SLEEPER_ORIGIN = 'https://booking.europeansleeper.eu'
const SNALLTAGET_ORIGIN = 'https://boka.snalltaget.se'
const PKP_ORIGIN = 'https://ebilet.intercity.pl'

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const SEVEN_DIGITS = /^\d{7}$/
const CD_FLOW_PATH = '/en/spojeni-a-jizdenka/'
const MAV_LOGIN_PATH = '/bejelentkezes'
const MAV_OFFERS_REDIRECT = '/jegy/ajanlatok?step=5'
const PKP_ENTRY_PATH = '/polaczenia-miedzynarodowe'
const PKP_SEAT_PATH = '/polaczenia-miedzynarodowe/wybormiejsc'
const EUROPEAN_SLEEPER_FARE_PATH = '/en/fare-selection'

const isHttpsWithoutCredentials = (url: URL): boolean =>
	url.protocol === 'https:' && !url.username && !url.password && !url.port

const boundedUrlString = (value: unknown): value is string =>
	typeof value === 'string' && value.length > 0 && value.length <= MAX_DESKTOP_CHECKOUT_URL_LENGTH

export const safeHttpsUrl = (value: unknown): URL | null => {
	if (!boundedUrlString(value)) {
		return null
	}
	try {
		const url = new URL(value)
		return isHttpsWithoutCredentials(url) ? url : null
	} catch {
		return null
	}
}

const searchParam = (url: URL, key: string): string => url.searchParams.get(key) ?? ''

/** Exactly these query parameters with these values, and no others. */
const hasExactParams = (url: URL, expected: Readonly<Record<string, string>>): boolean => {
	const entries = Object.entries(expected)
	return url.searchParams.size === entries.length &&
		entries.every(([key, value]) => url.searchParams.get(key) === value)
}

const hasNoSearchOrHash = (url: URL): boolean => !url.search && !url.hash

const guidAfter = (url: URL, prefix: string): boolean =>
	url.pathname.startsWith(prefix) && CD_GUID.test(url.pathname.slice(prefix.length))

const MAV_LOGIN_PARAMS = { ticketPurchaseInProgress: 'true', redirect: MAV_OFFERS_REDIRECT }

const mavLoginPage = (url: URL): boolean =>
	url.pathname === MAV_LOGIN_PATH && hasExactParams(url, MAV_LOGIN_PARAMS)

const MAV_FLOW_PAGES: ReadonlyArray<readonly [string, Readonly<Record<string, string>>]> = [
	['/jegy/szeretne-helyetfoglalni', { step: '2', placeReservationNeeded: 'false' }],
	['/jegy/ajanlatok', { step: '5' }],
	[MAV_LOGIN_PATH, MAV_LOGIN_PARAMS],
]

const exactMavPage = (url: URL): boolean => {
	if (url.origin !== MAV_ORIGIN || url.hash) {
		return false
	}
	if (url.pathname === '/' && !url.search) {
		return true
	}
	return MAV_FLOW_PAGES.some(([pathname, params]) => url.pathname === pathname && hasExactParams(url, params))
}

const CD_GUID_PREFIXES = [
	CD_FLOW_PATH,
	`${CD_FLOW_PATH}spojeni-tam/`,
	`${CD_FLOW_PATH}volba-ceny/`,
	`${CD_FLOW_PATH}cesta/`,
]

const exactCdPage = (url: URL): boolean => {
	if (url.origin !== CD_ORIGIN || !hasNoSearchOrHash(url)) {
		return false
	}
	return url.pathname === CD_FLOW_PATH || CD_GUID_PREFIXES.some(prefix => guidAfter(url, prefix))
}

const exactOebbPage = (url: URL): boolean => url.origin === OEBB_ORIGIN && hasNoSearchOrHash(url) && [
	'/en/ticket', '/en/ticket/timetable', '/en/ticket/offer', '/en/ticket/offer/reservation',
].includes(url.pathname)

const exactEuropeanSleeperPage = (url: URL): boolean =>
	url.origin === EUROPEAN_SLEEPER_ORIGIN && hasNoSearchOrHash(url) &&
	(url.pathname === '/en' || url.pathname === EUROPEAN_SLEEPER_FARE_PATH)

const snalltagetStationsValid = (url: URL): boolean => {
	const from = url.searchParams.get('from')
	const to = url.searchParams.get('to')
	return snalltagetSearchValueKnown(from) && snalltagetSearchValueKnown(to) && from !== to
}

const snalltagetSearchValid = (url: URL): boolean =>
	url.searchParams.size === 5 && url.searchParams.get('showBooking') === 'true' &&
	url.searchParams.get('single') === 'true' && ISO_DATE.test(searchParam(url, 'date'))

const snalltagetBookingPath = (url: URL): boolean =>
	url.origin === SNALLTAGET_ORIGIN && url.pathname === '/en' && !url.hash

const exactSnalltagetPage = (url: URL): boolean =>
	snalltagetBookingPath(url) && snalltagetSearchValid(url) && snalltagetStationsValid(url)

/** Every allowed PKP query parameter with the value check it must pass; missing reads as ''. */
const PKP_PARAM_RULES: Readonly<Record<string, (value: string) => boolean>> = {
	dwyj: value => ISO_DATE.test(value),
	swyj: value => SEVEN_DIGITS.test(value),
	sprzy: value => SEVEN_DIGITS.test(value),
	time: value => /^\d{2}:\d{2}$/.test(value),
	przy: value => value === '0',
	sprzez: value => value === '',
	ticket100: value => value === '1010',
	ticket50: value => value === '',
	polbez: value => value === '0',
}

const PKP_PARAM_KEYS: ReadonlySet<string> = new Set(Object.keys(PKP_PARAM_RULES))

const exactPkpPage = (url: URL): boolean => {
	if (url.origin !== PKP_ORIGIN || url.hash || ![PKP_ENTRY_PATH, PKP_SEAT_PATH].includes(url.pathname)) {
		return false
	}
	if ([...url.searchParams.keys()].some(key => !PKP_PARAM_KEYS.has(key))) {
		return false
	}
	return Object.entries(PKP_PARAM_RULES).every(([key, valid]) => valid(searchParam(url, key)))
}

const PROVIDER_ENTRIES: ReadonlyArray<readonly [DesktopCheckoutProviderId, (url: URL) => boolean]> = [
	['mav', url => url.href === `${MAV_ORIGIN}/`],
	['cd', url => url.href === `${CD_ORIGIN}${CD_FLOW_PATH}`],
	['oebb', url => url.href === `${OEBB_ORIGIN}/en/ticket`],
	['european-sleeper', url => url.href === `${EUROPEAN_SLEEPER_ORIGIN}/en`],
	['snalltaget', exactSnalltagetPage],
	['pkp', url => exactPkpPage(url) && url.pathname === PKP_ENTRY_PATH],
	['trenitalia', url => exactTrenitaliaPage(url.href) === 'entry'],
]

/** Resolve only the two measured official entry pages supported by the local flows. */
export const desktopCheckoutProviderForEntry = (value: unknown): DesktopCheckoutProviderId | null => {
	const url = safeHttpsUrl(value)
	if (!url) {
		return null
	}
	return PROVIDER_ENTRIES.find(([, matches]) => matches(url))?.[0] ?? null
}

const PROVIDER_ORIGINS: Readonly<Record<DesktopCheckoutProviderId, string>> = {
	mav: MAV_ORIGIN,
	cd: CD_ORIGIN,
	oebb: OEBB_ORIGIN,
	'european-sleeper': EUROPEAN_SLEEPER_ORIGIN,
	snalltaget: SNALLTAGET_ORIGIN,
	pkp: PKP_ORIGIN,
	trenitalia: TRENITALIA_ORIGIN,
}

const EXACT_FLOW_PAGES: Readonly<Record<DesktopCheckoutProviderId, (url: URL) => boolean>> = {
	mav: exactMavPage,
	cd: exactCdPage,
	oebb: exactOebbPage,
	'european-sleeper': exactEuropeanSleeperPage,
	snalltaget: exactSnalltagetPage,
	pkp: exactPkpPage,
	trenitalia: url => exactTrenitaliaPage(url.href) !== null,
}

/** Keep preparation on exact flow pages; after reveal stay on that official origin. */
export const desktopCheckoutAllowsNavigation = (
	providerId: DesktopCheckoutProviderId,
	value: unknown,
	revealed: boolean,
): boolean => {
	const url = safeHttpsUrl(value)
	if (url?.origin !== PROVIDER_ORIGINS[providerId]) {
		return false
	}
	return revealed || EXACT_FLOW_PAGES[providerId](url)
}

const abortedLoad = (error: unknown): boolean => {
	if (!record(error)) {
		return false
	}
	return error.code === 'ERR_ABORTED' || error.errno === -3 ||
		(typeof error.message === 'string' && error.message.includes('ERR_ABORTED'))
}

/** Whether one aborted SPA load may settle on this actual, still-hidden provider page. */
export const desktopCheckoutCanSettleAbortedLoad = (
	providerId: DesktopCheckoutProviderId,
	error: unknown,
	currentUrl: unknown,
): boolean => abortedLoad(error) && typeof currentUrl === 'string' && currentUrl.length > 0 &&
	desktopCheckoutAllowsNavigation(providerId, currentUrl, false)

const READY_PAGES: Readonly<Record<DesktopCheckoutProviderId, (url: URL) => boolean>> = {
	mav: url => url.origin === MAV_ORIGIN && !url.hash && mavLoginPage(url),
	oebb: url => exactOebbPage(url) &&
		(url.pathname === '/en/ticket/offer' || url.pathname === '/en/ticket/offer/reservation'),
	'european-sleeper': url => exactEuropeanSleeperPage(url) && url.pathname === EUROPEAN_SLEEPER_FARE_PATH,
	snalltaget: exactSnalltagetPage,
	pkp: url => exactPkpPage(url) && url.pathname === PKP_SEAT_PATH,
	cd: url => url.origin === CD_ORIGIN && hasNoSearchOrHash(url) && guidAfter(url, `${CD_FLOW_PATH}cesta/`),
	trenitalia: url => exactTrenitaliaPage(url.href) === 'travellers',
}

/** Confirm the exact manual-checkout page reached after local preparation. */
export const desktopCheckoutIsReadyUrl = (
	providerId: DesktopCheckoutProviderId,
	value: unknown,
): boolean => {
	const url = safeHttpsUrl(value)
	return url !== null && READY_PAGES[providerId](url)
}
