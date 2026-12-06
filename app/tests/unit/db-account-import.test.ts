import { describe, expect, it, vi } from 'vitest'
import { DbAccountError, type DbAccountClient } from '../../src/lib/db-account.js'
import {
	commitDbAccountJourneyImport,
	dbImportCandidates,
	importDbAccountJourneys,
	journeyFingerprint,
	mergeDbAccountJourneys,
	prepareDbAccountJourneyImport,
	trackedJourneyFromVendo,
} from '../../src/lib/db-account-import.js'
import { defaultFareOptions } from '../../src/lib/types.js'
import type { TrackedJourney, TrackedLeg } from '../../src/lib/journeys.js'

const section = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
	startHalt: {
		name: 'Berlin Hbf',
		extId: '8011160',
		abfahrt: { sollzeit: '2026-08-12T08:00:00+02:00', echtzeit: '2026-08-12T08:05:00+02:00' },
	},
	zielHalt: {
		name: 'Muenchen Hbf',
		extId: '8000261',
		ankunft: { sollzeit: '2026-08-12T12:00:00+02:00', echtzeit: '2026-08-12T12:09:00+02:00' },
	},
	verkehrsmittel: { produktGattung: 'ICE', kategorie: 'ICE', name: 'ICE 691', nummer: '691' },
	...over,
})

const connection = (sections: Record<string, unknown>[] = [section()]): Record<string, unknown> => ({
	verbindungsAbschnitte: sections,
})

const orderDocument = (sections?: Record<string, unknown>[]): Record<string, unknown> => ({
	reise: { reiseInfos: { verbindung: connection(sections) } },
})

const savedDocument = (sections?: Record<string, unknown>[]): unknown => ({
	reiseDetails: { verbindung: connection(sections) },
})

const leg = (over: Partial<TrackedLeg> = {}): TrackedLeg => ({
	line: 'ICE 691',
	category: 'ICE',
	number: '691',
	from: 'Berlin Hbf',
	to: 'Muenchen Hbf',
	fromExtId: '8011160',
	toExtId: '8000261',
	departure: '2026-08-12T08:00:00+02:00',
	arrival: '2026-08-12T12:00:00+02:00',
	actualArrival: null,
	cancelled: false,
	...over,
})

const localJourney = (over: Partial<TrackedJourney> = {}): TrackedJourney => ({
	id: 'local-1',
	createdAt: 10,
	legs: [leg()],
	farePaidEur: 79.9,
	lastCheckedAt: 20,
	options: defaultFareOptions(),
	...over,
})

const client = (over: Partial<DbAccountClient> = {}): DbAccountClient => ({
	login: vi.fn(async () => undefined),
	hasSession: vi.fn(async () => true),
	logout: vi.fn(async () => undefined),
	loadIdentity: vi.fn(async () => null),
	loadBahnBonus: vi.fn(async () => ({
		subscribed: true, locked: false, bonusPoints: 0, statusPoints: 0, hasNoStatusLevel: true,
	})),
	loadJourneyOverview: vi.fn(async () => ({ orders: [], saved: [] })),
	loadOrderJourney: vi.fn(async () => null),
	loadSavedJourney: vi.fn(async () => null),
	...over,
})

