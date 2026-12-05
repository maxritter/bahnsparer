import { afterEach, describe, expect, it, vi } from 'vitest'
import { installNativeTextScale } from '../../src/lib/native-text.js'

let resizeCallback: ResizeObserverCallback | null = null
let observedElement: Element | null = null

class ResizeObserverStub implements ResizeObserver {
	constructor(callback: ResizeObserverCallback) {
		resizeCallback = callback
	}

	disconnect() {}

	observe(target: Element) {
		observedElement = target
	}

	unobserve() {}
}

afterEach(() => {
	document.querySelector('.native-text-probe')?.remove()
	document.documentElement.style.removeProperty('--native-text-size')
	resizeCallback = null
	observedElement = null
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
})

describe('native text scale', () => {
	it('publishes the system body size at startup and whenever it changes', () => {
		let measuredWidth = 20
		vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
			return { width: measuredWidth } as DOMRect
		})
		vi.stubGlobal('ResizeObserver', ResizeObserverStub)

		installNativeTextScale()

		const probe = document.querySelector<HTMLElement>('.native-text-probe')
		expect(probe).not.toBeNull()
		expect(probe?.getAttribute('aria-hidden')).toBe('true')
		expect(observedElement).toBe(probe)
		expect(document.documentElement.style.getPropertyValue('--native-text-size')).toBe('20px')

		measuredWidth = 32
		resizeCallback?.([], {} as ResizeObserver)

		expect(document.documentElement.style.getPropertyValue('--native-text-size')).toBe('32px')
	})
})
