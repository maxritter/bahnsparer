import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ALL_WEEKDAYS } from '../lib/calendar.js'
import { loadComparison } from './useDayComparison-load.js'
import {
	abortRunning,
	cancelComparison,
	initial,
	isLoading,
	type ComparisonLeg,
	type ComparisonRefs,
	type DayComparisonInput,
	type RunningLoad,
	type Session,
} from './useDayComparison-session.js'

export type { ComparisonLeg, ComparisonLoadStatus } from './useDayComparison-session.js'

/** Search-local additions; no setting, initial search input or background budget is changed. */
export const useDayComparison = (props: DayComparisonInput) => {
	const [session, setSession] = useState<Session>(() => initial(props.query?.id ?? null))
	const latest = useRef(props)
	latest.current = props
	const running = useRef<RunningLoad | null>(null)
	const id = props.query?.id ?? null
	const active = session.id === id ? session : initial(id)
	useEffect(() => {
		abortRunning(running)
		setSession(initial(id))
		return () => {
			abortRunning(running)
		}
	}, [id])
	const ranges = useMemo(() => ({
		outbound: active.ranges.outbound ?? props.query?.outbound.span,
		inbound: active.ranges.inbound ?? props.query?.inbound?.span,
	}), [active.ranges, props.query])
	const stateRef = useRef({ active, ranges })
	stateRef.current = { active, ranges }
	const refs = useMemo<ComparisonRefs>(() => ({ latest, state: stateRef, running, setSession }), [])
	const cancel = useCallback(() => cancelComparison(refs), [refs])
	const setWeekdays = useCallback((leg: ComparisonLeg, weekdays: readonly number[]) => {
		const clean = ALL_WEEKDAYS.filter(day => weekdays.includes(day))
		if (clean.length === 0 || isLoading(running.current)) {
			return
		}
		setSession(current => ({ ...current, weekdays: { ...current.weekdays, [leg]: clean } }))
	}, [])
	const load = useCallback(
		(leg: ComparisonLeg, until: string, minDay?: string): Promise<void> => loadComparison(refs, leg, until, minDay),
		[refs],
	)
	return { ranges, weekdays: active.weekdays, status: active.status, setWeekdays, load, cancel,
		busy: Object.values(active.status).some(status => status.busy) }
}