describe('Vendo account journey conversion', () => {
	it('excludes a fully cancelled booking, but keeps partial cancellations and cancelled trains', () => {
		const cancelled = { ...orderDocument(), storniertStatus: 'STORNIERT' }
		const partial = { ...orderDocument(), storniertStatus: 'TEILWEISE_STORNIERT' }
		expect(trackedJourneyFromVendo(cancelled, 'db-account:order:A-1:K-1', 100)).toBeNull()
		expect(trackedJourneyFromVendo(partial, 'db-account:order:A-1:K-1', 100)).not.toBeNull()
		const cancelledTrain = orderDocument([section({ originCancelled: true })])
		expect(trackedJourneyFromVendo(cancelledTrain, 'db-account:order:A-1:K-1', 100)?.legs[0].cancelled).toBe(true)
	})

	it('maps train sections but drops walking sections', () => {
		const walking = section({
			typ: 'FUSSWEG',
			verkehrsmittel: { produktGattung: 'WALK', name: 'Walk' },
		})
		const journey = trackedJourneyFromVendo(
			orderDocument([walking, section()]),
			'db-account:order:A-1:K-1',
			100,
		)

		expect(journey?.legs).toHaveLength(1)
		expect(journey?.legs[0]).toMatchObject({
			line: 'ICE 691',
			category: 'ICE',
			number: '691',
			from: 'Berlin Hbf',
			to: 'Muenchen Hbf',
		})
	})

	it('keeps the useful booking facts the account response supplies', () => {
		const document = {
			reise: {
				standardInfos: { buchungsdatum: '2026-07-01T09:30:00+02:00' },
				reiseInfos: {
					angebotsname: 'Sparpreis',
					klasse: 'KLASSE_2',
					reisendenInformation: [{}, {}],
					reservierungen: [{ wagen: [{}] }],
					verbindung: connection(),
				},
			},
		}

		const journey = trackedJourneyFromVendo(
			document,
			'db-account:order:A-1:K-1',
			100,
		)

		expect(journey?.bookedAt).toBe(Date.parse('2026-07-01T09:30:00+02:00'))
		expect(journey?.booking).toEqual({
			offerName: 'Sparpreis',
			travelClass: 'second',
			travellerCount: 2,
			seatReservation: true,
		})
	})

	it('marks a DB Flexpreis as an existing flexible ticket', () => {
		const document = {
			reise: {
				reiseInfos: {
					angebotsname: 'Flexpreis',
					klasse: 'KLASSE_2',
					verbindung: connection(),
				},
			},
		}

		const journey = trackedJourneyFromVendo(document, 'db-account:order:A-1:K-1', 100)
		expect(journey?.existingTicket).toEqual({
			kind: 'flex', source: 'db-account', validity: 'db-booking', boughtWithDb: true,
		})
	})

	it('recognizes Flexpreis Europa but does not infer flexibility from a Sparpreis', () => {
		const withOffer = (offerName: string) => trackedJourneyFromVendo({
			reise: { reiseInfos: { angebotsname: offerName, verbindung: connection() } },
		}, `db-account:order:${offerName}`, 100)

		expect(withOffer('Flexpreis Europa')?.existingTicket?.kind).toBe('flex')
		expect(withOffer('Super Sparpreis')?.existingTicket).toBeUndefined()
	})

	it('does not treat a saved Flexpreis search as a purchased ticket', () => {
		const saved = trackedJourneyFromVendo({
			reise: { reiseInfos: { angebotsname: 'Flexpreis', verbindung: connection() } },
		}, 'db-account:saved:R-1', 100)

		expect(saved?.booking?.offerName).toBe('Flexpreis')
		expect(saved?.existingTicket).toBeUndefined()
	})

	it('keeps the reserved coach and seat for the leg it belongs to', () => {
		// Field names measured 2026-09-01 against a real DB-account response:
		// reservierungen[] carries zugnummer/kategorie and wagen[].nummer plus
		// DB's own seat wording in wagen[].plaetzeBeschreibung.
		const document = {
			reise: {
				reiseInfos: {
					klasse: 'KLASSE_2',
					reservierungen: [{
						anzahlPlaetze: 1,
						zugnummer: '691',
						kategorie: 'ICE',
						wagen: [{ nummer: '26', plaetzeBeschreibung: 'Platz 51, Fenster' }],
					}],
					verbindung: connection(),
				},
			},
		}

		const journey = trackedJourneyFromVendo(document, 'db-account:order:A-1:K-1', 100)

		expect(journey?.legs[0].reservation).toEqual({ coach: '26', seats: 'Platz 51, Fenster' })
		expect(journey?.booking?.seatReservation).toBe(true)
	})

	it('leaves the seat unknown when the reservation names another train', () => {
		const document = {
			reise: {
				reiseInfos: {
					reservierungen: [{
						zugnummer: '999',
						kategorie: 'ICE',
						wagen: [{ nummer: '3', plaetzeBeschreibung: 'Platz 12' }],
					}],
					verbindung: connection(),
				},
			},
		}

		const journey = trackedJourneyFromVendo(document, 'db-account:order:A-1:K-1', 100)

		expect(journey?.legs[0].reservation ?? null).toBeNull()
	})

	it('keeps DB own claim verdict, order number and validity', () => {
		// Field names measured 2026-09-01 against a real account response.
		const document = {
			reise: {
				standardInfos: {
					auftragsnummer: 'XW7Q2M',
					zeitlicheGueltigkeit: {
						ersterGeltungszeitpunkt: '2026-09-01T00:00:00+02:00',
						letzterGeltungszeitpunkt: '2026-09-02T03:00:00+02:00',
					},
				},
				reiseInfos: {
					fahrtrichtung: 'HINFAHRT',
					fgrInfo: { fgrMoeglich: true, antragIds: [], mehrfacheinreichungPossible: false },
					mobilitaetseingeschraenktereisendeInfo: { anzahlRollstuehle: 1 },
					verbindung: connection(),
				},
			},
		}

		const journey = trackedJourneyFromVendo(document, 'db-account:order:A-1:K-1', 100)

		expect(journey?.booking?.orderNumber).toBe('XW7Q2M')
		expect(journey?.booking?.validFrom).toBe('2026-09-01T00:00:00+02:00')
		expect(journey?.booking?.validUntil).toBe('2026-09-02T03:00:00+02:00')
		expect(journey?.booking?.direction).toBe('outbound')
		expect(journey?.booking?.wheelchairSpaces).toBe(1)
		expect(journey?.booking?.claim).toEqual({ possible: true, filedCount: 0, multipleAllowed: false })
	})

	it('counts an existing claim so the app never pushes a second one', () => {
		const document = {
			reise: {
				reiseInfos: {
					fgrInfo: { fgrMoeglich: true, antragIds: ['a-1'] },
					verbindung: connection(),
				},
			},
		}
		const journey = trackedJourneyFromVendo(document, 'db-account:order:A-1:K-1', 100)
		expect(journey?.booking?.claim?.filedCount).toBe(1)
	})

	it('leaves the claim unknown when DB says nothing about it', () => {
		const document = { reise: { reiseInfos: { verbindung: connection() } } }
		const journey = trackedJourneyFromVendo(document, 'db-account:order:A-1:K-1', 100)
		expect(journey?.booking?.claim).toBeUndefined()
		expect(journey?.booking?.direction).toBeUndefined()
	})

	it('keeps an explicit no-reservation answer distinct from an unknown answer', () => {
		const document = {
			reise: {
				reiseInfos: {
					klasse: 'KLASSE_2',
					reservierungen: [],
					verbindung: connection(),
				},
			},
		}

		const journey = trackedJourneyFromVendo(
			document,
			'db-account:order:A-1:K-1',
			100,
		)

		expect(journey?.booking?.seatReservation).toBe(false)
	})

	it('records an elapsed realtime arrival, never a future forecast', () => {
		const prognosisOnly = trackedJourneyFromVendo(
			orderDocument(),
			'db-account:order:A-1:K-1',
			100,
		)
		expect(prognosisOnly?.legs[0].actualArrival).toBeNull()

		const arrived = trackedJourneyFromVendo(
			orderDocument([section({ ezAnkunftsDatum: '2026-08-12T12:11:00+02:00' })]),
			'db-account:order:A-1:K-1',
			Date.parse('2026-08-12T12:15:00+02:00'),
		)
		expect(arrived?.legs[0].actualArrival).toBe('2026-08-12T12:11:00+02:00')
		const upcoming = trackedJourneyFromVendo(
			orderDocument([section({ ezAnkunftsDatum: '2026-08-12T12:11:00+02:00' })]),
			'db-account:order:A-1:K-1',
			Date.parse('2026-08-12T11:00:00+02:00'),
		)
		expect(upcoming?.legs[0].actualArrival).toBeNull()
	})

	it('supports the account Vendo section shape used by ticket and saved-reise details', () => {
		const accountSection = {
			abgangsOrt: { name: 'Berlin Hbf', evaNr: '8011160' },
			ankunftsOrt: { name: 'Muenchen Hbf', evaNr: '8000261' },
			abgangsDatum: '2026-08-12T08:00:00+02:00',
			ankunftsDatum: '2026-08-12T12:00:00+02:00',
			ezAnkunftsDatum: '2026-08-12T12:11:00+02:00',
			mitteltext: 'ICE 691',
			produktGattung: 'ICE',
			kategorie: 'ICE',
			zugNummer: '691',
			halte: [
				{ gleis: '1', ezGleis: '2' },
				{ gleis: '4', ezGleis: '5' },
			],
		}
		const journey = trackedJourneyFromVendo(
			savedDocument([accountSection]),
			'db-account:saved:saved-1',
			Date.parse('2026-08-12T12:15:00+02:00'),
		)

		expect(journey?.legs[0]).toMatchObject({
			fromExtId: '8011160',
			toExtId: '8000261',
			fromPlatform: '1',
			fromPlatformActual: '2',
			toPlatform: '4',
			toPlatformActual: '5',
			actualArrival: '2026-08-12T12:11:00+02:00',
		})
	})

	it('marks a leg cancelled when its realtime note explicitly says it is cancelled', () => {
		const cancelled = trackedJourneyFromVendo(
			orderDocument([section({
				echtzeitNotizen: [{ text: 'ICE 691 f\u00e4llt aus' }],
			})]),
			'db-account:order:A-1:K-1',
			100,
		)
		const genericNotice = trackedJourneyFromVendo(
			orderDocument([section({
				echtzeitNotizen: [{ text: 'Informationen zu Zugausf\u00e4llen' }],
			})]),
			'db-account:order:A-2:K-2',
			100,
		)

		expect(cancelled?.legs[0].cancelled).toBe(true)
		expect(genericNotice?.legs[0].cancelled).toBe(false)
	})

	it('rejects a connection with an incomplete ride section', () => {
		const malformed = section({ zielHalt: { name: 'Muenchen Hbf' } })
		expect(trackedJourneyFromVendo(
			orderDocument([malformed]),
			'db-account:order:A-1:K-1',
			100,
		)).toBeNull()
	})

	it('builds the same stable fingerprint for equivalent local and DB journeys', () => {
		const imported = trackedJourneyFromVendo(
			orderDocument(),
			'db-account:order:A-1:K-1',
			100,
		)
		expect(imported).not.toBeNull()
		expect(journeyFingerprint(imported as TrackedJourney)).toBe(journeyFingerprint(localJourney()))
	})

	it('includes every ridden leg so a different intermediate route is not a duplicate', () => {
		const viaLeipzig = localJourney({
			legs: [
				leg({
					to: 'Leipzig Hbf',
					toExtId: '8010205',
					arrival: '2026-08-12T09:10:00+02:00',
				}),
				leg({
					line: 'ICE 503',
					number: '503',
					from: 'Leipzig Hbf',
					fromExtId: '8010205',
					departure: '2026-08-12T09:20:00+02:00',
				}),
			],
		})
		const viaErfurt = localJourney({
			legs: [
				leg({
					to: 'Erfurt Hbf',
					toExtId: '8010101',
					arrival: '2026-08-12T09:10:00+02:00',
				}),
				leg({
					line: 'ICE 703',
					number: '703',
					from: 'Erfurt Hbf',
					fromExtId: '8010101',
					departure: '2026-08-12T09:20:00+02:00',
				}),
			],
		})

		expect(viaLeipzig.legs[0].departure).toBe(viaErfurt.legs[0].departure)
		expect(viaLeipzig.legs.at(-1)?.arrival).toBe(viaErfurt.legs.at(-1)?.arrival)
		expect(journeyFingerprint(viaLeipzig)).not.toBe(journeyFingerprint(viaErfurt))
	})

	it('uses category, number, planned times, and station-name fallback in each leg', () => {
		const base = localJourney({
			legs: [leg({ fromExtId: null, toExtId: null })],
		})
		const variants = [
			localJourney({ legs: [leg({ fromExtId: null, toExtId: null, from: 'Berlin Ostbahnhof' })] }),
			localJourney({ legs: [leg({ fromExtId: null, toExtId: null, to: 'Muenchen Ost' })] }),
			localJourney({ legs: [leg({ fromExtId: null, toExtId: null, departure: '2026-08-12T08:01:00+02:00' })] }),
			localJourney({ legs: [leg({ fromExtId: null, toExtId: null, arrival: '2026-08-12T12:01:00+02:00' })] }),
			localJourney({ legs: [leg({ fromExtId: null, toExtId: null, category: 'IC' })] }),
			localJourney({ legs: [leg({ fromExtId: null, toExtId: null, number: '690' })] }),
		]
		const fingerprint = journeyFingerprint(base)

		expect(variants.map(journeyFingerprint)).not.toContain(fingerprint)
	})
})

