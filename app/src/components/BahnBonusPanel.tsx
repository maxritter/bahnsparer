import { useEffect, useId, useState } from 'react'
import type { BahnBonus } from '../lib/bahnbonus.js'
import { useAppLocale } from '../lib/i18n.js'

export interface BahnBonusAccess {
	load: () => Promise<BahnBonus>
}

type BahnBonusPhase = 'loading' | 'ready' | 'error'

interface BahnBonusSnapshot {
	data: BahnBonus
	checkedAt: number
}

/** Loads once per attempt; a later attempt or unmount discards a late answer. */
const useBahnBonus = (load: BahnBonusAccess['load'], attempt: number): { phase: BahnBonusPhase, snapshot: BahnBonusSnapshot | null } => {
	const [phase, setPhase] = useState<BahnBonusPhase>('loading')
	const [snapshot, setSnapshot] = useState<BahnBonusSnapshot | null>(null)

	useEffect(() => {
		let active = true
		setPhase('loading')
		void load().then(data => {
			if (!active) {
				return
			}
			setSnapshot({ data, checkedAt: Date.now() })
			setPhase('ready')
		}).catch(() => {
			if (active) {
				setPhase('error')
			}
		})
		return () => {
			active = false
		}
	}, [load, attempt])

	return { phase, snapshot }
}

const formatCheckedAt = (locale: string, checkedAt: number): string => new Intl.DateTimeFormat(locale, {
	timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric',
	hour: '2-digit', minute: '2-digit',
}).format(new Date(checkedAt))

const formatPoints = (locale: string, value: number | null): string => value === null
	? 'nicht verf\u00fcgbar'
	: new Intl.NumberFormat(locale).format(value)

const BahnBonusBalance = ({ data, locale }: { data: BahnBonus, locale: string }) => {
	if (!data.subscribed) {
		return <p className="caption">BahnBonus ist f&uuml;r dieses DB-Konto nicht angemeldet.</p>
	}
	return (
		<>
			<dl className="bahnbonus-points">
				<div><dt>Pr&auml;mienpunkte</dt><dd className="num">{formatPoints(locale, data.bonusPoints)}</dd></div>
				<div><dt>Statuspunkte</dt><dd className="num">{formatPoints(locale, data.statusPoints)}</dd></div>
			</dl>
			<p className="caption">
				{data.hasNoStatusLevel ? 'Noch kein Statuslevel' : 'Statuslevel nicht verf\u00fcgbar'}
			</p>
		</>
	)
}

/** A foreground read on opening the Daten sheet; nothing is persisted or polled. */
export const BahnBonusPanel = ({ load }: BahnBonusAccess): React.JSX.Element => {
	const id = useId()
	const locale = useAppLocale() === 'en' ? 'en-GB' : 'de-DE'
	const [attempt, setAttempt] = useState(0)
	const { phase, snapshot } = useBahnBonus(load, attempt)
	const loading = phase === 'loading'
	const failed = phase === 'error'

	return (
		<section className="bahnbonus-panel" aria-labelledby={id} aria-busy={loading}>
			<h4 id={id} className="bahnbonus-title">BahnBonus</h4>
			{snapshot && <BahnBonusBalance data={snapshot.data} locale={locale} />}
			{snapshot && <p className="caption">Kontodaten gepr&uuml;ft: {formatCheckedAt(locale, snapshot.checkedAt)}</p>}
			{loading && <p className="caption" role="status">BahnBonus wird geladen &hellip;</p>}
			{failed && (
				<p className="caption error" role="alert">
					BahnBonus konnte nicht geladen werden. Bereits importierte Fahrten bleiben erhalten.
				</p>
			)}
			<button
				type="button"
				className="bahnbonus-refresh"
				disabled={loading}
				onClick={() => setAttempt(current => current + 1)}
			>
				{failed ? 'Erneut versuchen' : 'Kontodaten aktualisieren'}
			</button>
		</section>
	)
}
