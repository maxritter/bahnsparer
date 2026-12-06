// Streckenverlauf: the train's route drawn from its own track polyline and stop
// coordinates - fully on-device, no map tiles, no basemap host. It shows the
// route's geographic shape and every stop; the timeline beside it carries the
// names and times. `currentIndex` (the next stop the train heads to, when the
// run is live) marks where the train is now.

import { useMemo } from 'react'
import type { TrainRun } from '../lib/db-vendo.js'
import { projectRoute, type StopPoint } from '../lib/route-map.js'

export const RouteMap = ({ run, currentIndex }: {
	run: TrainRun
	/** Index of the next stop, to mark live progress. Omit for a static run. */
	currentIndex?: number
}) => {
	const geo = useMemo(() => {
		const stops: StopPoint[] = run.stops.map((stop, index) => ({
			lat: stop.lat ?? Number.NaN,
			lon: stop.lon ?? Number.NaN,
			index,
		}))
		return projectRoute(run.polyline, stops, { width: 320, height: 210 })
	}, [run])

	if (!geo) {
		return null
	}
	const last = run.stops.length - 1
	const current = geo.stops.find(s => s.index === currentIndex)

	return (
		<svg
			className="route-map"
			viewBox={`0 0 ${geo.width} ${geo.height}`}
			role="img"
			aria-label={`Streckenverlauf ${run.line}`}
		>
			<path className="route-map-line" d={geo.path} fill="none" />
			{geo.stops.map(stop => {
				const isEnd = stop.index === 0 || stop.index === last
				const passed = currentIndex !== undefined && stop.index < currentIndex
				return (
					<circle
						key={stop.index}
						cx={stop.x}
						cy={stop.y}
						r={isEnd ? 5 : 3.2}
						className={`route-map-stop${isEnd ? ' is-end' : ''}${passed ? ' is-passed' : ''}`}
					/>
				)
			})}
			{current && <circle className="route-map-now" cx={current.x} cy={current.y} r={7} fill="none" />}
		</svg>
	)
}
