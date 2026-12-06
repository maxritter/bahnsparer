import { useEffect, useId, useState } from 'react'
import {
	dbImportCandidates, type DbImportCandidate, type PreparedDbAccountJourneyImport,
} from '../lib/db-account-import.js'
import type { TrackedJourney } from '../lib/journeys.js'
import { candidateFacts, chosenCount, preselectedRefs, route } from './DbAccountImport-facts.js'
import { Sheet } from './Sheet.js'
import type { DbImportStatus } from './SyncSettings.js'

type Fetch =
	| { kind: 'idle' }
	| { kind: 'loading' }
	| { kind: 'failed' }
	| { kind: 'done', prepared: PreparedDbAccountJourneyImport, candidates: DbImportCandidate[] }

const toggledSet = (current: Set<string>, ref: string): Set<string> => {
	const next = new Set(current)
	if (next.has(ref)) {
		next.delete(ref)
	} else {
		next.add(ref)
	}
	return next
}

const ImportFooter = ({ prepared, chosen, count, onCommit }: {
	prepared: PreparedDbAccountJourneyImport
	chosen: Set<string>
	count: number
	onCommit: (prepared: PreparedDbAccountJourneyImport, selection: string[]) => void
}) => (
	<>
		<button
			type="button"
			className="is-primary"
			disabled={count === 0}
			onClick={() => onCommit(prepared, [...chosen])}
		>
			{count === 1 ? '1 Fahrt \u00fcbernehmen' : `${count} Fahrten \u00fcbernehmen`}
		</button>
		<p className="caption">
			DB nennt keinen Fahrpreis; Nachtragen ist m&ouml;glich. Zeiten, Z&uuml;ge,
			{' '}Klasse und Reservierung kommen mit.
		</p>
	</>
)

const ConnectedAccount = ({ identity }: { identity: string | null }) => (
	<div className="import-account">
		<div className="import-account-copy">
			<strong>{identity ?? 'DB-Konto'}</strong>
			<span className="caption">DB-Konto verbunden &middot; verwaltet im Profil</span>
		</div>
		<span className="status-dot is-ok" aria-hidden="true" />
	</div>
)

const ConnectPrompt = ({ status, onOpenProfile }: { status: DbImportStatus, onOpenProfile: () => void }) => {
	const text = status.phase === 'error' && status.message
		? status.message
		: 'Verbinde dein DB-Konto im Profil, dann erscheinen deine Buchungen hier.'
	return (
		<>
			<p className="caption">{text}</p>
			<button type="button" className="book is-quiet" onClick={onOpenProfile}>
				Im Profil verbinden
			</button>
		</>
	)
}

const FetchFailed = ({ onOpenProfile }: { onOpenProfile: () => void }) => (
	<>
		<p className="error" role="alert">
			Buchungen konnten nicht geladen werden. Pr&uuml;fe im Profil, ob die Anmeldung noch gilt.
		</p>
		<button type="button" className="book is-quiet" onClick={onOpenProfile}>Zum Profil</button>
	</>
)

const CandidateRow = ({ candidate, checked, onToggle }: {
	candidate: DbImportCandidate
	checked: boolean
	onToggle: () => void
}) => {
	const copyId = useId()
	return (
		<li>
			<label className="import-row">
				<input
					type="checkbox"
					aria-labelledby={copyId}
					checked={checked}
					onChange={onToggle}
				/>
				<span className="import-row-copy" id={copyId}>
					<strong>{route(candidate.journey)}</strong>
					<span className="caption">{candidateFacts(candidate)}</span>
				</span>
			</label>
		</li>
	)
}

const CandidateList = ({ candidates, chosen, onToggle }: {
	candidates: DbImportCandidate[]
	chosen: Set<string>
	onToggle: (ref: string) => void
}) => {
	if (candidates.length === 0) {
		return <p className="caption">Keine Buchungen im DB-Konto gefunden.</p>
	}
	return (
		<div className="import-list">
			<p className="caption is-strong">
				{candidates.length === 1 ? '1 Buchung gefunden' : `${candidates.length} Buchungen gefunden`}
			</p>
			<ul>
				{candidates.map(candidate => {
					const ref = candidate.journey.source?.externalRef ?? candidate.journey.id
					return <CandidateRow key={ref} candidate={candidate} checked={chosen.has(ref)} onToggle={() => onToggle(ref)} />
				})}
			</ul>
		</div>
	)
}

const isConnected = (status: DbImportStatus): boolean =>
	status.identity !== null || status.phase === 'signedIn' || status.phase === 'importing'

const isBusy = (status: DbImportStatus): boolean =>
	status.phase === 'authenticating' || status.phase === 'importing'

/** Fetches the account's bookings when the sheet opens and preselects the new ones. */
const useDbImportFetch = ({ open, connected, prepare, existing, now }: {
	open: boolean
	connected: boolean
	prepare: () => Promise<PreparedDbAccountJourneyImport>
	existing: TrackedJourney[]
	now: number
}) => {
	const [fetch, setFetch] = useState<Fetch>({ kind: 'idle' })
	const [chosen, setChosen] = useState<Set<string>>(new Set())

	useEffect(() => {
		if (!open || !connected) {
			setFetch({ kind: 'idle' })
			return
		}
		let cancelled = false
		setFetch({ kind: 'loading' })
		prepare()
			.then(prepared => {
				if (cancelled) {
					return
				}
				const candidates = dbImportCandidates(prepared, existing, now)
				setFetch({ kind: 'done', prepared, candidates })
				setChosen(preselectedRefs(candidates))
			})
			.catch(() => {
				if (!cancelled) {
					setFetch({ kind: 'failed' })
				}
			})
		return () => {
			cancelled = true
		}
		// The list belongs to the moment the sheet opened; a later save must not
		// refetch under the traveller's hands, so only opening re-runs this.
	}, [open, connected])
	return { fetch, chosen, setChosen }
}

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
	const connected = isConnected(status)
	const { fetch, chosen, setChosen } = useDbImportFetch({ open, connected, prepare, existing, now })

	const toggle = (ref: string): void => setChosen(current => toggledSet(current, ref))
	const done = connected && fetch.kind === 'done' ? fetch : null
	const footer = done && done.candidates.length > 0
		? <ImportFooter prepared={done.prepared} chosen={chosen} count={chosenCount(done.candidates, chosen)} onCommit={onCommit} />
		: undefined
	const loading = connected && (isBusy(status) || fetch.kind === 'loading')

	return (
		<Sheet open={open} title="Aus DB-Konto importieren" onClose={onClose} footer={footer}>
			{connected
				? <ConnectedAccount identity={status.identity} />
				: <ConnectPrompt status={status} onOpenProfile={onOpenProfile} />}
			{loading && (
				<p className="caption" aria-live="polite">Buchungen werden geladen &hellip;</p>
			)}
			{connected && fetch.kind === 'failed' && <FetchFailed onOpenProfile={onOpenProfile} />}
			{done && <CandidateList candidates={done.candidates} chosen={chosen} onToggle={toggle} />}
		</Sheet>
	)
}
