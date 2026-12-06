import { type RefObject, type SubmitEvent, useEffect, useRef, useState } from 'react'
import type { StationInputHandle } from './StationInput.js'
import type { FareFilters, FareOptions, Station, Traveller } from '../lib/types.js'

export type OptionsPanel = 'travellers' | 'connections'

export interface OptionsDraft {
	options: FareOptions
	filters: FareFilters
	compareFirstClass: boolean
}

const isYouthAge = (age: number): boolean => Number.isInteger(age) && age >= 15 && age <= 26

/** A Jugendlicher's age, when given, has to be one DB sells the youth fare for. */
const hasValidAge = (person: Traveller): boolean =>
	person.type !== 'JUGENDLICHER' || person.age === undefined || isYouthAge(person.age)

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

const draftDiffers = (draft: OptionsDraft, applied: OptionsDraft): boolean =>
	!sameJson(draft.options, applied.options) ||
	!sameJson(draft.filters, applied.filters) ||
	draft.compareFirstClass !== applied.compareFirstClass

/*
 * The sheet edits a draft. Uebernehmen hands it over in one step; closing
 * the sheet any other way keeps the options the card already states.
 */
export const useOptionsDraft = ({ applied, onOptions, onFilters, onCompareFirstClass, onApplied }: {
	applied: OptionsDraft
	onOptions: (next: FareOptions) => void
	onFilters: (next: FareFilters) => void
	onCompareFirstClass: (next: boolean) => void
	onApplied: () => void
}) => {
	const [panel, setPanel] = useState<OptionsPanel>('travellers')
	const [draft, setDraft] = useState<OptionsDraft | null>(null)
	const [filtersValid, setFiltersValid] = useState(true)
	/*
	 * The X on a changed draft asks first (Max, 2026-09-08): people changed the
	 * party, closed the sheet and never saw the Uebernehmen at its foot.
	 */
	const [askDiscard, setAskDiscard] = useState(false)

	const draftValid = filtersValid && (draft?.options.travellers.every(hasValidAge) ?? true)
	const draftChanged = draft !== null && (!filtersValid || draftDiffers(draft, applied))

	const openOptions = (next: OptionsPanel): void => {
		setPanel(next)
		setFiltersValid(true)
		setDraft(applied)
	}
	const applyOptions = (): void => {
		if (!draft || !draftValid) {
			return
		}
		onOptions(draft.options)
		onFilters(draft.filters)
		if (draft.compareFirstClass !== applied.compareFirstClass) {
			onCompareFirstClass(draft.compareFirstClass)
		}
		setDraft(null)
		setAskDiscard(false)
		onApplied()
	}
	const closeOptions = (): void => {
		if (draftChanged) {
			setAskDiscard(true)
		} else {
			setDraft(null)
		}
	}
	const discardOptions = (): void => {
		setAskDiscard(false)
		setDraft(null)
	}
	const updateDraft = (part: Partial<OptionsDraft>): void => {
		setDraft(current => (current ? { ...current, ...part } : null))
	}

	return {
		panel, draft, draftValid, askDiscard,
		openOptions, applyOptions, closeOptions, discardOptions, updateDraft, setFiltersValid,
		keepDraft: () => setAskDiscard(false),
	}
}

export interface MissingStations {
	origin: boolean
	destination: boolean
}

const missingOf = (origin: Station | null, destination: Station | null): MissingStations =>
	({ origin: !origin, destination: !destination })

/** Whether every station the form asked for has been chosen since. */
const missingSettled = (missing: MissingStations, origin: Station | null, destination: Station | null): boolean =>
	(!missing.origin || origin !== null) && (!missing.destination || destination !== null)

/** A filled field, or one holding text a lookup could still match. */
const resolvable = (station: Station | null, field: StationInputHandle | null): boolean =>
	station !== null || field?.canResolve() === true

/** The station a field stands for: the one chosen, or DB's top match for its text. */
const lookUpStations = (
	origin: Station | null,
	destination: Station | null,
	originField: StationInputHandle | null,
	destinationField: StationInputHandle | null,
): Promise<[Station | null, Station | null]> => Promise.all([
	origin ?? originField?.resolve() ?? null,
	destination ?? destinationField?.resolve() ?? null,
])

const bothResolvable = (
	origin: Station | null,
	destination: Station | null,
	originField: StationInputHandle | null,
	destinationField: StationInputHandle | null,
): boolean => resolvable(origin, originField) && resolvable(destination, destinationField)

/** The stations a failed search asked for, cleared once both are chosen. */
const useMissingStations = (origin: Station | null, destination: Station | null) => {
	const state = useState<MissingStations | null>(null)
	const [missing, setMissing] = state
	useEffect(() => {
		if (missing && missingSettled(missing, origin, destination)) {
			setMissing(null)
		}
	}, [missing, setMissing, origin, destination])
	return state
}

export const missingText = (missing: MissingStations): string => {
	if (missing.origin && missing.destination) {
		return 'Bitte Start- und Zielbahnhof aus der Liste ausw\u00e4hlen.'
	}
	return missing.origin
		? 'Bitte den Startbahnhof aus der Liste ausw\u00e4hlen.'
		: 'Bitte den Zielbahnhof aus der Liste ausw\u00e4hlen.'
}

/*
 * A search without two resolved stations does not leave the form. The
 * fields settle on DB's top match by themselves (StationInput), so this
 * is the rare case of text DB could not match at all - and then the
 * answer stands where the finger is, above the button, and the field is
 * marked (Max, 2026-09-17: the alert under the routes went unseen and the
 * button looked dead).
 */
export const useStationSubmit = ({ origin, destination, onSubmit }: {
	origin: Station | null
	destination: Station | null
	onSubmit: (resolved: { origin: Station, destination: Station }) => void
}) => {
	const [missing, setMissing] = useMissingStations(origin, destination)
	/*
	 * Typed but never picked - the list failed to load, or never showed - is
	 * still a station the traveller named: look it up now and take DB's top
	 * match, as leaving the field would have (report, 2026-09-21: no list
	 * appeared, and the form asked for a pick from it).
	 */
	const originField: RefObject<StationInputHandle | null> = useRef<StationInputHandle>(null)
	const destinationField: RefObject<StationInputHandle | null> = useRef<StationInputHandle>(null)
	const resolving = useRef(false)
	/** Shown on the button while typed stations are looked up, so the tap is answered. */
	const [resolvingStations, setResolvingStations] = useState(false)

	/** Run a station lookup with the button saying so, and never two at once. */
	const whileResolving = async <T>(work: () => Promise<T>): Promise<T> => {
		resolving.current = true
		setResolvingStations(true)
		try {
			return await work()
		} finally {
			resolving.current = false
			setResolvingStations(false)
		}
	}

	const submit = async (event: SubmitEvent<HTMLFormElement>): Promise<void> => {
		event.preventDefault()
		if (resolving.current) {
			return
		}
		// An empty field cannot resolve: say so in the same tick, without a request.
		if (!bothResolvable(origin, destination, originField.current, destinationField.current)) {
			setMissing(missingOf(origin, destination))
			return
		}
		const [resolvedOrigin, resolvedDestination] = origin && destination
			? [origin, destination]
			: await whileResolving(() => lookUpStations(origin, destination, originField.current, destinationField.current))
		if (resolvedOrigin && resolvedDestination) {
			setMissing(null)
			onSubmit({ origin: resolvedOrigin, destination: resolvedDestination })
		} else {
			setMissing(missingOf(resolvedOrigin, resolvedDestination))
		}
	}

	return { missing, originField, destinationField, resolvingStations, submit }
}
