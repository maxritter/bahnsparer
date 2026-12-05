import { useEffect, useRef, useState } from 'react'
import type { Map as LibreMap, GeoJSONSource } from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import 'maplibre-gl/dist/maplibre-gl.css'
import type { TrainRun } from '../lib/db-vendo.js'
import { validGeoPoint, type TrainPosition } from '../lib/train-position.js'
import { trainRouteData, trainRoutePoints } from '../lib/train-map-data.js'
import { RouteMap } from './RouteMap.js'
import { MinusIcon, PlusIcon } from './Icons.js'

// Only this lazily opened view contacts the map host. Train geometry and the
// calculated point are local GeoJSON, never uploaded to OpenFreeMap.
const STYLE = 'https://tiles.openfreemap.org/styles/'

let libraryModule: Promise<typeof import('maplibre-gl')> | null = null
const loadLibrary = () => libraryModule ??= import('maplibre-gl').catch(error => { libraryModule = null; throw error })
export const preloadTrainMapResources = async (): Promise<void> => {
	await loadLibrary()
	if (!document.querySelector('link[data-train-map-worker]')) {
		const preload = document.createElement('link')
		preload.rel = 'modulepreload'
		preload.href = workerUrl
		preload.setAttribute('data-train-map-worker', '')
		document.head.append(preload)
	}
}