describe('DB account import merge', () => {
	it('marks an already imported cancelled booking without deleting its local data', async () => {
		const existing = trackedJourneyFromVendo(orderDocument(), 'db-account:order:A-1:K-1', 100)!
		existing.farePaidEur = 79.9
		const prepared = await prepareDbAccountJourneyImport(client({
			loadJourneyOverview: vi.fn(async () => ({ orders: [{ orderNumber: 'A-1', customerRequestIds: ['K-1'] }], saved: [] })),
			loadOrderJourney: vi.fn(async () => ({ ...orderDocument(), storniertStatus: 'STORNIERT' })),
		}), 100)
		const result = commitDbAccountJourneyImport([existing, localJourney()], prepared)
		expect(prepared.imported).toHaveLength(0)
		expect(result.journeys).toHaveLength(2)
		expect(result.journeys[0].source?.bookingCancelled).toBe(true)
		expect(result.journeys[0].farePaidEur).toBe(79.9)
		expect(result.journeys[1].source).toBeUndefined()
	})

	it('loads orders and saved journeys and deduplicates the same ride by fingerprint', async () => {
		const db = client({
			loadJourneyOverview: vi.fn(async () => ({
				orders: [{ orderNumber: 'A-1', customerRequestIds: ['K-1'] }],
				saved: [{ rkUuid: 'saved-1' }],
			})),
			loadOrderJourney: vi.fn(async () => orderDocument()),
			loadSavedJourney: vi.fn(async () => savedDocument()),
		})

		const result = await importDbAccountJourneys(db, [], 100)

		expect(result.journeys).toHaveLength(1)
		expect(result.imported).toHaveLength(2)
		expect(result.journeys[0].source).toMatchObject({
			kind: 'db-account',
			externalRef: 'db-account:order:A-1:K-1',
			externalRefs: [
				'db-account:order:A-1:K-1',
				'db-account:saved:saved-1',
			],
		})
		expect(result.summary).toMatchObject({
			orders: 1,
			saved: 1,
			added: 1,
			duplicates: 1,
			failed: 0,
			skipped: 0,
		})
	})

	it('keeps multi-leg journeys with different intermediate routes separate', async () => {
		const firstLeg = section({
			zielHalt: {
				name: 'Leipzig Hbf',
				extId: '8010205',
				ankunft: { sollzeit: '2026-08-12T09:10:00+02:00' },
			},
		})
		const secondLeg = section({
			startHalt: {
				name: 'Leipzig Hbf',
				extId: '8010205',
				abfahrt: { sollzeit: '2026-08-12T09:20:00+02:00' },
			},
			verkehrsmittel: { produktGattung: 'ICE', kategorie: 'ICE', name: 'ICE 503', nummer: '503' },
		})
		const otherFirstLeg = section({
			zielHalt: {
				name: 'Erfurt Hbf',
				extId: '8010101',
				ankunft: { sollzeit: '2026-08-12T09:10:00+02:00' },
			},
		})
		const otherSecondLeg = section({
			startHalt: {
				name: 'Erfurt Hbf',
				extId: '8010101',
				abfahrt: { sollzeit: '2026-08-12T09:20:00+02:00' },
			},
			verkehrsmittel: { produktGattung: 'ICE', kategorie: 'ICE', name: 'ICE 703', nummer: '703' },
		})
		const db = client({
			loadJourneyOverview: vi.fn(async () => ({
				orders: [{ orderNumber: 'A-1', customerRequestIds: ['K-1', 'K-2'] }],
				saved: [],
			})),
			loadOrderJourney: vi.fn(async (_order, request) => request === 'K-1'
				? orderDocument([firstLeg, secondLeg])
				: orderDocument([otherFirstLeg, otherSecondLeg])),
		})

		const result = await importDbAccountJourneys(db, [], 100)

		expect(result.journeys).toHaveLength(2)
		expect(result.summary).toMatchObject({ added: 2, duplicates: 0 })
	})

	it('preserves local observations, cancellation, fare, and search options', async () => {
		const local = localJourney({
			legs: [leg({ actualArrival: '2026-08-12T12:30:00+02:00', cancelled: true })],
		})
		const db = client({
			loadJourneyOverview: vi.fn(async () => ({
				orders: [{ orderNumber: 'A-1', customerRequestIds: ['K-1'] }],
				saved: [],
			})),
			loadOrderJourney: vi.fn(async () => orderDocument()),
		})

		const result = await importDbAccountJourneys(db, [local], 100)
		const [merged] = result.journeys

		expect(merged.id).toBe('local-1')
		expect(merged.createdAt).toBe(10)
		expect(merged.lastCheckedAt).toBe(20)
		expect(merged.farePaidEur).toBe(79.9)
		expect(merged.options).toEqual(local.options)
		expect(merged.legs[0].actualArrival).toBe('2026-08-12T12:30:00+02:00')
		expect(merged.legs[0].cancelled).toBe(true)
		expect(result.summary.added).toBe(0)
		expect(result.summary.duplicates).toBe(1)
	})

	it('refreshes booking facts without undoing an alternative the traveller took', async () => {
		const replacement = leg({
			line: 'ICE 579', number: '579', departure: '2026-08-12T10:30:00+02:00',
			arrival: '2026-08-12T13:00:00+02:00', actualArrival: '2026-08-12T13:10:00+02:00',
		})
		const local = localJourney({
			bookedLegs: [leg()],
			legs: [replacement],
			routeUpdatedAt: 900,
			routeChangeKind: 'disruption-rescue',
		})
		const result = await importDbAccountJourneys(client({
			loadJourneyOverview: vi.fn(async () => ({
				orders: [{ orderNumber: 'A-1', customerRequestIds: ['K-1'] }], saved: [],
			})),
			loadOrderJourney: vi.fn(async () => orderDocument()),
		}), [local], 1_000)

		expect(result.journeys).toHaveLength(1)
		expect(result.journeys[0].legs).toEqual([replacement])
		expect(result.journeys[0].bookedLegs?.[0].line).toBe('ICE 691')
		expect(result.journeys[0].routeUpdatedAt).toBe(900)
	})

	it('does not restore the imported timetable as a baseline after a Flex train choice', async () => {
		const replacement = leg({
			line: 'ICE 579', number: '579', departure: '2026-08-12T10:30:00+02:00',
			arrival: '2026-08-12T13:00:00+02:00',
		})
		const local = localJourney({
			legs: [replacement],
			routeUpdatedAt: 900,
			routeChangeKind: 'ticket-choice',
			existingTicket: {
				kind: 'flex', source: 'db-account', validity: 'db-booking', boughtWithDb: true,
			},
			source: {
				kind: 'db-account', externalRef: 'db-account:order:A-1:K-1',
				fingerprint: 'original',
			},
		})
		const document = {
			reise: { reiseInfos: { angebotsname: 'Flexpreis', verbindung: connection() } },
		}
		const result = await importDbAccountJourneys(client({
			loadJourneyOverview: vi.fn(async () => ({
				orders: [{ orderNumber: 'A-1', customerRequestIds: ['K-1'] }], saved: [],
			})),
			loadOrderJourney: vi.fn(async () => document),
		}), [local], 1_000)

		expect(result.journeys[0].legs).toEqual([replacement])
		expect(result.journeys[0].bookedLegs).toBeUndefined()
		expect(result.journeys[0].farePaidEur).toBe(79.9)
		expect(result.journeys[0].existingTicket?.source).toBe('db-account')
	})

	it('is idempotent and does not remove a journey missing from a later DB response', async () => {
		const populated = client({
			loadJourneyOverview: vi.fn(async () => ({
				orders: [{ orderNumber: 'A-1', customerRequestIds: ['K-1'] }],
				saved: [],
			})),
			loadOrderJourney: vi.fn(async () => orderDocument()),
		})
		const first = await importDbAccountJourneys(populated, [], 100)
		const second = await importDbAccountJourneys(populated, first.journeys, 200)
		const empty = await importDbAccountJourneys(client(), second.journeys, 300)

		expect(second.journeys).toEqual(first.journeys)
		expect(second.summary).toMatchObject({ added: 0, updated: 0, unchanged: 1 })
		expect(empty.journeys).toEqual(first.journeys)
	})

	it('counts malformed entries and per-entry request failures without losing good journeys', async () => {
		const db = client({
			loadJourneyOverview: vi.fn(async () => ({
				orders: [{ orderNumber: 'A-1', customerRequestIds: ['good', 'bad', 'failed'] }],
				saved: [],
			})),
			loadOrderJourney: vi.fn(async (_order, request) => {
				if (request === 'good') return orderDocument()
				if (request === 'failed') throw new Error('offline')
				return orderDocument([section({ zielHalt: null })])
			}),
		})

		const result = await importDbAccountJourneys(db, [], 100)

		expect(result.journeys).toHaveLength(1)
		expect(result.summary).toMatchObject({ added: 1, skipped: 1, failed: 1 })
	})

	it('counts an id that cannot be URI-encoded as one failure and imports the others', async () => {
		const loadOrderJourney = vi.fn(async () => orderDocument())
		const db = client({
			loadJourneyOverview: vi.fn(async () => ({
				orders: [{ orderNumber: 'A-1', customerRequestIds: ['K-1', '\ud800'] }],
				saved: [{ rkUuid: 'saved-1' }],
			})),
			loadOrderJourney,
			loadSavedJourney: vi.fn(async () => savedDocument()),
		})

		const prepared = await prepareDbAccountJourneyImport(db, 100)

		expect(loadOrderJourney).toHaveBeenCalledTimes(2)
		expect(prepared.imported.map(journey => journey.source?.externalRef)).toEqual([
			'db-account:order:A-1:K-1',
			'db-account:saved:saved-1',
		])
		expect(prepared.summary).toMatchObject({ orders: 2, saved: 1, skipped: 0, failed: 1 })
	})

	it.each(['order', 'saved'] as const)('rethrows an account 401 from a per-%s request', async kind => {
		const unauthorized = new DbAccountError('expired', 401)
		const db = client({
			loadJourneyOverview: vi.fn(async () => ({
				orders: kind === 'order' ? [{ orderNumber: 'A-1', customerRequestIds: ['K-1'] }] : [],
				saved: kind === 'saved' ? [{ rkUuid: 'saved-1' }] : [],
			})),
			loadOrderJourney: vi.fn(async () => { throw unauthorized }),
			loadSavedJourney: vi.fn(async () => { throw unauthorized }),
		})

		await expect(importDbAccountJourneys(db, [], 100)).rejects.toBe(unauthorized)
	})

	it('commits a prepared import against the latest local journey state', async () => {
		const db = client({
			loadJourneyOverview: vi.fn(async () => ({
				orders: [{ orderNumber: 'A-1', customerRequestIds: ['K-1'] }],
				saved: [],
			})),
			loadOrderJourney: vi.fn(async () => orderDocument()),
		})
		const prepared = await prepareDbAccountJourneyImport(db, 100)
		const preparedSummary = { ...prepared.summary }
		const changedDuringRequest = localJourney({
			farePaidEur: 109.9,
			legs: [leg({ actualArrival: '2026-08-12T12:45:00+02:00' })],
		})

		const committed = commitDbAccountJourneyImport([changedDuringRequest], prepared)
		const rebased = mergeDbAccountJourneys([changedDuringRequest], prepared.imported)

		expect(committed.journeys[0].id).toBe('local-1')
		expect(committed.journeys[0].farePaidEur).toBe(109.9)
		expect(committed.journeys[0].legs[0].actualArrival).toBe('2026-08-12T12:45:00+02:00')
		expect(rebased.journeys).toEqual(committed.journeys)
		expect(prepared.summary).toEqual(preparedSummary)
	})
})

