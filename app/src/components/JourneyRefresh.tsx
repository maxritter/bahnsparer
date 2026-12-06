import { useState } from 'react'
import { formatClock } from '../lib/filters.js'
import type {
	JourneyConnectionChange,
	JourneyConnectionCheck,
	TrackedJourney,
} from '../lib/journeys.js'
import { DeleteDialog } from './DeleteDialog.js'

const connectionChangeCopy = (change: JourneyConnectionChange): string => {
	if (change.kind === 'stop-cancelled') {
		return `Halt ${change.station} entf\u00e4llt`
	}
	if (change.kind === 'stop-missing') {
		return `${change.station} ist in der aktuellen Zugfolge nicht enthalten`
	}
	if (change.kind === 'departure-time' || change.kind === 'arrival-time') {
		const event = change.kind === 'departure-time' ? 'Abfahrt' : 'Ankunft'
		return `${event} in ${change.station}: ${formatClock(change.current ?? '')} statt ${formatClock(change.previous ?? '')}`
	}
	const current = change.current || 'noch offen'
	const previous = change.previous || 'keine Angabe'
	return `Gleis in ${change.station}: ${current} statt ${previous}`
}

const connectionCheckHeadline = (count: number, partial: boolean): string => {
	if (count > 0) {
		const noun = count === 1 ? '\u00c4nderung' : '\u00c4nderungen'
		return `${count} ${noun} gefunden`
	}
	return partial ? 'Teilweise neu eingelesen' : 'Keine \u00c4nderungen gefunden'
}

const ConnectionCheckResult = ({ check }: { check: JourneyConnectionCheck }) => {
	const count = check.changes.length
	if (check.resolvedLegs === 0) {
		return (
			<div className="journey-refresh-result" role="status">
				<strong>Keine aktuellen Zugdaten gefunden</strong>
				<p className="caption">Die gespeicherte Verbindung bleibt unver&auml;ndert. Versuche es sp&auml;ter erneut.</p>
			</div>
		)
	}
	const partial = check.resolvedLegs < check.totalLegs
	return (
		<div className={`journey-refresh-result${count > 0 ? ' has-changes' : ''}`} role="status">
			<strong>{connectionCheckHeadline(count, partial)}</strong>
			{count > 0 && (
				<ul>
					{check.changes.map((change, index) => (
						<li key={`${change.kind}-${change.legIndex}-${change.station}-${index}`}>
							{connectionChangeCopy(change)}
						</li>
					))}
				</ul>
			)}
			{partial && (
				<p className="caption">
					{check.resolvedLegs} von {check.totalLegs} Z&uuml;gen konnten neu eingelesen werden.
					{count === 0 && ' In den gelesenen Z\u00fcgen wurden keine \u00c4nderungen gefunden.'}
				</p>
			)}
		</div>
	)
}

/** Re-read and delete actions for one stored journey, including all result states. */
export const JourneyActions = ({ journey, route, onRefresh, onRemove }: {
	journey: TrackedJourney
	route: string
	onRefresh?: () => Promise<void>
	onRemove: () => void
}) => {
	const [refreshing, setRefreshing] = useState(false)
	const [refreshError, setRefreshError] = useState<string | null>(null)
	const refresh = async (): Promise<void> => {
		if (!onRefresh || refreshing) {
			return
		}
		setRefreshing(true)
		setRefreshError(null)
		try {
			await onRefresh()
		} catch {
			setRefreshError('Die Verbindung konnte nicht neu eingelesen werden. Versuche es sp\u00e4ter erneut.')
		} finally {
			setRefreshing(false)
		}
	}
	return (
		<>
			<div className="journey-actions">
				{onRefresh && (
					<button type="button" className="book is-quiet" disabled={refreshing} onClick={() => void refresh()}>
						{refreshing ? 'Verbindung wird neu eingelesen \u2026' : 'Verbindung neu einlesen'}
					</button>
				)}
				<DeleteDialog
					triggerLabel={'Fahrt l\u00f6schen'}
					title={'Fahrt l\u00f6schen?'}
					description={`${route} und die aufgezeichnete Ankunft werden dauerhaft entfernt.`}
					onConfirm={onRemove}
				/>
			</div>
			{refreshError && <p className="error" role="alert">{refreshError}</p>}
			{journey.connectionCheck && <ConnectionCheckResult check={journey.connectionCheck} />}
		</>
	)
}
