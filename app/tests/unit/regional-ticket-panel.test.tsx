import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createVendoFareApi } from '../../src/lib/db-vendo-fares.js'
import { RegionalTicketPanel, createSummaryFareApi, type RegionalTicketLeg } from '../../src/components/RegionalTicketPanel.js'
import { defaultFareOptions, fareQuoteItinerary } from '../../src/lib/types.js'
const recorded = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../fixtures/regional/bayern-recon.json'), 'utf8')
const setup = async () => {
	const raw = JSON.parse(recorded)
	const api = createVendoFareApi({ transport: async request => ({ status: 200,
		body: request.url.endsWith('/fahrplan') ? JSON.stringify({ verbindungen: [raw] }) : recorded,
	}) })
	const options = defaultFareOptions()
	const [connection] = await api.journeysAt('from', 'to', '2026-10-07T10:00:00', options)
	const offers = await api.fareLadder('ctx', connection.departure, options)
	const legs: RegionalTicketLeg[] = [{ direction: 'outbound', connection,
		origin: { id: 'A=1@L=8000261@', name: 'M\u00fcnchen Hbf', extId: '8000261' },
		destination: { id: 'A=1@L=8000284@', name: 'N\u00fcrnberg Hbf', extId: '8000284' },
	}]
	return { options, legs, offers }
}

describe('regional ticket sparcheck', () => {
	it('shows the exact day ticket and opens the complete state directory', async () => {
		const { options, legs, offers } = await setup()
		const loadFares = vi.fn(async () => offers)
		render(<RegionalTicketPanel legs={legs} options={options} loadFares={loadFares} />)
		expect(await screen.findByRole('link', { name: /Bayern-Ticket bei DB/ })).not.toBeNull()
		expect(screen.getByRole('link', { name: /Bayern-Ticket bei DB/ }).getAttribute('href'))
			.toBe('https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATD00001C201')
		fireEvent.click(screen.getByRole('button', { name: 'Alle L\u00e4nder-Tickets ansehen' }))
		const dialog = screen.getByRole('dialog')
		expect(within(dialog).getByRole('combobox', { name: 'Bundesland' }).querySelectorAll('option')).toHaveLength(17)
		fireEvent.change(within(dialog).getByRole('combobox', { name: 'Bundesland' }), { target: { value: 'NW' } })
		expect(within(dialog).getByText('24hTicket NRW Single')).not.toBeNull()
		expect(within(dialog).getByText('24hTicket NRW 5 Personen')).not.toBeNull()
		expect(loadFares).toHaveBeenCalledTimes(1)
	})
	it('retries a failed check while keeping the directory usable', async () => {
		const { options, legs, offers } = await setup()
		const loadFares = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(offers)
		const refreshFares = vi.fn()
		const { container } = render(<RegionalTicketPanel legs={legs} options={options} loadFares={loadFares} refreshFares={refreshFares} />)
		expect(await screen.findByText('Konnte nicht gepr\u00fcft werden')).not.toBeNull()
		fireEvent.click(container.querySelector('summary')!)
		fireEvent.click(screen.getByRole('button', { name: 'Erneut pr\u00fcfen' }))
		expect(await screen.findByRole('link', { name: /Bayern-Ticket bei DB/ })).not.toBeNull()
		expect(loadFares).toHaveBeenCalledTimes(2)
		expect(refreshFares).toHaveBeenCalledTimes(1)
	})

	it('ignores an old response after the selected movement changes', async () => {
		const { options, legs, offers } = await setup()
		let finishOld!: (value: typeof offers) => void
		const old = new Promise<typeof offers>(resolve => { finishOld = resolve })
		const loadFares = vi.fn().mockReturnValueOnce(old).mockResolvedValueOnce([])
		const { rerender } = render(<RegionalTicketPanel legs={legs} options={options} loadFares={loadFares} />)
		const changed = structuredClone(legs)
		changed[0].connection!.departure = '2026-10-08T10:00:00+02:00'
		rerender(<RegionalTicketPanel legs={changed} options={options} loadFares={loadFares} />)
		expect(await screen.findByText('Kein best\u00e4tigtes Angebot')).not.toBeNull()
		finishOld(offers)
		await screen.findByText('Kein best\u00e4tigtes Angebot')
		expect(screen.queryByRole('link', { name: /Bayern-Ticket bei DB/ })).toBeNull()
	})

	it('shows one common day ticket for both directions', async () => {
		const { options, legs, offers } = await setup()
		const outbound = offers.find(o => o.name === 'Bayern-Ticket' && !o.firstClass)!
		const inbound = structuredClone(legs[0])
		inbound.direction = 'inbound'
		inbound.connection!.departure = '2026-10-07T18:00:00+02:00'
		inbound.connection!.arrival = '2026-10-07T19:00:00+02:00'
		inbound.connection!.legs[0].departure = inbound.connection!.departure
		inbound.connection!.legs[inbound.connection!.legs.length - 1].arrival = inbound.connection!.arrival
		const returnOffer = structuredClone(outbound)
		returnOffer.regionalEvidence!.itinerary = fareQuoteItinerary(inbound.connection)
		const loadFares = vi.fn().mockResolvedValueOnce([outbound]).mockResolvedValueOnce([returnOffer])
		render(<RegionalTicketPanel legs={[...legs, inbound]} options={options} loadFares={loadFares} />)
		expect(await screen.findByText('Ein Ticket f\u00fcr Hin- und R\u00fcckfahrt.')).not.toBeNull()
		expect(screen.getAllByRole('link', { name: /Bayern-Ticket bei DB/ })).toHaveLength(1)
	})

	it('shares identical fare requests and evicts failures on retry', async () => {
		const { options, offers } = await setup()
		const underlying = createVendoFareApi({transport: async () => ({status: 200, body: recorded})})
		underlying.fareLadder = vi.fn().mockResolvedValueOnce(offers).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(offers)
		const cached = createSummaryFareApi(underlying)
		const a = cached.api.fareLadder('ctx', '2026-10-07T10:00:00', options)
		const b = cached.api.fareLadder('ctx', '2026-10-07T10:00:00', options)
		expect(a).toBe(b)
		await Promise.all([a,b])
		expect(underlying.fareLadder).toHaveBeenCalledTimes(1)
		cached.refresh()
		await expect(cached.api.fareLadder('ctx', '2026-10-07T10:00:00', options)).rejects.toThrow('offline')
		await cached.api.fareLadder('ctx', '2026-10-07T10:00:00', options)
		expect(underlying.fareLadder).toHaveBeenCalledTimes(3)
	})

	it('keeps a confirmed outward ticket when the return fare request fails', async () => {
		const { options, legs, offers } = await setup()
		const inbound = structuredClone(legs[0]); inbound.direction = 'inbound'
		inbound.connection!.departure = '2026-10-07T18:00:00+02:00'
		const loadFares = vi.fn().mockResolvedValueOnce(offers).mockRejectedValueOnce(new Error('offline'))
		render(<RegionalTicketPanel legs={[...legs, inbound]} options={options} loadFares={loadFares} />)
		expect(await screen.findByRole('link', { name: /Bayern-Ticket bei DB/ })).not.toBeNull()
		expect(screen.getByText('R\u00fcckfahrt konnte nicht gepr\u00fcft werden.')).not.toBeNull()
	})

})
