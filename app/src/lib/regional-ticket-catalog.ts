// Official DB catalog and tariff pages checked 2026-09-30. Prices stay live.
// Bundesland labels are directory entries, never route-coverage evidence.
export const REGIONAL_TICKET_STATES = [
	['BW', 'Baden-W\xfcrttemberg'], ['BY', 'Bayern'], ['BE', 'Berlin'], ['BB', 'Brandenburg'],
	['HB', 'Bremen'], ['HH', 'Hamburg'], ['HE', 'Hessen'], ['MV', 'Mecklenburg-Vorpommern'],
	['NI', 'Niedersachsen'], ['NW', 'Nordrhein-Westfalen'], ['RP', 'Rheinland-Pfalz'],
	['SL', 'Saarland'], ['SN', 'Sachsen'], ['ST', 'Sachsen-Anhalt'], ['SH', 'Schleswig-Holstein'],
	['TH', 'Th\xfcringen'],
] as const
export type RegionalTicketState = typeof REGIONAL_TICKET_STATES[number][0]
export interface RegionalTicketProduct {
	id: string
	family: string
	name: string
	states: RegionalTicketState[]
	aliases: string[]
	time: 'day' | 'all-day' | 'hessen' | 'night' | 'bayern-night' | 'rolling'
	party: 'standard' | 'hessen' | 'single' | 'nrw'
	traffic: 'regional' | 'transit' | 'central'
	infoUrl: string
	purchaseUrl: string | null
	firstClassPurchaseUrl: string | null
	verifiedOn: string
}
const VERIFIED_ON = '2026-09-30'
const INFO_URL_BASE = 'https://www.bahn.de/angebot/regio/laender-tickets/'
const CATALOG_URL_BASE = 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/'

/** Tickets valid across Sachsen, Sachsen-Anhalt and Thueringen alike. */
const CENTRAL_STATES: RegionalTicketState[] = ['SN', 'ST', 'TH']
const NIEDERSACHSEN_STATES: RegionalTicketState[] = ['NI', 'HB', 'HH']

interface RegionalTicketSpec {
	id: string
	/** Defaults to the id. */
	family?: string
	name: string
	states: RegionalTicketState[]
	/** Defaults to the product name alone. */
	aliases?: string[]
	time: RegionalTicketProduct['time']
	/** Defaults to `standard`. */
	party?: RegionalTicketProduct['party']
	traffic: RegionalTicketProduct['traffic']
	/** Page below the DB Laender-Tickets directory. */
	infoPage: string
	/** DB catalog code for second class, when DB sells it online. */
	purchaseCode?: string
	firstClassPurchaseCode?: string
}

const catalogUrl = (code: string | undefined): string | null =>
	code === undefined ? null : `${CATALOG_URL_BASE}${code}`

const product = (spec: RegionalTicketSpec): RegionalTicketProduct => ({
	id: spec.id,
	family: spec.family ?? spec.id,
	name: spec.name,
	states: [...spec.states],
	aliases: spec.aliases ?? [spec.name],
	time: spec.time,
	party: spec.party ?? 'standard',
	traffic: spec.traffic,
	infoUrl: `${INFO_URL_BASE}${spec.infoPage}`,
	purchaseUrl: catalogUrl(spec.purchaseCode),
	firstClassPurchaseUrl: catalogUrl(spec.firstClassPurchaseCode),
	verifiedOn: VERIFIED_ON,
})

