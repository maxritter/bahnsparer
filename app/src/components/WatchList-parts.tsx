import type { ReactNode } from 'react'
import type { Watch } from '../lib/types.js'
import { useMediaQuery } from './useMediaQuery.js'

/** What the last manual background run reported, for the footer. */
export interface RunReport {
	kind: 'ok' | 'warn'
	text: string
}

const CHECK_RUNNING = 'Pr\u00fcfung l\u00e4uft ...'

/** "Vor 12 min geprueft" for the newest run across every watch. */
export const freshness = (watches: Watch[], now: number): string => {
	const latest = watches.reduce<number | null>(
		(best, watch) => (watch.lastCheckedAt !== null && (best === null || watch.lastCheckedAt > best)
			? watch.lastCheckedAt
			: best),
		null,
	)
	if (!latest) {
		return 'Noch nicht gepr\u00fcft'
	}
	const minutes = Math.round((now - latest) / 60000)
	if (minutes < 1) {
		return 'Gerade eben gepr\u00fcft'
	}
	if (minutes < 60) {
		return `Vor ${minutes} min gepr\u00fcft`
	}
	if (minutes < 48 * 60) {
		return `Vor ${Math.round(minutes / 60)} h gepr\u00fcft`
	}
	return `Vor ${Math.round(minutes / 1440)} Tagen gepr\u00fcft`
}

/**
 * Whether the list and the open card share the screen (PD1): from 60 rem the
 * list selects on the left and the card fills the right. Below that a card
 * opens in place, as on a phone.
 */
const WIDE_QUERY = '(min-width: 60rem)'

export const useWideLayout = (): boolean => useMediaQuery(WIDE_QUERY)

/** Freshness for the whole list, Jetzt pruefen and, on a phone, the background test. */
export const WatchListFooter = ({ watches, now, native, busy, runReport, onCheckNow, onBackgroundTest }: {
	watches: Watch[]
	now: number
	native: boolean
	busy: boolean
	runReport: RunReport | null
	onCheckNow: () => void
	onBackgroundTest: () => void
}) => (
	<>
		<div className="watch-check">
			<span className="caption">
				{freshness(watches, now)}
				{!native && <> {'\u00b7'} Hintergrund-Checks gibt es auf Android und iOS</>}
			</span>
			<button type="button" className="chip-button" onClick={onCheckNow} disabled={busy}>
				{busy ? CHECK_RUNNING : 'Jetzt pr\u00fcfen'}
			</button>
		</div>
		{native && (
			<div className="watch-run">
				<button type="button" className="is-quiet" onClick={onBackgroundTest} disabled={busy}>
					{busy ? CHECK_RUNNING : 'Preispr\u00fcfung im Hintergrund testen'}
				</button>
				{/*
				  * The button used to say "gestartet" and stop there, which is not an
				  * answer: the run happens in another JS engine, and the cards it
				  * updates are the ones on screen. It now reports what the run found,
				  * and those cards have already been reloaded from it.
				  */}
				{runReport && (
					<p
						className={`caption watch-run-report${runReport.kind === 'warn' ? ' is-warn' : ''}`}
						aria-live="polite"
					>
						{runReport.text}
					</p>
				)}
			</div>
		)}
	</>
)

/** Paused and expired alarms, folded away below the active list. */
export const WatchArchive = ({ count, expiredCount, children }: {
	count: number
	expiredCount: number
	children: ReactNode
}) => (
	<details className="disclosure watch-archive">
		<summary>
			<strong>Pausiert und beendet</strong>
			<span className="caption">
				{count} {count === 1 ? 'Preisalarm' : 'Preisalarme'}
			</span>
		</summary>
		<div className="watch-list">
			{children}
		</div>
		{expiredCount > 0 && (
			<p className="caption watch-archive-note">
					Abgelaufene Alarme pr&uuml;fen nichts mehr; Duplizieren &uuml;bernimmt sie f&uuml;r neue Termine.
			</p>
		)}
	</details>
)
