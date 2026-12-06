import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Map as LibreMap, GeoJSONSource } from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import type { TrainRun } from '../lib/db-vendo.js'
import type { TrainPosition } from '../lib/train-position.js'
import { trainRouteData, trainRoutePoints } from '../lib/train-map-data.js'
import { addTrainMapLayers, pointCollection, positionedStops, readTrainMapColors, trainPointCollection } from './TrainMapCanvasLayers.js'

// Only this lazily opened view contacts the map host. Train geometry and the
// calculated point are local GeoJSON, never uploaded to OpenFreeMap.
const STYLE = 'https://tiles.openfreemap.org/styles/'

type MapLibrary = typeof import('maplibre-gl')
export type TrainMapStatus = 'loading' | 'ready' | 'failed' | 'unavailable'

let libraryModule: Promise<MapLibrary> | null = null
export const loadTrainMapLibrary = () => {
	libraryModule ??= import('maplibre-gl').catch(error => {
		libraryModule = null
		throw error
	})
	return libraryModule
}

const mapStyle = (theme: string) => STYLE + (theme === 'dark' ? 'dark' : 'positron')

const routeBounds = (library: MapLibrary, run: TrainRun) => {
	const bounds = new library.LngLatBounds()
	for (const point of trainRoutePoints(run)) {
		bounds.extend([point.lon, point.lat])
	}
	return bounds
}

const documentTheme = () => document.documentElement.dataset.theme ?? 'light'

const useDocumentTheme = () => {
	const [theme, setTheme] = useState(documentTheme)
	useEffect(() => {
		const observer = new MutationObserver(() => setTheme(documentTheme()))
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
		return () => observer.disconnect()
	}, [])
	return theme
}

type MapSession = {
	container: RefObject<HTMLDivElement | null>
	mapRef: RefObject<LibreMap | null>
	current: RefObject<{ run: TrainRun, position: TrainPosition }>
	theme: string
	setStatus: (status: TrainMapStatus) => void
}

/** Opens one MapLibre map and returns its cleanup. */
const openMapSession = ({ container, mapRef, current, theme, setStatus }: MapSession) => {
	let cancelled = false
	let map: LibreMap | null = null
	setStatus('loading')
	const deadline = setTimeout(() => {
		if (!cancelled) {
			setStatus('failed')
		}
	}, 15_000)
	const fail = () => {
		if (!cancelled) {
			clearTimeout(deadline)
			setStatus('failed')
		}
	}
	const drawLayers = () => {
		if (cancelled || !map || !container.current) {
			return
		}
		clearTimeout(deadline)
		addTrainMapLayers(map, current.current.run, current.current.position, readTrainMapColors(container.current))
		setStatus('ready')
	}
	const start = (library: MapLibrary) => {
		if (cancelled || !container.current) {
			return
		}
		library.setWorkerUrl(workerUrl)
		map = new library.Map({ container: container.current, style: mapStyle(theme),
			bounds: routeBounds(library, current.current.run), fitBoundsOptions: { padding: 40, maxZoom: 12, duration: 0 }, attributionControl: false,
			scrollZoom: false, cooperativeGestures: false })
		mapRef.current = map
		map.addControl(new library.AttributionControl({ compact: false }), 'bottom-right')
		// Draw the own route as soon as the style is ready. Waiting for `load`
		// also waits for every background tile, which can be slow on mobile.
		map.on('style.load', drawLayers)
		map.on('error', fail)
	}
	void loadTrainMapLibrary().then(start).catch(fail)
	return () => {
		cancelled = true
		clearTimeout(deadline)
		map?.remove()
		mapRef.current = null
	}
}

/** Owns the MapLibre map behind TrainMapCanvas and keeps its sources current. */
export const useTrainMap = (run: TrainRun, position: TrainPosition, attempt: number) => {
	const container = useRef<HTMLDivElement>(null)
	const mapRef = useRef<LibreMap | null>(null)
	const current = useRef({ run, position })
	current.current = { run, position }
	const [status, setStatus] = useState<TrainMapStatus>('loading')
	const geometryAvailable = trainRoutePoints(run).length >= 2
	const theme = useDocumentTheme()

	useEffect(() => {
		if (!geometryAvailable) {
			setStatus('unavailable')
			return
		}
		return openMapSession({ container, mapRef, current, theme, setStatus })
	}, [attempt, run.line, theme, geometryAvailable])

	useEffect(() => {
		const route = mapRef.current?.getSource<GeoJSONSource>('route')
		const stops = mapRef.current?.getSource<GeoJSONSource>('stops')
		if (!route || !stops) {
			return
		}
		route.setData(trainRouteData(run, position))
		stops.setData(pointCollection(positionedStops(run)))
	}, [run, position.point?.lat, position.point?.lon, status])

	useEffect(() => {
		mapRef.current?.getSource<GeoJSONSource>('train')?.setData(trainPointCollection(position))
	}, [position.point?.lat, position.point?.lon, status])

	return { container, mapRef, status }
}
