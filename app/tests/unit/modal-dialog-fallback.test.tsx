import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialog } from '../../src/components/ConfirmationDialog.js'
import { Sheet } from '../../src/components/Sheet.js'

// Pins the per-component open/close effects of v1.28.5 (Sheet,
// ConfirmationDialog, DeleteDialog, ClaimGuideDialog, DateRangeCalendar):
// show only when `open && !dialog.open`, hide only when `!open && dialog.open`,
// each through showModal/close when present and the open attribute otherwise.

const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>
const saved = new Map<string, PropertyDescriptor | undefined>()

const override = (name: string, descriptor: PropertyDescriptor): void => {
	if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(proto, name))
	Object.defineProperty(proto, name, { configurable: true, ...descriptor })
}

afterEach(() => {
	for (const [name, descriptor] of saved) {
		if (descriptor) Object.defineProperty(proto, name, descriptor)
		else delete proto[name]
	}
	saved.clear()
})

const dialogOf = (container: HTMLElement): HTMLDialogElement => {
	const dialog = container.querySelector('dialog')
	if (!dialog) throw new Error('no dialog rendered')
	return dialog
}

const sheet = (open: boolean) => (
	<Sheet open={open} title="Filter" onClose={() => undefined}>
		<p>Inhalt</p>
	</Sheet>
)

describe('modal dialog open/close', () => {
	it('uses native showModal and close when present', () => {
		const showModal = vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', '') })
		const close = vi.fn(function (this: HTMLDialogElement) { this.removeAttribute('open') })
		override('showModal', { value: showModal, writable: true })
		override('close', { value: close, writable: true })

		const { container, rerender } = render(sheet(true))
		expect(showModal).toHaveBeenCalledTimes(1)
		expect(dialogOf(container).hasAttribute('open')).toBe(true)

		rerender(sheet(false))
		expect(close).toHaveBeenCalledTimes(1)
		expect(dialogOf(container).hasAttribute('open')).toBe(false)
	})

	it('falls back to the open attribute when showModal and close are absent', () => {
		override('showModal', { value: undefined, writable: true })
		override('close', { value: undefined, writable: true })

		const { container, rerender } = render(sheet(true))
		expect(dialogOf(container).hasAttribute('open')).toBe(true)

		rerender(sheet(false))
		expect(dialogOf(container).hasAttribute('open')).toBe(false)
	})

	it('leaves the fallback open attribute on dismissal when the engine has no reflected open property', () => {
		override('showModal', { value: undefined, writable: true })
		override('close', { value: undefined, writable: true })
		override('open', { get: () => undefined, set: () => undefined })

		const { container, rerender } = render(sheet(false))
		expect(dialogOf(container).hasAttribute('open')).toBe(false)

		rerender(sheet(true))
		expect(dialogOf(container).hasAttribute('open')).toBe(true)

		rerender(sheet(false))
		expect(dialogOf(container).hasAttribute('open')).toBe(true)
	})

	it('focuses a confirmation each time it opens, also in the fallback', () => {
		override('showModal', { value: undefined, writable: true })
		override('close', { value: undefined, writable: true })
		const props = { title: 'Entfernen?', description: 'Weg damit.', confirmLabel: 'Entfernen', onConfirm: vi.fn(), onClose: vi.fn() }

		const { container, rerender } = render(<ConfirmationDialog {...props} open={false} />)
		const dialog = dialogOf(container)
		expect(document.activeElement).not.toBe(dialog)

		rerender(<ConfirmationDialog {...props} open />)
		expect(dialog.hasAttribute('open')).toBe(true)
		expect(document.activeElement).toBe(dialog)

		rerender(<ConfirmationDialog {...props} open={false} />)
		expect(dialog.hasAttribute('open')).toBe(false)
	})
})
