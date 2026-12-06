// The account reads the import layer uses: identity, BahnBonus status, the
// journey overview and single orders or saved trips. Split from db-account.ts;
// every request goes through the session's authenticated request.

import { parseBahnBonus, type BahnBonus } from './bahnbonus.js'
import type { DbAccountClient, DbAccountJourneyOverview } from './db-account.js'
import {
	accountIdFromToken,
	DbAccountError,
	formBody,
	jsonObject,
	parseOverview,
	parseProfile,
	type LoadedProfile,
} from './db-account-codec.js'
import type { DbAccountSession, ProfileCache } from './db-account-session.js'

const MOB_BASE = 'https://app.services-bahn.de/mob'

const MEDIA = {
	profile: 'application/x.db.vendo.mob.kundenkonto.v7+json',
	overview: 'application/x.db.vendo.mob.reisenuebersicht.v7+json',
	order: 'application/x.db.vendo.mob.auftraege.v11+json',
	saved: 'application/x.db.vendo.mob.freiereisen.v5+json',
	bahnBonus: 'application/x.db.vendo.mob.bahnbonus.v1+json',
} as const

type DbAccountReads = Pick<
	DbAccountClient,
	'loadIdentity' | 'loadBahnBonus' | 'loadJourneyOverview' | 'loadOrderJourney' | 'loadSavedJourney'
>

const succeeded = (status: number): boolean => status >= 200 && status < 300

const requireAccountId = (token: string): string => {
	const accountId = accountIdFromToken(token)
	if (!accountId) {
		throw new DbAccountError('DB account id is missing from the access token')
	}
	return accountId
}

const requestObject = async (
	session: DbAccountSession,
	method: string,
	url: string,
	media: string,
	body: string | null = null,
): Promise<Record<string, unknown>> => {
	const response = await session.authenticatedResponse(method, url, media, body)
	if (!succeeded(response.status)) {
		throw new DbAccountError(`DB account request failed with HTTP ${response.status}`, response.status)
	}
	return jsonObject(response, 'DB account endpoint')
}

/** One order or saved trip: null when DB no longer has it. */
const optionalJourney = async (
	session: DbAccountSession, url: string, media: string, label: string,
): Promise<unknown> => {
	const response = await session.authenticatedResponse('GET', url, media)
	if (response.status === 404) {
		return null
	}
	if (!succeeded(response.status)) {
		throw new DbAccountError(`${label} request failed with HTTP ${response.status}`, response.status)
	}
	return jsonObject(response, label)
}

const fetchProfile = async (session: DbAccountSession, profiles: ProfileCache): Promise<LoadedProfile> => {
	const generation = session.generation()
	session.assertActive(generation)
	const accountId = requireAccountId(await session.validAccessToken())
	const profile = await requestObject(
		session,
		'POST',
		`${MOB_BASE}/kundenkonten/${encodeURIComponent(accountId)}`,
		MEDIA.profile,
		'',
	)
	const loaded = parseProfile(profile)
	session.assertActive(generation)
	profiles.profile = loaded
	return loaded
}

/** The cached profile, or the one request already loading it, or a new one. */
const loadProfile = (session: DbAccountSession, profiles: ProfileCache): Promise<LoadedProfile> => {
	if (profiles.profile) {
		return Promise.resolve(profiles.profile)
	}
	if (profiles.inFlight !== null) {
		return profiles.inFlight
	}
	profiles.inFlight = fetchProfile(session, profiles).finally(() => {
		profiles.inFlight = null
	})
	return profiles.inFlight
}

const fetchBahnBonus = async (session: DbAccountSession): Promise<BahnBonus> => {
	const generation = session.generation()
	const token = await session.validAccessToken()
	session.assertActive(generation)
	const accountId = requireAccountId(token)
	const body = await requestObject(
		session,
		'GET',
		`${MOB_BASE}/kundenkonten/${encodeURIComponent(accountId)}/bbStatus`,
		MEDIA.bahnBonus,
	)
	session.assertActive(generation)
	return parseBahnBonus(body)
}

const fetchJourneyOverview = async (
	session: DbAccountSession, profiles: ProfileCache,
): Promise<DbAccountJourneyOverview> => {
	const customerProfileId = (await loadProfile(session, profiles)).id
	const query = formBody({
		kundenprofilId: customerProfileId,
		nurAktuelleAuftraege: 'false',
	})
	const body = await requestObject(
		session,
		'GET',
		`${MOB_BASE}/reisenuebersicht?${query}`,
		MEDIA.overview,
	)
	return parseOverview(body)
}

/** Create the reads on top of a session and the profile cache it resets. */
export const createDbAccountReads = (session: DbAccountSession, profiles: ProfileCache): DbAccountReads => ({
	loadIdentity: async () => (await loadProfile(session, profiles)).identity,
	loadBahnBonus: () => fetchBahnBonus(session),
	loadJourneyOverview: () => fetchJourneyOverview(session, profiles),
	loadOrderJourney: (orderNumber, customerRequestId) => optionalJourney(
		session,
		`${MOB_BASE}/auftrag/${encodeURIComponent(orderNumber)}`
			+ `/kundenwunsch/${encodeURIComponent(customerRequestId)}`,
		MEDIA.order,
		'DB order',
	),
	loadSavedJourney: rkUuid => optionalJourney(
		session,
		`${MOB_BASE}/reisen/${encodeURIComponent(rkUuid)}?alternativeHalteBerechnung=true`,
		MEDIA.saved,
		'DB saved journey',
	),
})