export const REGIONAL_TICKET_PRODUCTS: RegionalTicketProduct[] = [
	product({
		id: 'bw', name: 'Baden-W\u00fcrttemberg-Ticket', states: ['BW'],
		time: 'all-day', traffic: 'transit', infoPage: 'baden-wuerttemberg-ticket',
		purchaseCode: 'BWTBWTL00001O201', firstClassPurchaseCode: 'BWTBWTL00001O101',
	}),
	product({
		id: 'bayern', name: 'Bayern-Ticket', states: ['BY'],
		time: 'day', traffic: 'transit', infoPage: 'bayern-ticket',
		purchaseCode: 'REKLATD00001C201', firstClassPurchaseCode: 'REKLATD00001C101',
	}),
	product({
		id: 'bayern-nacht', family: 'bayern', name: 'Bayern-Ticket Nacht', states: ['BY'],
		time: 'bayern-night', traffic: 'transit', infoPage: 'bayern-ticket-nacht',
		purchaseCode: 'REKLATD00002C202', firstClassPurchaseCode: 'REKLATD00002C102',
	}),
	product({
		id: 'berlin-brandenburg', name: 'Brandenburg-Berlin-Ticket', states: ['BE', 'BB'],
		time: 'day', traffic: 'transit', infoPage: 'brandenburg-berlin-ticket',
		purchaseCode: 'REKLATH00003C203', firstClassPurchaseCode: 'REKLATH00003C103',
	}),
	product({
		id: 'berlin-brandenburg-nacht', family: 'berlin-brandenburg', name: 'Brandenburg-Berlin-Ticket Nacht', states: ['BE', 'BB'],
		time: 'night', traffic: 'transit', infoPage: 'brandenburg-berlin-ticket-nacht',
		purchaseCode: 'REKLATH00004C204', firstClassPurchaseCode: 'REKLATH00004C104',
	}),
	product({
		id: 'hessen', name: 'Hessenticket', states: ['HE'],
		time: 'hessen', party: 'hessen', traffic: 'transit', infoPage: 'hessenticket',
	}),
	product({
		id: 'mv-week', name: 'Mecklenburg-Vorpommern-Ticket (Montag - Donnerstag)', states: ['MV'],
		time: 'day', traffic: 'regional', infoPage: 'mecklenburg-vorpommern-ticket-montag-donnerstag',
		purchaseCode: 'REKLATH00009C209', firstClassPurchaseCode: 'REKLATH00009C109',
	}),
	product({
		id: 'mv-weekend', family: 'mv-week', name: 'Mecklenburg-Vorpommern-Ticket (Freitag - Sonntag)', states: ['MV'],
		time: 'day', traffic: 'regional', infoPage: 'mecklenburg-vorpommern-ticket-freitag-sonntag',
		purchaseCode: 'REKLATH00017C217', firstClassPurchaseCode: 'REKLATH00017C117',
	}),
	product({
		id: 'niedersachsen', name: 'Niedersachsen-Ticket', states: NIEDERSACHSEN_STATES,
		time: 'all-day', traffic: 'transit', infoPage: 'niedersachsen-ticket', purchaseCode: 'LTNNSTL00001O201',
	}),
	product({
		id: 'niedersachsen-groningen', family: 'niedersachsen', name: 'Niedersachsen-Ticket + Groningen', states: NIEDERSACHSEN_STATES,
		time: 'all-day', traffic: 'transit', infoPage: 'niedersachsen-ticket-plus-groningen', purchaseCode: 'LTNNSGL00001O201',
	}),
	product({
		id: 'niedersachsen-ostharz', family: 'niedersachsen', name: 'Niedersachsen-Ticket + Ostharz', states: NIEDERSACHSEN_STATES,
		time: 'all-day', traffic: 'transit', infoPage: 'niedersachsen-ticket-plus-ostharz', purchaseCode: 'LTNNSOL00001O201',
	}),
	product({
		id: 'nrw-single', name: '24hTicket NRW Single', states: ['NW'],
		time: 'rolling', party: 'single', traffic: 'transit', infoPage: '24h-ticket-nrw-single',
	}),
	product({
		id: 'nrw-group', family: 'nrw-single', name: '24hTicket NRW 5 Personen', states: ['NW'],
		aliases: ['24hTicket NRW 5 Personen', '24hTicket NRW 5Personen'],
		time: 'rolling', party: 'nrw', traffic: 'transit', infoPage: '24h-ticket-nrw-5-pers',
	}),
	product({
		id: 'rp', name: 'Rheinland-Pfalz/Saarland-Ticket', states: ['RP', 'SL'],
		aliases: ['Rheinland-Pfalz/ Saarland-Ticket', 'Rheinland-Pfalz-Ticket', 'Rheinland-Pfalz/Saarland-Ticket'],
		time: 'day', traffic: 'regional', infoPage: 'rheinland-pfalz-ticket', purchaseCode: 'REKLATD00007C207',
	}),
	product({
		id: 'saarland', family: 'rp', name: 'Saarland-Ticket', states: ['RP', 'SL'],
		time: 'day', traffic: 'regional', infoPage: 'saarland-ticket', purchaseCode: 'REKLATD00010C210',
	}),
	product({
		id: 'sachsen', name: 'Sachsen-Ticket', states: CENTRAL_STATES,
		time: 'day', traffic: 'central', infoPage: 'sachsen-ticket', purchaseCode: 'REKLATD00012C212',
	}),
	product({
		id: 'sachsen-westharz', family: 'sachsen', name: 'Sachsen-Ticket + Westharz', states: CENTRAL_STATES,
		time: 'day', traffic: 'central', infoPage: 'sachsen-ticket-westharz', purchaseCode: 'REKLATD00019C219',
	}),
	product({
		id: 'sachsen-anhalt', name: 'Sachsen-Anhalt-Ticket', states: CENTRAL_STATES,
		time: 'day', traffic: 'central', infoPage: 'sachsen-anhalt-ticket', purchaseCode: 'REKLATD00011C211',
	}),
	product({
		id: 'sachsen-anhalt-westharz', family: 'sachsen-anhalt', name: 'Sachsen-Anhalt-Ticket + Westharz', states: CENTRAL_STATES,
		time: 'day', traffic: 'central', infoPage: 'sachsen-anhalt-ticket-westharz', purchaseCode: 'REKLATD00018C218',
	}),
	product({
		id: 'thueringen', name: 'Th\u00fcringen-Ticket', states: CENTRAL_STATES,
		time: 'day', traffic: 'central', infoPage: 'thueringen-ticket', purchaseCode: 'REKLATD00014C214',
	}),
	product({
		id: 'thueringen-westharz', family: 'thueringen', name: 'Th\u00fcringen-Ticket + Westharz', states: CENTRAL_STATES,
		time: 'day', traffic: 'central', infoPage: 'thueringen-ticket-westharz', purchaseCode: 'REKLATD00020C220',
	}),
	product({
		id: 'schleswig-holstein', name: 'Schleswig-Holstein-Ticket', states: ['SH', 'HH'],
		time: 'day', traffic: 'regional', infoPage: 'schleswig-holstein-ticket', purchaseCode: 'REKLATL00013C213',
	}),
]

const normalize = (name: string): string => name.toLowerCase()
	.replaceAll(/\b1\.\s*(?:klasse|kl\.)\b/g, '')
	.replaceAll(/[^a-z0-9\xe4\xf6\xfc\xdf]/g, '')

/** Exact known aliases only; an unknown extension must not become a base ticket. */
export const regionalTicketProduct = (name: string, isoDay: string): RegionalTicketProduct | null => {
	const normalized = normalize(name)
	const weekday = new Date(`${isoDay}T12:00:00Z`).getUTCDay()
	if (/^mecklenburgvorpommernticket$/.test(normalized)) {
		return REGIONAL_TICKET_PRODUCTS.find(p => p.id === (weekday >= 1 && weekday <= 4 ? 'mv-week' : 'mv-weekend')) ?? null
	}
	return REGIONAL_TICKET_PRODUCTS.find(product =>
		product.aliases.some(alias => normalize(alias) === normalized)) ?? null
}
