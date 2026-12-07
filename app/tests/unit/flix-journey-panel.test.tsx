import { expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FlixDirectionBooking } from '../../src/components/FlixDirectionBooking.js'
import { createFlixProvider } from '../../src/lib/operator-flix.js'
import { flixTicketQuoteOf } from '../../src/lib/db-api-flix-quote.js'
import { parseJourney } from '../../src/lib/db-api-journey.js'
import { defaultFareOptions, type FareOptions } from '../../src/lib/types.js'
import { makeDbApi } from '../support/factories.js'
import data from '../fixtures/flix-db-launch.json' with { type: 'json' }

const pool = { run: <T,>(fn: () => Promise<T>) => fn(), spacing: () => 0 }
const party = defaultFareOptions()
const start = { name:'Berlin Hbf',extId:'8098160',id:'A=1@L=8098160@' }
const end = { name:'Stuttgart Hbf',extId:'8000096',id:'A=1@L=8000096@' }
const setup = (options: FareOptions, flixPrice: number, icePrice: number) => {
	const journey = structuredClone(data.db.mixed)
	const offer = journey.reiseAngebote[0]
	const [flix, ice] = offer.hinfahrt.fahrtAngebote
	offer.preis.betrag = Math.round((flixPrice+icePrice)*100)/100
	flix.preis.betrag = flixPrice
	ice.preis.betrag = icePrice
	if (options.firstClass) {
		offer.klasse = 'KLASSENMIX'
		ice.klasse = 'KLASSE_1'
	}
	const connection = parseJourney(journey, offer.preis.betrag, options.firstClass)!
	const api = { ...makeDbApi(), flixTicketQuote: vi.fn(async () => flixTicketQuoteOf([journey],connection.departure,options,connection)) }
	const provider = createFlixProvider(vi.fn())
	return { leg: { key:'outbound' as const,origin:start,destination:end,connection,isoDay:'2026-12-14',dayPrice:100 },
		provider,api,options,pool,roundTrip:true }
}

it.each([
	['BahnCard', { ...party, travellers:[{ ...party.travellers[0],bahncard:'BC25_2' as const }] },43.38,13.49,'56,87'],
	['family', { ...party, travellers:[...party.travellers,{type:'KIND' as const,bahncard:null}] },85.37,17.99,'103,36'],
	['mixed class',{ ...party,firstClass:true },43.38,23.99,'67,37'],
	['Deutschlandticket',{ ...party,travellers:[{...party.travellers[0],deutschlandTicket:true}] },43.38,17.99,'61,37'],
] as const)('shows exact quoted ticket conditions and the directional handoff for %s', async (mode,options,flix,ice,total) => {
	const props = setup({ ...options, travellers:[...options.travellers] },flix,ice)
	render(<FlixDirectionBooking {...props} />)
	const section = screen.getByRole('region',{name:'Hinfahrt buchen'})
	expect(await within(section).findByText(new RegExp(total))).toBeTruthy()
	expect(within(section).getByText(new RegExp(ice.toFixed(2).replace('.',',')))).toBeTruthy()
	const condition = within(section).getAllByText('Ticketbedingungen')[0]
	await userEvent.click(condition)
	expect(within(section).getByText(/Sitzplatz inklusive/)).toBeTruthy()
	const href = within(section).getByRole('link',{name:'Bei DB pr\u00fcfen'}).getAttribute('href') ?? ''
	expect(href).not.toContain('rd=')
	if (mode === 'BahnCard') expect(decodeURIComponent(href)).toContain(':17:KLASSE_2')
	if (mode === 'mixed class') expect(within(section).getByText(/Klassenmix/)).toBeTruthy()
	expect(within(section).queryByRole('link',{name:'Zug bei DB ausw\u00e4hlen'})).toBeNull()
})

it('binds two booking sections to their own dates and suppresses a combined checkout', async () => {
	const out = setup(party,43.38,17.99)
	const back = setup(party,43.38,17.99)
	const departure = '2026-12-19T13:52:00+01:00'
	render(<><FlixDirectionBooking {...out} /><FlixDirectionBooking {...back} leg={{
		...back.leg,key:'inbound',origin:end,destination:start,isoDay:'2026-12-19',connection:{ ...back.leg.connection,departure },
	}} /></>)
	for (const [direction, day] of [['Hinfahrt buchen','2026-12-14'],['R\u00fcckfahrt buchen','2026-12-19']]) {
		const region = screen.getByRole('region',{name:direction})
		const action = await within(region).findByRole('link',{name:'Bei DB pr\u00fcfen'})
		expect(action.getAttribute('href')).toContain(day)
		expect(action.getAttribute('href')).not.toContain('rd=')
	}
})
