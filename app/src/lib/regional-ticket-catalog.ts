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
export const REGIONAL_TICKET_PRODUCTS: RegionalTicketProduct[] = [
	{
		'id': 'bw',
		'family': 'bw',
		'name': 'Baden-W\u00fcrttemberg-Ticket',
		'states': [
			'BW'
		],
		'aliases': [
			'Baden-W\u00fcrttemberg-Ticket'
		],
		'time': 'all-day',
		'party': 'standard',
		'traffic': 'transit',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/baden-wuerttemberg-ticket',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/BWTBWTL00001O201',
		'firstClassPurchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/BWTBWTL00001O101',
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'bayern',
		'family': 'bayern',
		'name': 'Bayern-Ticket',
		'states': [
			'BY'
		],
		'aliases': [
			'Bayern-Ticket'
		],
		'time': 'day',
		'party': 'standard',
		'traffic': 'transit',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/bayern-ticket',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATD00001C201',
		'firstClassPurchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATD00001C101',
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'bayern-nacht',
		'family': 'bayern',
		'name': 'Bayern-Ticket Nacht',
		'states': [
			'BY'
		],
		'aliases': [
			'Bayern-Ticket Nacht'
		],
		'time': 'bayern-night',
		'party': 'standard',
		'traffic': 'transit',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/bayern-ticket-nacht',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATD00002C202',
		'firstClassPurchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATD00002C102',
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'berlin-brandenburg',
		'family': 'berlin-brandenburg',
		'name': 'Brandenburg-Berlin-Ticket',
		'states': [
			'BE',
			'BB'
		],
		'aliases': [
			'Brandenburg-Berlin-Ticket'
		],
		'time': 'day',
		'party': 'standard',
		'traffic': 'transit',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/brandenburg-berlin-ticket',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATH00003C203',
		'firstClassPurchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATH00003C103',
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'berlin-brandenburg-nacht',
		'family': 'berlin-brandenburg',
		'name': 'Brandenburg-Berlin-Ticket Nacht',
		'states': [
			'BE',
			'BB'
		],
		'aliases': [
			'Brandenburg-Berlin-Ticket Nacht'
		],
		'time': 'night',
		'party': 'standard',
		'traffic': 'transit',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/brandenburg-berlin-ticket-nacht',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATH00004C204',
		'firstClassPurchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATH00004C104',
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'hessen',
		'family': 'hessen',
		'name': 'Hessenticket',
		'states': [
			'HE'
		],
		'aliases': [
			'Hessenticket'
		],
		'time': 'hessen',
		'party': 'hessen',
		'traffic': 'transit',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/hessenticket',
		'purchaseUrl': null,
		'firstClassPurchaseUrl': null,
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'mv-week',
		'family': 'mv-week',
		'name': 'Mecklenburg-Vorpommern-Ticket (Montag - Donnerstag)',
		'states': [
			'MV'
		],
		'aliases': [
			'Mecklenburg-Vorpommern-Ticket (Montag - Donnerstag)'
		],
		'time': 'day',
		'party': 'standard',
		'traffic': 'regional',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/mecklenburg-vorpommern-ticket-montag-donnerstag',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATH00009C209',
		'firstClassPurchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATH00009C109',
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'mv-weekend',
		'family': 'mv-week',
		'name': 'Mecklenburg-Vorpommern-Ticket (Freitag - Sonntag)',
		'states': [
			'MV'
		],
		'aliases': [
			'Mecklenburg-Vorpommern-Ticket (Freitag - Sonntag)'
		],
		'time': 'day',
		'party': 'standard',
		'traffic': 'regional',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/mecklenburg-vorpommern-ticket-freitag-sonntag',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATH00017C217',
		'firstClassPurchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATH00017C117',
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'niedersachsen',
		'family': 'niedersachsen',
		'name': 'Niedersachsen-Ticket',
		'states': [
			'NI',
			'HB',
			'HH'
		],
		'aliases': [
			'Niedersachsen-Ticket'
		],
		'time': 'all-day',
		'party': 'standard',
		'traffic': 'transit',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/niedersachsen-ticket',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/LTNNSTL00001O201',
		'firstClassPurchaseUrl': null,
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'niedersachsen-groningen',
		'family': 'niedersachsen',
		'name': 'Niedersachsen-Ticket + Groningen',
		'states': [
			'NI',
			'HB',
			'HH'
		],
		'aliases': [
			'Niedersachsen-Ticket + Groningen'
		],
		'time': 'all-day',
		'party': 'standard',
		'traffic': 'transit',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/niedersachsen-ticket-plus-groningen',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/LTNNSGL00001O201',
		'firstClassPurchaseUrl': null,
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'niedersachsen-ostharz',
		'family': 'niedersachsen',
		'name': 'Niedersachsen-Ticket + Ostharz',
		'states': [
			'NI',
			'HB',
			'HH'
		],
		'aliases': [
			'Niedersachsen-Ticket + Ostharz'
		],
		'time': 'all-day',
		'party': 'standard',
		'traffic': 'transit',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/niedersachsen-ticket-plus-ostharz',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/LTNNSOL00001O201',
		'firstClassPurchaseUrl': null,
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'nrw-single',
		'family': 'nrw-single',
		'name': '24hTicket NRW Single',
		'states': [
			'NW'
		],
		'aliases': [
			'24hTicket NRW Single'
		],
		'time': 'rolling',
		'party': 'single',
		'traffic': 'transit',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/24h-ticket-nrw-single',
		'purchaseUrl': null,
		'firstClassPurchaseUrl': null,
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'nrw-group',
		'family': 'nrw-single',
		'name': '24hTicket NRW 5 Personen',
		'states': [
			'NW'
		],
		'aliases': [
			'24hTicket NRW 5 Personen',
			'24hTicket NRW 5Personen'
		],
		'time': 'rolling',
		'party': 'nrw',
		'traffic': 'transit',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/24h-ticket-nrw-5-pers',
		'purchaseUrl': null,
		'firstClassPurchaseUrl': null,
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'rp',
		'family': 'rp',
		'name': 'Rheinland-Pfalz/Saarland-Ticket',
		'states': [
			'RP',
			'SL'
		],
		'aliases': [
			'Rheinland-Pfalz/ Saarland-Ticket',
			'Rheinland-Pfalz-Ticket',
			'Rheinland-Pfalz/Saarland-Ticket'
		],
		'time': 'day',
		'party': 'standard',
		'traffic': 'regional',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/rheinland-pfalz-ticket',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATD00007C207',
		'firstClassPurchaseUrl': null,
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'saarland',
		'family': 'rp',
		'name': 'Saarland-Ticket',
		'states': [
			'RP',
			'SL'
		],
		'aliases': [
			'Saarland-Ticket'
		],
		'time': 'day',
		'party': 'standard',
		'traffic': 'regional',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/saarland-ticket',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATD00010C210',
		'firstClassPurchaseUrl': null,
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'sachsen',
		'family': 'sachsen',
		'name': 'Sachsen-Ticket',
		'states': [
			'SN',
			'ST',
			'TH'
		],
		'aliases': [
			'Sachsen-Ticket'
		],
		'time': 'day',
		'party': 'standard',
		'traffic': 'central',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/sachsen-ticket',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATD00012C212',
		'firstClassPurchaseUrl': null,
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'sachsen-westharz',
		'family': 'sachsen',
		'name': 'Sachsen-Ticket + Westharz',
		'states': [
			'SN',
			'ST',
			'TH'
		],
		'aliases': [
			'Sachsen-Ticket + Westharz'
		],
		'time': 'day',
		'party': 'standard',
		'traffic': 'central',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/sachsen-ticket-westharz',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATD00019C219',
		'firstClassPurchaseUrl': null,
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'sachsen-anhalt',
		'family': 'sachsen-anhalt',
		'name': 'Sachsen-Anhalt-Ticket',
		'states': [
			'SN',
			'ST',
			'TH'
		],
		'aliases': [
			'Sachsen-Anhalt-Ticket'
		],
		'time': 'day',
		'party': 'standard',
		'traffic': 'central',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/sachsen-anhalt-ticket',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATD00011C211',
		'firstClassPurchaseUrl': null,
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'sachsen-anhalt-westharz',
		'family': 'sachsen-anhalt',
		'name': 'Sachsen-Anhalt-Ticket + Westharz',
		'states': [
			'SN',
			'ST',
			'TH'
		],
		'aliases': [
			'Sachsen-Anhalt-Ticket + Westharz'
		],
		'time': 'day',
		'party': 'standard',
		'traffic': 'central',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/sachsen-anhalt-ticket-westharz',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATD00018C218',
		'firstClassPurchaseUrl': null,
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'thueringen',
		'family': 'thueringen',
		'name': 'Th\u00fcringen-Ticket',
		'states': [
			'SN',
			'ST',
			'TH'
		],
		'aliases': [
			'Th\u00fcringen-Ticket'
		],
		'time': 'day',
		'party': 'standard',
		'traffic': 'central',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/thueringen-ticket',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATD00014C214',
		'firstClassPurchaseUrl': null,
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'thueringen-westharz',
		'family': 'thueringen',
		'name': 'Th\u00fcringen-Ticket + Westharz',
		'states': [
			'SN',
			'ST',
			'TH'
		],
		'aliases': [
			'Th\u00fcringen-Ticket + Westharz'
		],
		'time': 'day',
		'party': 'standard',
		'traffic': 'central',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/thueringen-ticket-westharz',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATD00020C220',
		'firstClassPurchaseUrl': null,
		'verifiedOn': '2026-09-30'
	},
	{
		'id': 'schleswig-holstein',
		'family': 'schleswig-holstein',
		'name': 'Schleswig-Holstein-Ticket',
		'states': [
			'SH',
			'HH'
		],
		'aliases': [
			'Schleswig-Holstein-Ticket'
		],
		'time': 'day',
		'party': 'standard',
		'traffic': 'regional',
		'infoUrl': 'https://www.bahn.de/angebot/regio/laender-tickets/schleswig-holstein-ticket',
		'purchaseUrl': 'https://www.bahn.de/buchung/katalog/REGIONALEANGEBOTE/REKLATL00013C213',
		'firstClassPurchaseUrl': null,
		'verifiedOn': '2026-09-30'
	}
]

const normalize = (name: string): string => name.toLowerCase()
	.replace(/\b1\.\s*(?:klasse|kl\.)\b/g, '')
	.replace(/[^a-z0-9\xe4\xf6\xfc\xdf]/g, '')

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
