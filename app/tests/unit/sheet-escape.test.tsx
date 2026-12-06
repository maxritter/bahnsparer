import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ConfirmationDialog } from '../../src/components/ConfirmationDialog.js'
import { Sheet } from '../../src/components/Sheet.js'

const sheetDialog = (container: HTMLElement): HTMLDialogElement => {
	const dialog = container.querySelector('dialog')
	if (!dialog) throw new Error('Sheet rendered no dialog')
	return dialog
}

describe('Escape inside a sheet', () => {
	it('stays with a child that handles Escape and stops propagation', () => {
		const onClose = vi.fn()
		const onChildEscape = vi.fn()
		render(
			<Sheet open title="Neue Fahrt" onClose={onClose}>
				<input
					aria-label="Von"
					onKeyDown={event => {
						if (event.key === 'Escape') {
							event.stopPropagation()
							onChildEscape()
						}
					}}
				/>
			</Sheet>,
		)

		fireEvent.keyDown(screen.getByLabelText('Von'), { key: 'Escape' })

		expect(onChildEscape).toHaveBeenCalledTimes(1)
		expect(onClose).not.toHaveBeenCalled()
	})

	it('closes the sheet when the child lets Escape bubble', () => {
		const onClose = vi.fn()
		render(
			<Sheet open title="Neue Fahrt" onClose={onClose}>
				<input aria-label="Von" />
			</Sheet>,
		)

		const event = fireEvent.keyDown(screen.getByLabelText('Von'), { key: 'Escape' })

		expect(onClose).toHaveBeenCalledTimes(1)
		expect(event).toBe(false)
	})

	it('closes the sheet on Escape at the dialog itself', () => {
		const onClose = vi.fn()
		const { container } = render(
			<Sheet open title="Neue Fahrt" onClose={onClose}>
				<p>Inhalt</p>
			</Sheet>,
		)

		const notCancelled = fireEvent.keyDown(sheetDialog(container), { key: 'Escape' })

		expect(onClose).toHaveBeenCalledTimes(1)
		expect(notCancelled).toBe(false)
	})

	it('ignores other keys', () => {
		const onClose = vi.fn()
		const { container } = render(
			<Sheet open title="Neue Fahrt" onClose={onClose}>
				<p>Inhalt</p>
			</Sheet>,
		)

		fireEvent.keyDown(sheetDialog(container), { key: 'Enter' })

		expect(onClose).not.toHaveBeenCalled()
	})
})

describe('backdrop clicks', () => {
	it('close the sheet only when the dialog itself is the target', () => {
		const onClose = vi.fn()
		const { container } = render(
			<Sheet open title="Neue Fahrt" onClose={onClose}>
				<p>Inhalt</p>
			</Sheet>,
		)

		fireEvent.click(screen.getByText('Inhalt'))
		expect(onClose).not.toHaveBeenCalled()

		fireEvent.click(sheetDialog(container))
		expect(onClose).toHaveBeenCalledTimes(1)
	})

	it('dismiss a confirmation with the latest onClose', () => {
		const first = vi.fn()
		const second = vi.fn()
		const props = { open: true, title: 'Entfernen?', description: 'Weg damit.', confirmLabel: 'Entfernen', onConfirm: vi.fn() }
		const { container, rerender } = render(<ConfirmationDialog {...props} onClose={first} />)
		rerender(<ConfirmationDialog {...props} onClose={second} />)

		fireEvent.click(sheetDialog(container))

		expect(first).not.toHaveBeenCalled()
		expect(second).toHaveBeenCalledTimes(1)
	})
})
