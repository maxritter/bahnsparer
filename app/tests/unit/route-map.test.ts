import { describe, it, expect } from 'vitest'
import { projectRoute, type StopPoint } from '../../src/lib/route-map.js'

// A north-east point and a south-west one (Berlin-ish -> Munich-ish).
const NE = { lat: 52.5, lon: 13.4 }
const SW = { lat: 48.1, lon: 11.6 }
const stops = (pts: Array<{ lat: number, lon: number }>): StopPoint[] =>
	pts.map((p, index) => ({ ...p, index }))

describe('projectRoute', () => {
	it('returns null when there is nothing to draw', () => {
		expect(projectRoute([], stops([NE]))).toBeNull()
		expect(projectRoute([NE], [])).toBeNull()
	})

	it('puts north up and east right', () => {
		const geo = projectRoute([NE, SW], stops([NE, SW]), { width: 300, height: 200 })
		expect(geo).not.toBeNull()
		const [a, b] = geo!.stops
		// NE is north of SW -> smaller y (north is up).
		expect(a.y).toBeLessThan(b.y)
		// NE is east of SW -> larger x.
		expect(a.x).toBeGreaterThan(b.x)
	})

	it('keeps every point inside the padded box', () => {
		const geo = projectRoute([NE, SW], stops([NE, { lat: 50, lon: 12 }, SW]), { width: 300, height: 200, padding: 16 })!
		for (const s of geo.stops) {
			expect(s.x).toBeGreaterThanOrEqual(16)
			expect(s.x).toBeLessThanOrEqual(300 - 16)
			expect(s.y).toBeGreaterThanOrEqual(16)
			expect(s.y).toBeLessThanOrEqual(200 - 16)
		}
	})

	it('lands stop dots exactly on the track line', () => {
		const geo = projectRoute([NE, SW], stops([NE, SW]))!
		// path is "M x0 y0 L x1 y1"; the first stop must sit on the M point.
		const m = geo.path.match(/^M([\d.]+) ([\d.]+)/)!
		expect(geo.stops[0].x).toBeCloseTo(Number(m[1]), 1)
		expect(geo.stops[0].y).toBeCloseTo(Number(m[2]), 1)
	})

	it('draws the line from the stops when DB sent no polyline', () => {
		const geo = projectRoute([], stops([NE, { lat: 50, lon: 12 }, SW]))!
		// M + two L segments for three stops.
		expect((geo.path.match(/[ML]/g) ?? []).length).toBe(3)
		expect(geo.stops).toHaveLength(3)
	})

	it('ignores stops that carry no coordinates', () => {
		const withGap: StopPoint[] = [
			{ ...NE, index: 0 },
			{ lat: Number.NaN, lon: Number.NaN, index: 1 },
			{ ...SW, index: 2 },
		]
		const geo = projectRoute([NE, SW], withGap)!
		expect(geo.stops.map(s => s.index)).toEqual([0, 2])
	})

	it('handles a dead-straight north-south route without dividing by zero', () => {
		const geo = projectRoute([{ lat: 52, lon: 13 }, { lat: 48, lon: 13 }], stops([{ lat: 52, lon: 13 }, { lat: 48, lon: 13 }]))!
		for (const s of geo.stops) {
			expect(Number.isFinite(s.x)).toBe(true)
			expect(Number.isFinite(s.y)).toBe(true)
		}
	})
})
