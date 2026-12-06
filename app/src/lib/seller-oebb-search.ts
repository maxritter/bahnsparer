import type { OebbExactFareContext } from './seller-oebb.js'
import { exactConnection, type ExactConnection } from './seller-oebb-legs.js'
import { ok, stepFailure, type ShopSession, type Step } from './seller-oebb-session.js'
import {
	OFFERS_ENDPOINT, PRICES_ENDPOINT, TIMETABLE_ENDPOINT, TRAVEL_ACTIONS_ENDPOINT, debugFilter,
	directPassenger, getRequest, postRequest, requestJson,
} from './seller-oebb-transport.js'
import {
	INCOMPLETE_RESPONSE, INVALID_RESPONSE, arrayValue, finiteNumber, integer, isPresent, objectArray,
	objectValue, positive, stringValue,
} from './seller-oebb-values.js'

const TRAVEL_ACTION_ID = /^[a-f0-9]{32}$/i
const MAX_TRAVEL_ACTIONS = 4
const MAX_PASSENGER_ID = 2_147_483_647

interface ConnectionSearch {
	connection: ExactConnection | null
	passengerId: number
	passenger: Record<string, unknown>
}

export interface DirectOfferProof {
	connection: ExactConnection
	passengerId: number
	price: number
	offers: unknown
}

const matchingTimetableAction = (
	action: Record<string, unknown> | null,
	context: OebbExactFareContext,
): action is Record<string, unknown> => {
	if (action?.type !== 'timetable' || objectValue(action.entrypoint)?.id !== 'timetable') {
		return false
	}
	return integer(objectValue(action.from)?.number) === context.origin.searchNumber &&
		integer(objectValue(action.to)?.number) === context.destination.searchNumber &&
		TRAVEL_ACTION_ID.test(stringValue(action.id) ?? '')
}

const timetableActions = async (session: ShopSession): Promise<Step<Record<string, unknown>[]>> => {
	const travelResult = await requestJson(session.transport, postRequest(TRAVEL_ACTIONS_ENDPOINT, {
		departureTime: true,
		from: session.from,
		to: session.to,
		datetime: session.departure,
		customerVias: [],
		travelActionTypes: ['timetable'],
		filter: { productTypes: [], history: true, maxEntries: 5, channel: 'inet' },
	}, session.accessToken))
	if (!travelResult.ok) {
		return travelResult
	}
	const actions = objectArray(objectValue(travelResult.data)?.travelActions)
		.filter(action => matchingTimetableAction(action, session.context))
	return actions.length === 0 || actions.length > MAX_TRAVEL_ACTIONS
		? stepFailure(INCOMPLETE_RESPONSE)
		: ok(actions)
}

const checkedPassengerId = (randomPassengerId: () => number): Step<number> => {
	let passengerId: number
	try {
		passengerId = randomPassengerId()
	} catch {
		return stepFailure('network', true)
	}
	return Number.isSafeInteger(passengerId) && passengerId >= 1 && passengerId <= MAX_PASSENGER_ID
		? ok(passengerId)
		: stepFailure(INVALID_RESPONSE)
}

const actionConnections = async (
	session: ShopSession,
	action: Record<string, unknown>,
	passenger: Record<string, unknown>,
): Promise<Step<ExactConnection[]>> => {
	const timetableResult = await requestJson(session.transport, postRequest(TIMETABLE_ENDPOINT, {
		travelActionId: action.id,
		datetimeDeparture: session.departure,
		filter: {
			regionaltrains: false, direct: false, wheelchair: false, bikes: false,
			trains: false, motorail: false, connections: [],
		},
		passengers: [passenger],
		entryPointId: 'timetable',
		count: 5,
		debugFilter: debugFilter(),
		sortType: 'DEPARTURE',
		from: session.from,
		to: session.to,
	}, session.accessToken))
	if (!timetableResult.ok) {
		return timetableResult
	}
	return ok(arrayValue(objectValue(timetableResult.data)?.connections)
		.map(value => exactConnection(value, session.context))
		.filter(isPresent))
}

/** The one exact connection across every timetable action, or null when none runs. */
const uniqueConnection = async (
	session: ShopSession,
	actions: readonly Record<string, unknown>[],
	passenger: Record<string, unknown>,
): Promise<Step<ExactConnection | null>> => {
	const connectionsById = new Map<string, ExactConnection>()
	for (const action of actions) {
		const exact = await actionConnections(session, action, passenger)
		if (!exact.ok) {
			return exact
		}
		for (const connection of exact.value) {
			connectionsById.set(connection.id, connection)
		}
	}
	const connections = [...connectionsById.values()]
	return connections.length > 1 ? stepFailure(INCOMPLETE_RESPONSE) : ok(connections[0] ?? null)
}

export const searchConnection = async (
	session: ShopSession,
	randomPassengerId: () => number,
): Promise<Step<ConnectionSearch>> => {
	const actions = await timetableActions(session)
	if (!actions.ok) {
		return actions
	}
	const passengerId = checkedPassengerId(randomPassengerId)
	if (!passengerId.ok) {
		return passengerId
	}
	const passenger = directPassenger(passengerId.value)
	const connection = await uniqueConnection(session, actions.value, passenger)
	return connection.ok
		? ok({ connection: connection.value, passengerId: passengerId.value, passenger })
		: connection
}

const priceRowMatches = (row: Record<string, unknown> | null, connectionId: string): boolean =>
	row?.connectionId === connectionId && row.firstClass === false && row.offerError === false &&
	positive(finiteNumber(row.price))

const connectionPrice = async (session: ShopSession, connection: ExactConnection): Promise<Step<number>> => {
	const priceUrl = `${PRICES_ENDPOINT}?connectionIds%5B%5D=${encodeURIComponent(connection.id)}` +
		'&sortType=DEPARTURE&bestPriceId=undefined'
	const pricesResult = await requestJson(session.transport, getRequest(priceUrl, session.accessToken))
	if (!pricesResult.ok) {
		return pricesResult
	}
	const rows = objectArray(objectValue(pricesResult.data)?.offers)
		.filter(row => priceRowMatches(row, connection.id))
	const price = rows.length === 1 ? finiteNumber(rows[0]?.price) : null
	return price === null ? stepFailure(INCOMPLETE_RESPONSE) : ok(price)
}

export const pricedProof = async (
	session: ShopSession,
	connection: ExactConnection,
	search: ConnectionSearch,
): Promise<Step<DirectOfferProof>> => {
	const price = await connectionPrice(session, connection)
	if (!price.ok) {
		return price
	}
	const offersResult = await requestJson(session.transport, postRequest(OFFERS_ENDPOINT, {
		selection: { connectionId: connection.id, offerSections: [] },
		ignoreSelectionOnOfferChange: false,
		passengers: [search.passenger],
		debugFilter: debugFilter(),
		datetime: session.departure.slice(0, 19),
	}, session.accessToken))
	if (!offersResult.ok) {
		return offersResult
	}
	return ok({ connection, passengerId: search.passengerId, price: price.value, offers: offersResult.data })
}
