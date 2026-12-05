import { useState } from 'react'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDayComparison } from '../../src/components/useDayComparison.js'
import { buildGrid, scanCalendar, type ScanOptions, type ScanResult } from '../../src/lib/calendar.js'
import { activeOperators, scanOperatorDays } from '../../src/lib/operator-registry.js'
import { defaultFareOptions, noFilters, type CalendarCell } from '../../src/lib/types.js'

vi.mock('../../src/lib/calendar.js', async importOriginal => ({
	...await importOriginal<typeof import('../../src/lib/calendar.js')>(),
	scanCalendar: vi.fn(),
}))
vi.mock('../../src/lib/operator-registry.js', () => ({
	activeOperators: vi.fn(() => []),
	scanOperatorDays: vi.fn(async () => ({})),
}))

type Props = Parameters<typeof useDayComparison>[0]
type Query = NonNullable<Props['query']>
const TODAY = '2026-09-01'
const initialQuery = (): Query => ({
	id: 1,
	origin: { id: 'origin', extId: '8000001', name: 'Berlin Hbf' },
	destination: { id: 'destination', extId: '8000002', name: 'Hamburg Hbf' },
	options: defaultFareOptions(),
	outbound: { span: { from: '2026-09-06', until: '2026-09-12' } },
	inbound: null,
})
const loadedCell = (isoDay: string, price = 40): CalendarCell => ({
	isoDay, past: false, resolved: true, pending: false, failed: false, price, intervals: [],
})
const initialCells = (): CalendarCell[] => buildGrid(2, '2026-09-06', { today: TODAY, until: '2026-09-12' })
	.map(cell => cell.past ? cell : loadedCell(cell.isoDay))
const resultFor = (options: ScanOptions, failure?: string): ScanResult => {
	const cells: CalendarCell[] = (options.onlyDays ?? []).map(day => day === failure
		? { isoDay: day, past: false, pending: false, failed: true }
		: loadedCell(day, 30))
	for (const cell of cells) options.onCell?.(cell)
	options.onProgress?.(cells.length, cells.length)
	return { cells, requested: cells.length, errors: failure ? [new Error('unavailable')] : [],
		priced: cells.filter(cell => cell.resolved).length, cheapest: cells.length ? 30 : null, messages: [], lastBookableDay: null }
}
const deferred = () => {
	let resolve!: (value: ScanResult) => void
	const promise = new Promise<ScanResult>(done => { resolve = done })
	return { promise, resolve }
}
const setup = () => {
	const onCache = vi.fn<Props['onCache']>()
	const onProvider = vi.fn<Props['onProvider']>()
	const api = { locations: vi.fn(), journeysAt: vi.fn(), bestPriceForDay: vi.fn() }
	const hook = renderHook(({ query }: { query: Query | null }) => {
		const [outbound, setOutbound] = useState({ cells: initialCells(), messages: ['existing message'] })
		const [inbound, setInbound] = useState({ cells: [] as CalendarCell[], messages: [] as string[] })
		const comparison = useDayComparison({
			query, directions: { outbound, inbound }, setDirection: { outbound: setOutbound, inbound: setInbound },
			api, operators: [], filters: noFilters(), cache: {}, horizon: null,
			applyCell: cell => cell, onCache, onProvider,
		})
		return { ...comparison, outbound, inbound }
	}, { initialProps: { query: initialQuery() as Query | null } })
	return { ...hook, onCache, onProvider }
}
const weekendDates = ['2026-09-13', '2026-09-19', '2026-09-20', '2026-09-26', '2026-09-27']

