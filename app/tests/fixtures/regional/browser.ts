// Adapt the recorded anonymous Vendo response to DB's web shapes for browser fixtures.
// The scheduled movement, products, prices and conditions come from the capture.
import captured from './bayern-recon.json' with { type: 'json' }

const dataFor = (day: string): typeof captured => JSON.parse(JSON.stringify(captured)
	.replaceAll('2026-10-07', day).replaceAll('07.10.2026', day.split('-').reverse().join('.')))

export const regionalBrowserJourney = (day: string): Record<string, unknown> => {
	const native = dataFor(day).verbindung
	return {
		ctxRecon: 'regional-ctx', hasTeilpreis: false, angebotsPreis: { betrag: 31, waehrung: 'EUR' },
		angebotsPreisKlasse: 'KLASSE_2', verbindungsDauerInSeconds: native.reiseDauer,
		umstiegsAnzahl: native.umstiegeAnzahl,
		verbindungsAbschnitte: native.verbindungsAbschnitte.map(section => ({
			startHalt: { name: section.abgangsOrt.name, extId: section.abgangsOrt.evaNr,
				abfahrt: { sollzeit: section.abgangsDatum } },
			zielHalt: { name: section.ankunftsOrt.name, extId: section.ankunftsOrt.evaNr,
				ankunft: { sollzeit: section.ankunftsDatum } },
			verkehrsmittel: { name: section.mitteltext, produktGattung: ['RB','RE'].includes(section.produktGattung) ? 'REGIONAL' : section.produktGattung,
				kategorie: section.kurztext, nummer: String(section.zugNummer), richtung: section.richtung },
			halte: [],
		})),
	}
}

export const regionalBrowserRecon = (day: string): string => {
	const offers: Record<string, unknown>[] = []
	const visit = (value: unknown): void => {
		if (Array.isArray(value)) { value.forEach(visit); return }
		if (!value || typeof value !== 'object') return
		const node = value as Record<string, any>
		const raw = node.reisePosition
		if (raw?.name) offers.push({ name: raw.name, preis: raw.preis,
			klasse: node.lupKategorien?.klasse ?? raw.nutzungsInformationen?.[0]?.klasse,
			teilpreis: (node.teilpreisInformationen ?? []).length > 0,
			konditionsAnzeigen: (raw.konditionen ?? []).map((c: Record<string, string>) => ({
				textKurz: c.textKurz ?? c.bezeichnung, textLang: c.details, anzeigeUeberschrift: c.typ,
			})),
		})
		Object.values(node).forEach(visit)
	}
	visit(dataFor(day).angebote)
	return JSON.stringify({ verbindungen: [{ ...regionalBrowserJourney(day), reiseAngebote: offers }] })
}
export const regionalBrowserDay = (day: string): string => JSON.stringify({
	intervalle: [{ ab: `${day}T10:00:00`, bis: `${day}T13:00:00`, preis: { betrag: 31, waehrung: 'EUR' },
		verbindungen: [{ abPreis: { betrag: 31, waehrung: 'EUR' }, teilpreis: false, verbindung: regionalBrowserJourney(day) }] }],
})
export const regionalBrowserLocations = (): string => JSON.stringify([
	{ id: 'A=1@O=M\u00fcnchen Hbf@L=8000261@', name: 'M\u00fcnchen Hbf', extId: '8000261' },
	{ id: 'A=1@O=N\u00fcrnberg Hbf@L=8000284@', name: 'N\u00fcrnberg Hbf', extId: '8000284' },
])
