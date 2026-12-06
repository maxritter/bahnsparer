import { useRef, useState } from 'react'
import type { DbApi } from '../lib/db-api.js'
import type { TrackJourneyDetails } from '../lib/journeys.js'
import { sharedJourneyId } from '../lib/share-import.js'
import { parseShopLink } from '../lib/shop-link.js'
import type { Connection, FareOptions, Station } from '../lib/types.js'
import { manualFlexTicket, searchLinkPlan, validFare, withRoute, type DayRange } from './AddJourneyForm-logic.js'
import type { StationInputHandle } from './StationInput.js'

type View = 'add' | 'pick' | 'db'
export type PickKind = 'journey' | 'ticket'

export const sheetTitle = (view: View | null, pickKind: PickKind): string => {
	if (view !== 'pick') {
		return 'Fahrt hinzuf\u00fcgen'
	}
	return pickKind === 'ticket' ? 'Zug f\u00fcr dein Flex-Ticket' : 'Verbindung ausw\u00e4hlen'
}

/** Everything the add sheet remembers between renders. */
export const useAddJourneyState = (earliestDay: string, defaultOpen: boolean | undefined) => {
	const [view, setView] = useState<View | null>(defaultOpen === true ? 'add' : null)
	const [pickKind, setPickKind] = useState<PickKind>('journey')
	const [origin, setOrigin] = useState<Station | null>(null)
	const [destination, setDestination] = useState<Station | null>(null)
	const [day, setDay] = useState(earliestDay)
	const [link, setLink] = useState('')
	const [linkError, setLinkError] = useState<string | null>(null)
	const [importing, setImporting] = useState(false)
	const [routeOpen, setRouteOpen] = useState(false)
	const [ticketOpen, setTicketOpen] = useState(false)
	const [ticketFare, setTicketFare] = useState('')
	const [ticketBoughtWithDb, setTicketBoughtWithDb] = useState(false)
	const [picked, setPicked] = useState<Connection | null>(null)
	const [error, setError] = useState<string | null>(null)

	// Typed but never picked still names a station: resolve it on submit, as the
	// search form does (report, 2026-09-21: no list, then "aus der Liste"). The
	// resolved pick lands in state before the picker renders from it.
	const ticketOriginField = useRef<StationInputHandle>(null)
	const ticketDestinationField = useRef<StationInputHandle>(null)
	const journeyOriginField = useRef<StationInputHandle>(null)
	const journeyDestinationField = useRef<StationInputHandle>(null)
	const resolving = useRef(false)

	return {
		view, setView,
		pickKind, setPickKind,
		origin, setOrigin,
		destination, setDestination,
		day, setDay,
		link, setLink,
		linkError, setLinkError,
		importing, setImporting,
		routeOpen, setRouteOpen,
		ticketOpen, setTicketOpen,
		ticketFare, setTicketFare,
		ticketBoughtWithDb, setTicketBoughtWithDb,
		picked, setPicked,
		error, setError,
		fields: {
			ticket: { origin: ticketOriginField, destination: ticketDestinationField },
			journey: { origin: journeyOriginField, destination: journeyDestinationField },
		},
		resolving,
	}
}

type AddJourneyState = ReturnType<typeof useAddJourneyState>

/** What the sheet needs from outside to load and record a journey. */
export interface AddJourneyDeps {
	api: DbApi
	options: FareOptions
	range: DayRange
	onTrack: (connection: Connection, details?: TrackJourneyDetails) => void
}

export const closeSheet = (sheet: AddJourneyState): void => {
	sheet.setView(null)
	sheet.setPicked(null)
	sheet.setError(null)
	sheet.setLinkError(null)
	sheet.setPickKind('journey')
}

const openPick = (sheet: AddJourneyState, kind: PickKind): void => {
	sheet.setError(null)
	sheet.setPicked(null)
	sheet.setPickKind(kind)
	sheet.setView('pick')
}