describe('loading search-local comparison days', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date(`${TODAY}T10:00:00Z`))
		vi.mocked(scanCalendar).mockReset()
		vi.mocked(scanCalendar).mockImplementation(async (_api, options) => resultFor(options))
		vi.mocked(activeOperators).mockClear()
		vi.mocked(scanOperatorDays).mockReset()
		vi.mocked(scanOperatorDays).mockResolvedValue({})
	})
	afterEach(() => vi.useRealTimers())

	it('loads exactly five missing weekend dates through month end and preserves the previous results', async () => {
		const { result, onCache } = setup()
		const oldCells = result.current.outbound.cells.filter(cell => !cell.past)
		act(() => result.current.setWeekdays('outbound', [5, 6]))
		await act(() => result.current.load('outbound', '2026-09-30'))
		expect(scanCalendar).toHaveBeenCalledTimes(1)
		expect(vi.mocked(scanCalendar).mock.calls[0][1]).toMatchObject({
			onlyDays: weekendDates, weekdays: [5, 6], startDay: '2026-09-06', untilDay: '2026-09-30',
		})
		for (const cell of oldCells) expect(result.current.outbound.cells.find(item => item.isoDay === cell.isoDay)).toMatchObject(cell)
		expect(result.current.outbound.messages).toEqual(['existing message'])
		expect(result.current.outbound.cells.find(cell => cell.isoDay === '2026-09-14')?.resolved).toBeUndefined()
		expect(result.current.status.outbound).toMatchObject({ busy: false, done: 5, total: 5, error: null })
		expect(onCache.mock.calls[0][1].map(cell => cell.isoDay)).toEqual(weekendDates)
	})

	it('changes weekday presentation without fetching or discarding the raw prices', () => {
		const { result } = setup()
		const before = result.current.outbound.cells
		act(() => result.current.setWeekdays('outbound', [5, 6]))
		act(() => result.current.setWeekdays('outbound', [0, 1, 2, 3, 4]))
		expect(result.current.weekdays.outbound).toEqual([0, 1, 2, 3, 4])
		expect(result.current.outbound.cells).toBe(before)
		expect(scanCalendar).not.toHaveBeenCalled()
		expect(scanOperatorDays).not.toHaveBeenCalled()
	})

	it('retries the failed date without relabeling unrequested weekdays or fetching known days again', async () => {
		vi.mocked(scanCalendar).mockImplementationOnce(async (_api, options) => resultFor(options, '2026-09-13'))
		const { result } = setup()
		act(() => result.current.setWeekdays('outbound', [5, 6]))
		await act(() => result.current.load('outbound', '2026-09-30'))
		expect(result.current.outbound.cells.find(cell => cell.isoDay === '2026-09-13')).toMatchObject({ failed: true, pending: false })
		const unrequested = result.current.outbound.cells.find(cell => cell.isoDay === '2026-09-14')
		expect(unrequested?.failed).toBeUndefined()
		expect(unrequested?.pending).toBeUndefined()
		expect(result.current.status.outbound?.error).toBeTruthy()
		await act(() => result.current.load('outbound', '2026-09-30'))
		expect(vi.mocked(scanCalendar).mock.calls[1][1].onlyDays).toEqual(['2026-09-13'])
		expect(result.current.outbound.cells.find(cell => cell.isoDay === '2026-09-13')).toMatchObject({ failed: false, resolved: true })
		expect(result.current.status.outbound?.error).toBeNull()
	})

	it('rejects an extension beyond the offered range without changing results', async () => {
		const { result } = setup()
		const before = result.current.outbound.cells
		await act(() => result.current.load('outbound', '2026-11-30'))
		expect(scanCalendar).not.toHaveBeenCalled()
		expect(result.current.outbound.cells).toBe(before)
		expect(result.current.ranges.outbound).toEqual(initialQuery().outbound.span)
	})

	it('locks a duplicate load immediately, including calls before the next render', async () => {
		const waiting = deferred()
		vi.mocked(scanCalendar).mockReturnValueOnce(waiting.promise)
		const { result } = setup()
		let first!: Promise<void>
		act(() => {
			first = result.current.load('outbound', '2026-09-30')
			void result.current.load('outbound', '2026-09-30')
		})
		expect(scanCalendar).toHaveBeenCalledTimes(1)
		expect(result.current.busy).toBe(true)
		act(() => result.current.setWeekdays('outbound', [5, 6]))
		expect(result.current.weekdays.outbound).toHaveLength(7)
		await act(async () => { waiting.resolve(resultFor(vi.mocked(scanCalendar).mock.calls[0][1])); await first })
		expect(result.current.busy).toBe(false)
	})

	it.each(['new query', 'cancel'] as const)('ignores stale callbacks and completion after %s', async action => {
		const waiting = deferred()
		vi.mocked(scanCalendar).mockReturnValueOnce(waiting.promise)
		const { result, rerender, onCache, onProvider } = setup()
		let first!: Promise<void>
		act(() => { first = result.current.load('outbound', '2026-09-30') })
		const options = vi.mocked(scanCalendar).mock.calls[0][1]
		if (action === 'new query') rerender({ query: { ...initialQuery(), id: 2 } })
		else act(() => result.current.cancel())
		const before = result.current.outbound.cells
		await act(async () => {
			options.onCell?.(loadedCell('2026-09-13', 1))
			options.onProgress?.(99, 99)
			waiting.resolve(resultFor(options))
			await first
		})
		expect(options.signal?.aborted).toBe(true)
		expect(result.current.outbound.cells).toBe(before)
		expect(result.current.status.outbound?.done).not.toBe(99)
		expect(onCache).not.toHaveBeenCalled()
		expect(onProvider).not.toHaveBeenCalled()
		expect(scanOperatorDays).not.toHaveBeenCalled()
	})

	it('retries provider failures with an empty DB allowlist once DB days are known', async () => {
		vi.mocked(scanOperatorDays).mockRejectedValueOnce(new Error('provider unavailable'))
		const { result } = setup()
		act(() => result.current.setWeekdays('outbound', [5, 6]))
		await act(() => result.current.load('outbound', '2026-09-30'))
		expect(result.current.status.outbound?.retryProviderDays).toEqual(weekendDates)
		expect(result.current.status.outbound?.error).toBeTruthy()
		await act(() => result.current.load('outbound', '2026-09-30'))
		expect(vi.mocked(scanCalendar).mock.calls[1][1].onlyDays).toEqual([])
		expect(vi.mocked(scanOperatorDays).mock.calls.map(call => call[1])).toEqual([weekendDates, weekendDates])
		expect(result.current.status.outbound?.retryProviderDays).toBeUndefined()
		expect(result.current.status.outbound?.error).toBeNull()
	})

	it('retries the exact provider failure callback days without requerying DB', async () => {
		vi.mocked(scanOperatorDays).mockImplementationOnce(async (_providers, _days, _options, callbacks) => {
			callbacks?.onFailure?.('2026-09-19', 'alpha')
			callbacks?.onFailure?.('2026-09-19', 'beta')
			return {}
		})
		const { result } = setup()
		act(() => result.current.setWeekdays('outbound', [5, 6]))
		await act(() => result.current.load('outbound', '2026-09-30'))
		expect(result.current.status.outbound?.retryProviderDays).toEqual(['2026-09-19'])
		expect(result.current.status.outbound?.error).toBeTruthy()
		await act(() => result.current.load('outbound', '2026-09-30'))
		expect(vi.mocked(scanCalendar).mock.calls[1][1].onlyDays).toEqual([])
		expect(vi.mocked(scanOperatorDays).mock.calls[1][1]).toEqual(['2026-09-19'])
		expect(result.current.status.outbound?.retryProviderDays).toBeUndefined()
		expect(result.current.status.outbound?.error).toBeNull()
	})

	it('releases the busy state when a cancelled load settles', async () => {
		const waiting = deferred()
		vi.mocked(scanCalendar).mockReturnValueOnce(waiting.promise)
		const { result } = setup()
		let first!: Promise<void>
		act(() => { first = result.current.load('outbound', '2026-09-30') })
		act(() => result.current.cancel())
		await act(async () => {
			waiting.resolve(resultFor(vi.mocked(scanCalendar).mock.calls[0][1]))
			await first
		})
		expect(result.current.busy).toBe(false)
		expect(result.current.outbound.cells.some(cell => cell.pending)).toBe(false)
	})
})
