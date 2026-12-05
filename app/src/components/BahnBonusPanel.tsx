import { useEffect, useId, useState } from 'react'
import type { BahnBonus } from '../lib/bahnbonus.js'
import { useAppLocale } from '../lib/i18n.js'

export interface BahnBonusAccess {
	load: () => Promise<BahnBonus>
}

/** A foreground read on opening the Daten sheet; nothing is persisted or polled. */
export const BahnBonusPanel = ({ load }: BahnBonusAccess): React.JSX.Element => {
	const id = useId()
	const locale = useAppLocale() === 'en' ? 'en-GB' : 'de-DE'
	const [attempt, setAttempt] = useState(0)
	const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
	const [snapshot, setSnapshot] = useState<{ data: BahnBonus, checkedAt: number } | null>(null)

	useEffect(() => {
		let active = true
		setPhase('loading')
		void load().then(data => {
			if (!active) return
			setSnapshot({ data, checkedAt: Date.now() })
			setPhase('ready')
		}).catch(() => {
			if (active) setPhase('error')
		})
		return () => { active = false }
	}, [load, attempt])

	const data = snapshot?.data
	const checked = snapshot ? new Intl.DateTimeFormat(locale, {
		timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric',
		hour: '2-digit', minute: '2-digit',
	}).format(new Date(snapshot.checkedAt)) : null
	const points = (value: number | null): string => value === null
		? 'nicht verf\u00fcgbar'
		: new Intl.NumberFormat(locale).format(value)

	return (
		<section className="bahnbonus-panel" aria-labelledby={id} aria-busy={phase === 'loading'}>
			<h4 id={id} className="bahnbonus-title">BahnBonus</h4>
			{data?.subscribed && (
				<>
					<dl className="bahnbonus-points">
						<div><dt>Pr&auml;mienpunkte</dt><dd className="num">{points(data.bonusPoints)}</dd></div>
						<div><dt>Statuspunkte</dt><dd className="num">{points(data.statusPoints)}</dd></div>
					</dl>
					<p className="caption">
						{data.hasNoStatusLevel ? 'Noch kein Statuslevel' : 'Statuslevel nicht verf\u00fcgbar'}
					</p>
				</>
			)}
			{data && !data.subscribed && <p className="caption">BahnBonus ist f&uuml;r dieses DB-Konto nicht angemeldet.</p>}
			{checked && <p className="caption">Kontodaten gepr&uuml;ft: {checked}</p>}
			{phase === 'loading' && <p className="caption" role="status">BahnBonus wird geladen &hellip;</p>}
			{phase === 'error' && (
				<p className="caption error" role="alert">
					BahnBonus konnte nicht geladen werden. Bereits importierte Fahrten bleiben erhalten.
				</p>
			)}
			<button
				type="button"
				className="bahnbonus-refresh"
				disabled={phase === 'loading'}
				onClick={() => setAttempt(current => current + 1)}
			>
				{phase === 'error' ? 'Erneut versuchen' : 'Kontodaten aktualisieren'}
			</button>
		</section>
	)
}
