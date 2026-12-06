import { useState } from 'react'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import 'maplibre-gl/dist/maplibre-gl.css'
import type { TrainRun } from '../lib/db-vendo.js'
import type { TrainPosition } from '../lib/train-position.js'
import { RouteMap } from './RouteMap.js'
import { MinusIcon, PlusIcon } from './Icons.js'
import { loadTrainMapLibrary, useTrainMap } from './TrainMapCanvasHooks.js'

export const preloadTrainMapResources = async (): Promise<void> => {
	await loadTrainMapLibrary()
	if (!document.querySelector('link[data-train-map-worker]')) {
		const preload = document.createElement('link')
		preload.rel = 'modulepreload'
		preload.href = workerUrl
		preload.dataset.trainMapWorker = ''
		document.head.append(preload)
	}
}

const FallbackNotice = ({ run, status, onRetry }: { run: TrainRun, status: 'failed' | 'unavailable', onRetry: () => void }) => (
	<div className="train-map-fallback">
		<RouteMap run={run} />
		<p role="status">{status === 'unavailable' ? 'F\u00fcr diesen Zug fehlen Streckendaten.' : 'Die Karte konnte nicht geladen werden.'}</p>
		{status === 'failed' && <button type="button" onClick={onRetry}>Erneut versuchen</button>}
	</div>
)

export const TrainMapCanvas = ({ run, position }: { run: TrainRun, position: TrainPosition }) => {
	const [attempt, setAttempt] = useState(0)
	const { container, mapRef, status } = useTrainMap(run, position, attempt)

	const centerOnTrain = () => {
		if (position.point) {
			mapRef.current?.easeTo({ center: [position.point.lon, position.point.lat], duration: 0 })
		}
	}

	return (
		<div className="train-map-canvas" data-map-status={status}>
			{/* role="img" stays: MapLibre renders its canvas into this container, so it cannot be an <img>. */}
			<div ref={container} className="train-map-ground" role="img" aria-label={`Streckenverlauf ${run.line}`} />
			{status === 'loading' && <div className="train-map-loading-preview"><RouteMap run={run} /><p className="train-map-state" role="status">Karte wird geladen.</p></div>}
			{(status === 'failed' || status === 'unavailable') && (
				<FallbackNotice run={run} status={status} onRetry={() => setAttempt(value => value + 1)} />
			)}
			{status === 'ready' && (
				<div className="train-map-controls">
					<button type="button" aria-label="Karte vergr&ouml;&szlig;ern" onClick={() => mapRef.current?.zoomIn()}><PlusIcon /></button>
					<button type="button" aria-label="Karte verkleinern" onClick={() => mapRef.current?.zoomOut()}><MinusIcon /></button>
					{position.point && <button type="button" className="train-map-center" onClick={centerOnTrain}>Dein Zug</button>}
				</div>
			)}
		</div>
	)
}
