import { useEffect, useState } from 'react'
import {
	dbImportCandidates, type DbImportCandidate, type PreparedDbAccountJourneyImport,
} from '../lib/db-account-import.js'
import type { TrackedJourney } from '../lib/journeys.js'
import { shortDate } from '../lib/labels.js'
import { Sheet } from './Sheet.js'
import type { DbImportStatus } from './SyncSettings.js'

type Fetch =
	| { kind: 'idle' }
	| { kind: 'loading' }
	| { kind: 'failed' }
	| { kind: 'done', prepared: PreparedDbAccountJourneyImport, candidates: DbImportCandidate[] }

/** The one line under a booking: day, trains, and the facts the order carries. */
const candidateFacts = (candidate: DbImportCandidate): string => {
	const { journey } = candidate
	const trains = journey.legs.map(leg => leg.line).slice(0, 3).join(' \u2192 ')
	const booking = journey.booking
	return [
		candidate.past ? 'vergangen' : null,
		shortDate(journey.legs[0].departure.slice(0, 10)),
		trains,
		booking?.offerName ?? null,
		booking?.travelClass ? (booking.travelClass === 'first' ? '1. Klasse' : '2. Klasse') : null,
		booking?.travellerCount
			? (booking.travellerCount === 1 ? '1 Reisender' : `${booking.travellerCount} Reisende`)
			: null,
		booking?.seatReservation ? 'Sitzplatz' : null,
		candidate.duplicate ? 'bereits in deiner Liste' : null,
	].filter((part): part is string => part !== null).join(' \u00b7 ')
}

const route = (journey: TrackedJourney): string =>
	`${journey.legs[0].from} \u2192 ${journey.legs[journey.legs.length - 1].to}`

/**
 * The DB-account import as a selection sheet (F9, 2026-08 design): every
 * fetched booking as one checkbox row, duplicates unchecked and labelled, the
 * count live in the primary action. The connection itself is managed in
 * Profil - this sheet only reads it.
 */
export const DbImportSheet = ({
	open, status, existing, now, prepare, onCommit, onOpenProfile, onClose,
}: {
	open: boolean
	status: DbImportStatus
	/** The stored list, for the duplicate mark on each row. */
	existing: TrackedJourney[]
	now: number
	/** Fetches the account's bookings without committing them. */
	prepare: () => Promise<PreparedDbAccountJourneyImport>
	/** Commits the chosen bookings, by their DB identity. */
	onCommit: (prepared: PreparedDbAccountJourneyImport, selection: string[]) => void
	onOpenProfile: () => void
	onClose: () => void
}) => {
	const [fetch, setFetch] = useState<Fetch>({ kind: 'idle' })
	const [chosen, setChosen] = useState<Set<string>>(new Set())
	const connected = status.identity !== null || status.phase === 'signedIn' || status.phase === 'importing'
	const busy = status.phase === 'authenticating' || status.phase === 'importing'

	useEffect(() => {
		if (!open || !connected) {
			setFetch({ kind: 'idle' })
			return
		}
		let cancelled = false
		setFetch({ kind: 'loading' })
		prepare()
			.then(prepared => {
				if (cancelled) return
				const candidates = dbImportCandidates(prepared, existing, now)
				setFetch({ kind: 'done', prepared, candidates })
				setChosen(new Set(candidates
					.filter(candidate => !candidate.duplicate)
					.map(candidate => candidate.journey.source?.externalRef)
					.filter((ref): ref is string => ref !== undefined)))
			})
			.catch(() => {
				if (!cancelled) setFetch({ kind: 'failed' })
			})
		return () => { cancelled = true }
		// The list belongs to the moment the sheet opened; a later save must not
		// refetch under the traveller's hands, so only opening re-runs this.
	}, [open, connected]) // eslint-disable-line react-hooks/exhaustive-deps

	const toggle = (ref: string): void => setChosen(current => {
		const next = new Set(current)
		if (next.has(ref)) next.delete(ref)
		else next.add(ref)
		return next
	})
	const count = fetch.kind === 'done'
		? fetch.candidates.filter(one => one.journey.source && chosen.has(one.journey.source.externalRef)).length
		: 0

	return (
		<Sheet
			open={open}
			title="Aus DB-Konto importieren"
			onClose={onClose}
			footer={connected && fetch.kind === 'done' && fetch.candidates.length > 0
				? (
					<>
						<button
							type="button"
							className="is-primary"
							disabled={count === 0}
							onClick={() => onCommit(fetch.prepared, [...chosen])}
						>
							{count === 1 ? '1 Fahrt \u00fcbernehmen' : `${count} Fahrten \u00fcbernehmen`}
						</button>
						<p className="caption">
					DB nennt keinen Fahrpreis; Nachtragen ist m&ouml;glich. Zeiten, Z&uuml;ge,
					{' '}Klasse und Reservierung kommen mit.
						</p>
					</>
				)
				: undefined}
		>
			{connected
				? (
					<div className="import-account">
						<div className="import-account-copy">
							<strong>{status.identity ?? 'DB-Konto'}</strong>
							<span className="caption">DB-Konto verbunden &middot; verwaltet im Profil</span>
						</div>
						<span className="status-dot is-ok" aria-hidden="true" />
					</div>
				)
				: (
					<>
						<p className="caption">
							{status.phase === 'error' && status.message
								? status.message
								: 'Verbinde dein DB-Konto im Profil, dann erscheinen deine Buchungen hier.'}
						</p>
						<button type="button" className="book is-quiet" onClick={onOpenProfile}>
							Im Profil verbinden
						</button>
					</>
				)}
			{connected && (busy || fetch.kind === 'loading') && (
				<p className="caption" aria-live="polite">Buchungen werden geladen &hellip;</p>
			)}
			{connected && fetch.kind === 'failed' && (
				<>
					<p className="error" role="alert">
						Buchungen konnten nicht geladen werden. Pr&uuml;fe im Profil, ob die Anmeldung noch gilt.
					</p>
					<button type="button" className="book is-quiet" onClick={onOpenProfile}>Zum Profil</button>
				</>
			)}
			{connected && fetch.kind === 'done' && (
				fetch.candidates.length === 0
					? <p className="caption">Keine Buchungen im DB-Konto gefunden.</p>
					: (
						<div className="import-list">
							<p className="caption is-strong">
								{fetch.candidates.length === 1
									? '1 Buchung gefunden'
									: `${fetch.candidates.length} Buchungen gefunden`}
							</p>
							<ul>
								{fetch.candidates.map(candidate => {
									const ref = candidate.journey.source?.externalRef ?? candidate.journey.id
									return (
										<li key={ref}>
											<label className="import-row">
												<input
													type="checkbox"
													checked={chosen.has(ref)}
													onChange={() => toggle(ref)}
												/>
												<span className="import-row-copy">
													<strong>{route(candidate.journey)}</strong>
													<span className="caption">{candidateFacts(candidate)}</span>
												</span>
											</label>
										</li>
									)
								})}
							</ul>
						</div>
					)
			)}
		</Sheet>
	)
}