export const TrainMapCanvas = ({ run, position }: { run: TrainRun, position: TrainPosition }) => {
	const container = useRef<HTMLDivElement>(null)
	const mapRef = useRef<LibreMap | null>(null)
	const current = useRef({ run, position })
	current.current = { run, position }
	const [attempt, setAttempt] = useState(0)
	const [status, setStatus] = useState<'loading' | 'ready' | 'failed' | 'unavailable'>('loading')
	const geometryAvailable = trainRoutePoints(run).length >= 2
	const [theme, setTheme] = useState(() => document.documentElement.dataset.theme ?? 'light')
	useEffect(() => {
		const observer = new MutationObserver(() => setTheme(document.documentElement.dataset.theme ?? 'light'))
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
		return () => observer.disconnect()
	}, [])

	useEffect(() => {
		if (!geometryAvailable) { setStatus('unavailable'); return }
		let cancelled = false
		let map: LibreMap | null = null
		setStatus('loading')
		const deadline = setTimeout(() => { if (!cancelled) setStatus('failed') }, 15_000)
		void loadLibrary().then(library => {
			if (cancelled || !container.current) return
			library.setWorkerUrl(workerUrl)
			const initialLine = trainRoutePoints(current.current.run)
			const initialBounds = new library.LngLatBounds()
			initialLine.forEach(point => initialBounds.extend([point.lon, point.lat]))
			map = new library.Map({ container: container.current, style: STYLE + (theme === 'dark' ? 'dark' : 'positron'),
				bounds: initialBounds, fitBoundsOptions: { padding: 40, maxZoom: 12, duration: 0 }, attributionControl: false,
				scrollZoom: false, cooperativeGestures: false })
			mapRef.current = map
			map.addControl(new library.AttributionControl({ compact: false }), 'bottom-right')
			// Draw the own route as soon as the style is ready. Waiting for `load`
			// also waits for every background tile, which can be slow on mobile.
			map.on('style.load', () => {
				if (cancelled || !map || !container.current) return
				clearTimeout(deadline)
				const css = getComputedStyle(container.current)
				const ink = css.getPropertyValue('--ink').trim()
				const surface = css.getPropertyValue('--surface').trim()
				const muted = css.getPropertyValue('--ink-muted').trim()
				const geoRun = current.current.run
				const positionedStops = geoRun.stops.flatMap(stop => stop.lat !== null && stop.lon !== null
					&& validGeoPoint({ lat: stop.lat, lon: stop.lon }) ? [{ lat: stop.lat, lon: stop.lon }] : [])
				map.addSource('route', { type: 'geojson', data: trainRouteData(geoRun, current.current.position) })
				map.addLayer({ id: 'route', type: 'line', source: 'route', filter: ['==', 'phase', 'past'], layout: { 'line-cap': 'round', 'line-join': 'round' },
					paint: { 'line-color': ink, 'line-width': 3 } })
				map.addLayer({ id: 'route-ahead', type: 'line', source: 'route', filter: ['==', 'phase', 'ahead'],
					paint: { 'line-color': muted, 'line-width': 3, 'line-dasharray': [2, 2] } })
				map.addSource('stops', { type: 'geojson', data: { type: 'FeatureCollection', features: positionedStops.map(point => ({
					type: 'Feature' as const, properties: {}, geometry: { type: 'Point' as const, coordinates: [point.lon, point.lat] },
				})) } })
				map.addLayer({ id: 'stops', type: 'circle', source: 'stops', paint: {
					'circle-color': surface, 'circle-radius': 4, 'circle-stroke-color': ink, 'circle-stroke-width': 2,
				} })
				const point = current.current.position.point
				map.addSource('train', { type: 'geojson', data: { type: 'FeatureCollection', features: point ? [{
					type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [point.lon, point.lat] },
				}] : [] } })
				map.addLayer({ id: 'train', type: 'circle', source: 'train', paint: {
					'circle-color': ink, 'circle-radius': 9, 'circle-stroke-color': surface, 'circle-stroke-width': 3,
				} })
				setStatus('ready')
			})
			map.on('error', () => { if (!cancelled) { clearTimeout(deadline); setStatus('failed') } })
		}).catch(() => { if (!cancelled) { clearTimeout(deadline); setStatus('failed') } })
		return () => {
			cancelled = true
			clearTimeout(deadline)
			map?.remove()
			mapRef.current = null
		}
	}, [attempt, run.line, theme, geometryAvailable])

	useEffect(() => {
		const route = mapRef.current?.getSource('route') as GeoJSONSource | undefined
		const stops = mapRef.current?.getSource('stops') as GeoJSONSource | undefined
		if (!route || !stops) return
		const positioned = run.stops.flatMap(stop => stop.lat !== null && stop.lon !== null
			&& validGeoPoint({ lat: stop.lat, lon: stop.lon }) ? [{ lat: stop.lat, lon: stop.lon }] : [])
		route.setData(trainRouteData(run, position))
		stops.setData({ type: 'FeatureCollection', features: positioned.map(point => ({
			type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [point.lon, point.lat] },
		})) })
	}, [run, position.point?.lat, position.point?.lon, status])

	useEffect(() => {
		const source = mapRef.current?.getSource('train') as GeoJSONSource | undefined
		if (!source) return
		const point = position.point
		source.setData({ type: 'FeatureCollection', features: point ? [{
			type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [point.lon, point.lat] },
		}] : [] })
	}, [position.point?.lat, position.point?.lon, status])

	return (
		<div className="train-map-canvas" data-map-status={status}>
			<div ref={container} className="train-map-ground" role="img" aria-label={`Streckenverlauf ${run.line}`} />
			{status === 'loading' && <div className="train-map-loading-preview"><RouteMap run={run} /><p className="train-map-state" role="status">Karte wird geladen.</p></div>}
			{(status === 'failed' || status === 'unavailable') && (
				<div className="train-map-fallback">
					<RouteMap run={run} />
					<p role="status">{status === 'unavailable' ? 'F\u00fcr diesen Zug fehlen Streckendaten.' : 'Die Karte konnte nicht geladen werden.'}</p>
					{status === 'failed' && <button type="button" onClick={() => setAttempt(value => value + 1)}>Erneut versuchen</button>}
				</div>
			)}
			{status === 'ready' && (
				<div className="train-map-controls">
					<button type="button" aria-label="Karte vergr&ouml;&szlig;ern" onClick={() => mapRef.current?.zoomIn()}><PlusIcon /></button>
					<button type="button" aria-label="Karte verkleinern" onClick={() => mapRef.current?.zoomOut()}><MinusIcon /></button>
					{position.point && <button type="button" className="train-map-center" onClick={() => {
						if (position.point) mapRef.current?.easeTo({ center: [position.point.lon, position.point.lat], duration: 0 })
					}}>Dein Zug</button>}
				</div>
			)}
		</div>
	)
}
