import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import type { TrainRun } from '../lib/db-vendo.js'
import { estimateTrainPosition, type TrainPosition } from '../lib/train-position.js'
import { formatClock } from '../lib/filters.js'
import { RouteMap } from './RouteMap.js'
import { InboundIcon, InfoIcon, ShareIcon } from './Icons.js'
import { useAppLocale } from '../lib/i18n.js'
import { DelayChip } from './JourneyCompanionParts.js'
import { trainRoutePoints } from '../lib/train-map-data.js'

let canvasModule: Promise<typeof import('./TrainMapCanvas.js')> | null = null
const loadCanvas = () => canvasModule ??= import('./TrainMapCanvas.js').catch(error => { canvasModule = null; throw error })
const TrainMapCanvas = lazy(() => loadCanvas().then(module => ({ default: module.TrainMapCanvas })))
export const preloadJourneyTrainMap = async (): Promise<void> => { await (await loadCanvas()).preloadTrainMapResources() }

export const trainPositionDescription = (run: TrainRun, position: TrainPosition, locale: 'de' | 'en'): string => {
	const previous = position.previousIndex === null ? null : run.stops[position.previousIndex]?.name
	const next = position.nextIndex === null ? null : run.stops[position.nextIndex]?.name
	if (position.state === 'between' && previous && next) return locale === 'en'
		? `Between ${previous} and ${next}` : `Zwischen ${previous} und ${next}`
	if (position.state === 'before' && next) return locale === 'en' ? `Before departure in ${next}` : `Vor Abfahrt in ${next}`
	if (next) return locale === 'en' ? `At ${next}` : `Am Halt ${next}`
	return locale === 'en' ? 'Route' : 'Streckenverlauf'
}

export const JourneyTrainMapView = ({ run, receivedAt, destination, arrival, reminder, onShare, shareLabel, onBack }: {
	run: TrainRun
	receivedAt: number | null
	destination: string
	arrival: string | null
	reminder: ReactNode
	onShare: () => void
	shareLabel: string
	onBack: () => void
}) => {
	const locale = useAppLocale()
	const [now, setNow] = useState(Date.now)
	useEffect(() => {
		setNow(Date.now())
		const timer = setInterval(() => setNow(Date.now()), 10_000)
		return () => clearInterval(timer)
	}, [receivedAt])
	const position = estimateTrainPosition(run, now, receivedAt)
	const stop = position.nextIndex !== null && position.state !== 'arrived' ? run.stops[position.nextIndex] : null
	const stopTime = stop ? (position.state === 'before' ? stop.departureActual ?? stop.departure : stop.arrivalActual ?? stop.arrival) : null
	return (
		<section className="jc train-map-view" aria-label={`Karte ${run.line}`}>
			<header className="train-map-head">
				<button className="train-map-back" type="button" onClick={onBack}><InboundIcon /> Zur Fahrt</button>
				<div className="train-map-title"><h2>{run.line}</h2><DelayChip min={position.nextIndex !== null ? run.stops[position.nextIndex]?.delayMinutes ?? 0 : 0} /></div>
				{run.stops.length > 0 && <p className="caption">{run.stops[0].name} {'\u2192'} {run.stops[run.stops.length - 1].name}</p>}
			</header>
			<Suspense fallback={<div className="train-map-canvas train-map-local-preview"><RouteMap run={run} /><p className="train-map-state" role="status">Karte wird geladen.</p></div>}>
				<TrainMapCanvas run={run} position={position} />
			</Suspense>
			<div className="train-map-facts">
				<h3>{position.point ? trainPositionDescription(run, position, locale) : (locale === 'en' ? 'Route' : 'Streckenverlauf')}</h3>
				{position.stale && <p className="notice" role="status">Keine neuen Live-Daten. Die letzte Position bleibt stehen.</p>}
				{!position.stale && !position.point && trainRoutePoints(run).length >= 2 && <p className="notice" role="status">Zugposition derzeit nicht verf&uuml;gbar.</p>}
				{stop && <div className="train-map-fact"><span>{position.state === 'before' ? 'Abfahrt' : position.state === 'at-stop' ? 'Aktueller Halt' : 'N\u00e4chster Halt'}</span><strong>{stop.name}</strong>
					<span className="caption">{stopTime ? formatClock(stopTime) : ''}</span>
					{(stop.platformActual ?? stop.platform) && <strong>Gleis {stop.platformActual ?? stop.platform}</strong>}
				</div>}
				{arrival && <div className="train-map-fact"><span>Dein Ziel</span><strong>{destination}</strong><span className="num">{formatClock(arrival)}</span></div>}
				{reminder}
				{arrival && <button className="jc-tool-button" type="button" onClick={onShare}><ShareIcon />{shareLabel}</button>}
				<details className="train-map-about"><summary><InfoIcon /> Zur Karte</summary>
					<p>Die Zugposition ist aus DB-Haltzeiten entlang der Strecke berechnet, keine GPS-Messung. Bei veralteten Daten bewegt sie sich nicht weiter.</p>
					<p>Die Kartengrundlage kommt von OpenFreeMap. Dabei erh&auml;lt der Kartendienst deine IP-Adresse und den Kartenausschnitt. Zugnummer, Ticket und GPS-Standort des Ger&auml;ts werden nicht &uuml;bertragen.</p>
				</details>
			</div>
		</section>
	)
}
