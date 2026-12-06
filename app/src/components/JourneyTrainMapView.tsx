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
const loadCanvas = () => {
	canvasModule ??= import('./TrainMapCanvas.js').catch(error => {
		canvasModule = null
		throw error
	})
	return canvasModule
}
const TrainMapCanvas = lazy(() => loadCanvas().then(module => ({ default: module.TrainMapCanvas })))
export const preloadJourneyTrainMap = async (): Promise<void> => {
	const canvas = await loadCanvas()
	await canvas.preloadTrainMapResources()
}

type Locale = 'de' | 'en'

const localized = (locale: Locale, en: string, de: string): string => (locale === 'en' ? en : de)

const routeLabel = (locale: Locale): string => localized(locale, 'Route', 'Streckenverlauf')

const stopName = (run: TrainRun, index: number | null): string | null | undefined =>
	(index === null ? null : run.stops[index]?.name)

export const trainPositionDescription = (run: TrainRun, position: TrainPosition, locale: Locale): string => {
	const previous = stopName(run, position.previousIndex)
	const next = stopName(run, position.nextIndex)
	if (!next) {
		return routeLabel(locale)
	}
	if (position.state === 'between' && previous) {
		return localized(locale, `Between ${previous} and ${next}`, `Zwischen ${previous} und ${next}`)
	}
	if (position.state === 'before') {
		return localized(locale, `Before departure in ${next}`, `Vor Abfahrt in ${next}`)
	}
	return localized(locale, `At ${next}`, `Am Halt ${next}`)
}

type RunStop = TrainRun['stops'][number]

const upcomingStop = (run: TrainRun, position: TrainPosition): RunStop | null | undefined =>
	(position.nextIndex === null || position.state === 'arrived' ? null : run.stops[position.nextIndex])

const upcomingStopTime = (stop: RunStop, position: TrainPosition): string | null | undefined =>
	(position.state === 'before' ? stop.departureActual ?? stop.departure : stop.arrivalActual ?? stop.arrival)

const upcomingStopLabel = (position: TrainPosition): string => {
	if (position.state === 'before') {
		return 'Abfahrt'
	}
	return position.state === 'at-stop' ? 'Aktueller Halt' : 'N\u00e4chster Halt'
}

const nextStopDelay = (run: TrainRun, position: TrainPosition): number =>
	(position.nextIndex === null ? 0 : run.stops[position.nextIndex]?.delayMinutes ?? 0)

const RouteEnds = ({ stops }: { stops: TrainRun['stops'] }) => {
	const first = stops[0]
	const last = stops.at(-1)
	if (!first || !last) {
		return null
	}
	return <p className="caption">{first.name} {'\u2192'} {last.name}</p>
}

const UpcomingStopFact = ({ stop, position }: { stop: RunStop, position: TrainPosition }) => {
	const time = upcomingStopTime(stop, position)
	const platform = stop.platformActual ?? stop.platform
	return (
		<div className="train-map-fact"><span>{upcomingStopLabel(position)}</span><strong>{stop.name}</strong>
			<span className="caption">{time ? formatClock(time) : ''}</span>
			{platform && <strong>Gleis {platform}</strong>}
		</div>
	)
}

const PositionNotice = ({ run, position }: { run: TrainRun, position: TrainPosition }) => {
	if (position.stale) {
		return <p className="notice" role="status">Keine neuen Live-Daten. Die letzte Position bleibt stehen.</p>
	}
	if (!position.point && trainRoutePoints(run).length >= 2) {
		return <p className="notice" role="status">Zugposition derzeit nicht verf&uuml;gbar.</p>
	}
	return null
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
	const stop = upcomingStop(run, position)
	const heading = position.point ? trainPositionDescription(run, position, locale) : routeLabel(locale)
	return (
		<section className="jc train-map-view" aria-label={`Karte ${run.line}`}>
			<header className="train-map-head">
				<button className="train-map-back" type="button" onClick={onBack}><InboundIcon /> Zur Fahrt</button>
				<div className="train-map-title"><h2>{run.line}</h2><DelayChip min={nextStopDelay(run, position)} /></div>
				<RouteEnds stops={run.stops} />
			</header>
			<Suspense fallback={<div className="train-map-canvas train-map-local-preview"><RouteMap run={run} /><p className="train-map-state" role="status">Karte wird geladen.</p></div>}>
				<TrainMapCanvas run={run} position={position} />
			</Suspense>
			<div className="train-map-facts">
				<h3>{heading}</h3>
				<PositionNotice run={run} position={position} />
				{stop && <UpcomingStopFact stop={stop} position={position} />}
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
