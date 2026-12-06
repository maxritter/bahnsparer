import type { Map as LibreMap } from 'maplibre-gl'
import type { FeatureCollection, Point } from 'geojson'
import type { TrainRun } from '../lib/db-vendo.js'
import { validGeoPoint, type TrainPosition } from '../lib/train-position.js'
import { trainRouteData } from '../lib/train-map-data.js'

type GeoPoint = { lat: number, lon: number }

export type TrainMapColors = {
	ink: string
	surface: string
	muted: string
}

const stopPoint = (stop: TrainRun['stops'][number]): GeoPoint[] => {
	if (stop.lat === null || stop.lon === null) {
		return []
	}
	const point = { lat: stop.lat, lon: stop.lon }
	return validGeoPoint(point) ? [point] : []
}

export const positionedStops = (run: TrainRun): GeoPoint[] => run.stops.flatMap(stopPoint)

export const pointCollection = (points: GeoPoint[]): FeatureCollection<Point> => ({
	type: 'FeatureCollection',
	features: points.map(point => ({
		type: 'Feature',
		properties: {},
		geometry: { type: 'Point', coordinates: [point.lon, point.lat] },
	})),
})

export const trainPointCollection = (position: TrainPosition): FeatureCollection<Point> =>
	pointCollection(position.point ? [position.point] : [])

export const readTrainMapColors = (element: HTMLElement): TrainMapColors => {
	const css = getComputedStyle(element)
	return {
		ink: css.getPropertyValue('--ink').trim(),
		surface: css.getPropertyValue('--surface').trim(),
		muted: css.getPropertyValue('--ink-muted').trim(),
	}
}

export const addTrainMapLayers = (map: LibreMap, run: TrainRun, position: TrainPosition, colors: TrainMapColors) => {
	const { ink, surface, muted } = colors
	map.addSource('route', { type: 'geojson', data: trainRouteData(run, position) })
	map.addLayer({
		id: 'route',
		type: 'line',
		source: 'route',
		filter: ['==', 'phase', 'past'],
		layout: { 'line-cap': 'round', 'line-join': 'round' },
		paint: { 'line-color': ink, 'line-width': 3 },
	})
	map.addLayer({
		id: 'route-ahead',
		type: 'line',
		source: 'route',
		filter: ['==', 'phase', 'ahead'],
		paint: { 'line-color': muted, 'line-width': 3, 'line-dasharray': [2, 2] },
	})
	map.addSource('stops', { type: 'geojson', data: pointCollection(positionedStops(run)) })
	map.addLayer({
		id: 'stops',
		type: 'circle',
		source: 'stops',
		paint: { 'circle-color': surface, 'circle-radius': 4, 'circle-stroke-color': ink, 'circle-stroke-width': 2 },
	})
	map.addSource('train', { type: 'geojson', data: trainPointCollection(position) })
	map.addLayer({
		id: 'train',
		type: 'circle',
		source: 'train',
		paint: { 'circle-color': ink, 'circle-radius': 9, 'circle-stroke-color': surface, 'circle-stroke-width': 3 },
	})
}
