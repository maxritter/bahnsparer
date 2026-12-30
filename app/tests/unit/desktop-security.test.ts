import { describe, expect, it, vi } from 'vitest'
import { resolve } from 'node:path'
import {
	isTrustedAppUrl, resolveAppAsset, safeExternalUrl, validateDbRequest,
} from '../../desktop/security.mjs'

vi.mock('@capacitor/share', () => ({ Share: { share: vi.fn() } }))
const { shareApp, socialShareLinks } = await import('../../src/lib/share.js')
const { APP_STORE_URL, PLAY_STORE_URL } = await import('../../src/lib/app-review.js')

describe('isTrustedAppUrl', () => {
	it.each([
		'app://bahnsparer/',
		'app://bahnsparer/assets/app.js',
	])('trusts the packaged renderer origin: %s', url => {
		expect(isTrustedAppUrl(url)).toBe(true)
	})

	it.each([
		'https://bahnsparer.de/',
		'app://attacker/',
		'app://bahnsparer.attacker/',
		'app://user@bahnsparer/',
		'not a url',
	])('rejects an IPC sender outside the packaged renderer: %s', url => {
		expect(isTrustedAppUrl(url)).toBe(false)
	})
})

describe('validateDbRequest', () => {
	it('keeps an allowed DB request intact', () => {
		const request = {
			url: 'https://app.services-bahn.de/mob/location/search',
			method: 'POST',
			headers: {
				'Accept-Language': 'de',
				'Content-Type': 'application/x.db.vendo.mob.location.v3+json',
				'X-App-Version': '1.0.0',
				'X-Correlation-ID': 'bahnsparer_test',
			},
			body: '{"searchTerm":"Berlin"}',
		}

		expect(validateDbRequest(request)).toEqual(request)
	})

	it.each([
		['https://global.api.flixbus.com/search/service/v4/search', 'GET'],
		['https://westbahn.at/timetable/get-timetable', 'POST'],
		['https://graph.leoexpress.com/le', 'POST'],
		['https://govolta.nl/api/flow/fares/from?origin=amsterdam&destination=berlin', 'GET'],
		['https://govolta.nl/en/boeken/heen?van=amsterdam&naar=berlin&heen=2027-01-14&reizigers=1', 'GET'],
		['https://brn-ybus-pubapi.sa.cz/restapi/routes/search/simple?departureDate=2026-10-13', 'GET'],
		['https://brn-ybus-pubapi.sa.cz/restapi/routes/8730597632/simple?fromStationId=1&toStationId=2', 'GET'],
		['https://www.nightjet.com/nj-booking-ocp/destinations/offers/NJ401/8000105/8103000/1799881200000?forward=true', 'GET'],
		['https://www.lefrecce.it/Channels.Website.BFF.WEB/website/ticket/solutions', 'POST'],
		['https://www.lefrecce.it/Channels.Website.BFF.WEB/website/cart/cart-123/add?solutionId=x1', 'PUT'],
		['https://www.lefrecce.it/Channels.Website.BFF.WEB/website/reservation/create?cartId=cart-123', 'POST'],
		['https://www.lefrecce.it/Channels.Website.BFF.WEB/website/cart?cartId=cart-123&currentSolutionId=x1', 'GET'],
		['https://www.lefrecce.it/Channels.Website.BFF.WEB/website/cart/cart-123', 'DELETE'],
		['https://www.cd.cz/en/spojeni-a-jizdenka/', 'GET'],
		['https://www.cd.cz/en/spojeni-a-jizdenka/ServiceReservationComputePrice/', 'POST'],
		['https://data-api.ecb.europa.eu/service/data/EXR/D.CZK.EUR.SP00.A', 'GET'],
		['https://api-gateway.intercity.pl/server/public/endpoint/Pociagi', 'POST'],
		['https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml', 'GET'],
		['https://jegy-a.mav.hu/IK_API_PROD/api/OfferRequestApi/GetOfferRequest', 'POST'],
		['https://shop.oebbtickets.at/api/domain/v1/anonymousToken', 'GET'],
		['https://shop.oebbtickets.at/api/domain/v1/initUserData', 'POST'],
		['https://shop.oebbtickets.at/api/offer/v2/travelActions', 'POST'],
		['https://shop.oebbtickets.at/api/hafas/v4/timetable', 'POST'],
		['https://shop.oebbtickets.at/api/offer/v1/prices?connectionIds%5B%5D=id', 'GET'],
		['https://shop.oebbtickets.at/api/offer/v6/offers', 'POST'],
		['https://ipws.cdis.cz/IP.svc/CreateSession', 'POST'],
		['https://europeansleeperprod-api.azurewebsites.net/api/search/trains', 'POST'],
		['https://europeansleeperprod-api.azurewebsites.net/api/search/availability', 'POST'],
		['https://boka.snalltaget.se/token/v2', 'GET'],
		['https://apiv2.snalltaget.se/orientation/searchjourney', 'POST'],
	])('allows a measured operator endpoint: %s', (url, method) => {
		const body = method === 'POST' || method === 'PUT' ? '' : null
		expect(validateDbRequest({ url, method, headers: {}, body }).url).toBe(url)
	})

	it('scopes the anonymous Snalltåget bearer token to its exact search endpoint', () => {
		const request = validateDbRequest({
			url: 'https://apiv2.snalltaget.se/orientation/searchjourney', method: 'POST',
			headers: { Authorization: `Bearer ${'a'.repeat(80)}` }, body: '{}',
		})
		expect(request.headers.Authorization).toMatch(/^Bearer /)
		expect(() => validateDbRequest({
			url: 'https://boka.snalltaget.se/token/v2', method: 'GET',
			headers: { Authorization: `Bearer ${'a'.repeat(80)}` }, body: null,
		})).toThrow()
		expect(() => validateDbRequest({
			url: 'https://apiv2.snalltaget.se/orientation/searchjourney/hold', method: 'POST',
			headers: {}, body: '{}',
		})).toThrow()
	})

	it('allows the anonymous MAV offer headers without allowing authorization secrets', () => {
		const request = validateDbRequest({
			url: 'https://jegy-a.mav.hu/IK_API_PROD/api/OfferRequestApi/GetOfferRequest',
			method: 'POST',
			headers: {
				Language: 'en', UserSessionId: JSON.stringify('7ced8f41-e278-44d6-a209-7f0626d46f69'),
				Origin: 'https://jegy.mav.hu', Referer: 'https://jegy.mav.hu/',
			},
			body: '{}',
		})
		expect(request.headers).toMatchObject({ Language: 'en', Origin: 'https://jegy.mav.hu' })
	})

	it('allows only the anonymous OEBB API token header', () => {
		const request = validateDbRequest({
			url: 'https://shop.oebbtickets.at/api/offer/v6/offers',
			method: 'POST', headers: { AccessToken: 'anonymous-token', Channel: 'inet' }, body: '{}',
		})
		expect(request.headers).toEqual({ AccessToken: 'anonymous-token', Channel: 'inet' })
		expect(() => validateDbRequest({
			url: 'https://shop.oebbtickets.at/api/order/v1/shoppingCart',
			method: 'POST', headers: {}, body: '{}',
		})).toThrow()
	})

	it.each([
		'https://westbahn.at/account',
		'https://graph.leoexpress.com/admin',
		'https://graph.leoexpress.com/le-admin',
		'https://govolta.nl/api/order',
		'https://govolta.nl/api/live_calendar',
		'https://www.nightjet.com/nj-booking-ocp/cart',
		'https://www.lefrecce.it/Channels.Website.BFF.WEB/website/payment',
		'https://www.lefrecce.it/Channels.Website.BFF.WEB/website/cart/cart-123/checkout',
		'https://api-gateway.intercity.pl/server/private/account',
	])('blocks an unrelated path on an allowed host: %s', url => {
		expect(() => validateDbRequest({ url, method: 'GET', headers: {}, body: null })).toThrow()
	})

	it.each([
		['GET', 'https://www.lefrecce.it/Channels.Website.BFF.WEB/website/ticket/solutions', null],
		['DELETE', 'https://www.lefrecce.it/Channels.Website.BFF.WEB/website/ticket/solutions', null],
		['POST', 'https://www.lefrecce.it/Channels.Website.BFF.WEB/website/cart', '{}'],
		['DELETE', 'https://www.lefrecce.it/Channels.Website.BFF.WEB/website/cart/cart-123/add', null],
		['PUT', 'https://www.lefrecce.it/Channels.Website.BFF.WEB/website/cart/cart-123', ''],
		['GET', 'https://www.lefrecce.it/Channels.Website.BFF.WEB/website/reservation/create', null],
	])('enforces exact per-path methods for Trenitalia (%s %s)', (method, url, body) => {
		expect(() => validateDbRequest({ url, method, headers: {}, body })).toThrow()
	})

	it.each([
		['non-HTTPS URL', { url: 'http://int.bahn.de/x', method: 'GET', headers: {}, body: null }],
		['unknown host', { url: 'https://example.com/x', method: 'GET', headers: {}, body: null }],
		['credentials', { url: 'https://user:pass@int.bahn.de/x', method: 'GET', headers: {}, body: null }],
		['custom port', { url: 'https://int.bahn.de:444/x', method: 'GET', headers: {}, body: null }],
		['unknown method', { url: 'https://int.bahn.de/x', method: 'DELETE', headers: {}, body: null }],
		['unknown header', { url: 'https://int.bahn.de/x', method: 'GET', headers: { Authorization: 'secret' }, body: null }],
		['GET body', { url: 'https://int.bahn.de/x', method: 'GET', headers: {}, body: '{}' }],
	])('rejects %s', (_label, request) => {
		expect(() => validateDbRequest(request)).toThrow()
	})

	it.each([
		['SBB', 'https://shop.sbb.ch/zvs/offers/ir/api/anonymous/ip/trip-offers'],
		['SNCF Connect', 'https://www.sncf-connect.com/bff/api/v1/itineraries'],
	])('keeps removed provider %s outside the desktop transport allowlist', (_provider, url) => {
		expect(() => validateDbRequest({ url, method: 'POST', headers: {}, body: '{}' })).toThrow()
	})
})