describe('choosing bookings before they are committed (F9)', () => {
	const overview = client({
		loadJourneyOverview: vi.fn(async () => ({
			orders: [{ orderNumber: 'A-1', customerRequestIds: ['K-1', 'K-2'] }],
			saved: [{ rkUuid: 'saved-1' }],
		})),
		loadOrderJourney: vi.fn(async (_order, request) => request === 'K-1'
			? orderDocument()
			: orderDocument([section({
				startHalt: {
					name: 'Berlin Hbf', extId: '8011160',
					abfahrt: { sollzeit: '2026-09-15T08:00:00+02:00' },
				},
				zielHalt: {
					name: 'Muenchen Hbf', extId: '8000261',
					ankunft: { sollzeit: '2026-09-15T12:00:00+02:00' },
				},
				verkehrsmittel: { produktGattung: 'ICE', kategorie: 'ICE', name: 'ICE 1002', nummer: '1002' },
			})])),
		loadSavedJourney: vi.fn(async () => savedDocument()),
	})
	const NOW = Date.parse('2026-08-20T09:00:00+02:00')

	it('marks the bookings already in the list and the ones in the past', async () => {
		const prepared = await prepareDbAccountJourneyImport(overview, NOW)
		const candidates = dbImportCandidates(prepared, [localJourney()], NOW)

		expect(candidates.map(one => one.journey.source?.externalRef)).toEqual([
			'db-account:order:A-1:K-1', 'db-account:order:A-1:K-2', 'db-account:saved:saved-1',
		])
		// K-1 is the local journey by fingerprint; the saved trip is the same ride.
		expect(candidates.map(one => one.duplicate)).toEqual([true, false, true])
		expect(candidates.map(one => one.past)).toEqual([true, false, true])
	})

	it('commits only the chosen bookings and counts nothing else', async () => {
		const prepared = await prepareDbAccountJourneyImport(overview, NOW)
		const result = commitDbAccountJourneyImport([], prepared, ['db-account:order:A-1:K-2'])

		expect(result.journeys.map(one => one.legs[0].line)).toEqual(['ICE 1002'])
		expect(result.summary).toMatchObject({ added: 1, duplicates: 0, unchanged: 0 })
	})

	it('still commits everything when no choice is made (Profil path)', async () => {
		const prepared = await prepareDbAccountJourneyImport(overview, NOW)
		const result = commitDbAccountJourneyImport([], prepared)

		expect(result.journeys).toHaveLength(2)
		expect(result.summary).toMatchObject({ added: 2, duplicates: 1 })
	})
})
