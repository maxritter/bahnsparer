import { useRef, type RefObject } from 'react'
import type { Station } from '../lib/types.js'
import { canResolveStation, resolveStation, STATION_CHOICE_ERROR } from './AddWatchFormRules.js'
import type { StationInputHandle } from './StationInput.js'

/**
 * Submits with both stations, resolving typed but never picked text first.
 * A second submit while that resolution runs is ignored.
 */
export const useStationSubmit = ({ origin, destination, onStations, onError }: {
	origin: Station | null
	destination: Station | null
	onStations: (origin: Station, destination: Station) => void
	onError: (message: string) => void
}): {
	originField: RefObject<StationInputHandle | null>
	destinationField: RefObject<StationInputHandle | null>
	submit: (event: React.SubmitEvent<HTMLFormElement>) => Promise<void>
} => {
	const originField = useRef<StationInputHandle>(null)
	const destinationField = useRef<StationInputHandle>(null)
	const resolving = useRef(false)

	const resolveBoth = async (): Promise<void> => {
		resolving.current = true
		try {
			const [resolvedOrigin, resolvedDestination] = await Promise.all([
				resolveStation(origin, originField),
				resolveStation(destination, destinationField),
			])
			if (resolvedOrigin && resolvedDestination) {
				onStations(resolvedOrigin, resolvedDestination)
			} else {
				onError(STATION_CHOICE_ERROR)
			}
		} finally {
			resolving.current = false
		}
	}

	const submit = async (event: React.SubmitEvent<HTMLFormElement>): Promise<void> => {
		event.preventDefault()
		if (origin && destination) {
			onStations(origin, destination)
		} else if (!canResolveStation(origin, originField) || !canResolveStation(destination, destinationField)) {
			onError(STATION_CHOICE_ERROR)
		} else if (!resolving.current) {
			await resolveBoth()
		}
	}

	return { originField, destinationField, submit }
}