describe('safeExternalUrl', () => {
	it.each([
		'https://www.bahn.de/buchung/fahrplan/suche',
		'https://shop.flixbus.de/search',
		'https://westbahn.at/ticketshop/ticket-buchen/',
		'https://www.leoexpress.com/de/search-results',
		'https://govolta.nl/en/boeken/heen?van=amsterdam&naar=berlin&heen=2027-01-14&reizigers=1',
		'https://www.nightjet.com/de/ticket-buchen/#/home?from=8000105&to=8103000&date=2027-01-14',
		'https://regiojet.com/?departureDate=2026-10-13',
		'https://bahnsparer.de/datenschutz',
		'https://www.instagram.com/bahnsparer',
		'https://www.linkedin.com/in/rittermax/',
		'https://www.cd.cz/en/spojeni-a-jizdenka/',
		'https://ebilet.intercity.pl/polaczenia-miedzynarodowe?from=8011102',
		'https://booking.europeansleeper.eu/en/fare-selection',
		'https://boka.snalltaget.se/en?showBooking=true&from=Berlin&to=740000001&single=true&date=2026-09-18',
		'mailto:mail@maxritter.net?subject=Feedback',
	])('allows a known external destination: %s', url => {
		expect(safeExternalUrl(url)).toBe(url)
	})

	// The renderer offers exactly these links from Profil; each must survive the
	// shell's allowlist or the row is a dead action on desktop.
	it.each(socialShareLinks(shareApp()))(
		'lets the $id recommendation out of the desktop shell', ({ href }) => {
			expect(safeExternalUrl(href)).toBe(href)
		},
	)

	it.each([APP_STORE_URL, PLAY_STORE_URL])('lets the store listing row out of the desktop shell: %s', url => {
		expect(safeExternalUrl(url)).toBe(url)
	})

	it.each([
		'https://example.com/',
		'file:///tmp/payload',
		'javascript:alert(1)',
		'ssh://example.com/',
		'https://user:pass@www.bahn.de/',
		'https://www.betterplace.org/spenden/bahnsparer',
	])('blocks an untrusted external destination: %s', url => {
		expect(safeExternalUrl(url)).toBeNull()
	})
})

describe('resolveAppAsset', () => {
	const root = '/tmp/bahnsparer-renderer'

	it('maps the app root and static assets into the renderer bundle', () => {
		expect(resolveAppAsset(root, 'app://bahnsparer/')).toBe(resolve(root, 'index.html'))
		expect(resolveAppAsset(root, 'app://bahnsparer/assets/app.js')).toBe(resolve(root, 'assets/app.js'))
	})

	it.each([
		'app://attacker/index.html',
		'https://bahnsparer/index.html',
		'app://bahnsparer/%2e%2e/package.json',
		'app://bahnsparer/%00index.html',
	])('blocks paths outside the packaged renderer: %s', url => {
		expect(() => resolveAppAsset(root, url)).toThrow()
	})
})