const importSharedLink = async (sheet: AddJourneyState, { api, options, onTrack }: AddJourneyDeps): Promise<void> => {
	sheet.setImporting(true)
	sheet.setLinkError(null)
	try {
		const connection = await api.journeyFromShare(sheet.link, options)
		if (connection) {
			onTrack(connection)
			sheet.setLink('')
			closeSheet(sheet)
		} else {
			sheet.setLinkError('Die geteilte Verbindung konnte nicht gefunden werden.')
		}
	} catch {
		sheet.setLinkError('Die Verbindung konnte nicht geladen werden. Pr\u00fcfe den Link und versuche es erneut.')
	} finally {
		sheet.setImporting(false)
	}
}

// A search link names the route and the day, not the train: fill the
// form from it and go straight to the trains of that day.
const applySearchLink = (sheet: AddJourneyState, range: DayRange): void => {
	const parsed = parseShopLink(sheet.link)
	if (!parsed) {
		sheet.setLinkError('Der Link enth\u00e4lt keine vollst\u00e4ndige bahn.de-Suche.')
		return
	}
	const plan = searchLinkPlan(parsed, sheet.day, range)
	sheet.setOrigin(plan.origin)
	sheet.setDestination(plan.destination)
	sheet.setDay(plan.day)
	sheet.setLinkError(null)
	sheet.setLink('')
	sheet.setPicked(null)
	sheet.setPickKind('journey')
	sheet.setError(plan.problem)
	if (plan.problem) {
		sheet.setRouteOpen(true)
	} else {
		sheet.setView('pick')
	}
}

export const applyLink = (sheet: AddJourneyState, deps: AddJourneyDeps): void => {
	if (sharedJourneyId(sheet.link)) {
		void importSharedLink(sheet, deps)
	} else {
		applySearchLink(sheet, deps.range)
	}
}

const pickTicketTrain = (sheet: AddJourneyState): void => {
	if (validFare(sheet.ticketFare) === null) {
		sheet.setError('Gib den gezahlten Fahrpreis gr\u00f6\u00dfer als 0 Euro ein.')
	} else {
		openPick(sheet, 'ticket')
	}
}

/** Submit of either route form: check the route, then open the matching train list. */
export const submitRoute = (sheet: AddJourneyState, kind: PickKind, range: DayRange): void => {
	const fields = sheet.fields[kind]
	withRoute({
		origin: sheet.origin,
		destination: sheet.destination,
		day: sheet.day,
		range,
		originField: fields.origin,
		destinationField: fields.destination,
		resolving: sheet.resolving,
		onChecked: problem => {
			if (problem) {
				sheet.setError(problem)
			} else if (kind === 'ticket') {
				pickTicketTrain(sheet)
			} else {
				openPick(sheet, 'journey')
			}
		},
	})
}

export const confirmJourney = (sheet: AddJourneyState, onTrack: AddJourneyDeps['onTrack']): void => {
	if (sheet.picked) {
		onTrack(sheet.picked)
		closeSheet(sheet)
	} else {
		sheet.setError('Bitte eine Verbindung w\u00e4hlen.')
	}
}

export const confirmTicket = (sheet: AddJourneyState, connection: Connection, onTrack: AddJourneyDeps['onTrack']): void => {
	const fare = validFare(sheet.ticketFare)
	if (fare !== null) {
		onTrack(connection, {
			farePaidEur: fare,
			existingTicket: manualFlexTicket(sheet.ticketBoughtWithDb),
		})
		closeSheet(sheet)
	}
}

/** Opening one way to add closes the other and clears its error. */
export const toggleDisclosure = (sheet: AddJourneyState, kind: PickKind, open: boolean): void => {
	const [setOwn, setOther] = kind === 'ticket'
		? [sheet.setTicketOpen, sheet.setRouteOpen]
		: [sheet.setRouteOpen, sheet.setTicketOpen]
	setOwn(open)
	if (open) {
		setOther(false)
		sheet.setError(null)
	}
}
