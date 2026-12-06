import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import { OperatorRow } from '../../src/components/ConnectionPicker.js'
import { FareGrid } from '../../src/components/FareGrid.js'
import { FilterBar } from '../../src/components/FilterBar.js'
import { DTicketPanel, FareLadder, SplitPanel } from '../../src/components/TripPanels.js'
import { SellerCheckout, SellerPanel } from '../../src/components/TripSummary.js'
import { TravellerEditor } from '../../src/components/TravellerEditor.js'
import { WatchCard } from '../../src/components/WatchCard.js'
import { BackgroundSetup } from '../../src/components/BackgroundSetup.js'
import { SyncSettings } from '../../src/components/SyncSettings.js'
import type { SellerAuditOutcome } from '../../src/lib/seller-audit.js'
import type { SellerFareQuote, SellerQuoteRequest } from '../../src/lib/seller-quotes.js'
import {
	defaultFareOptions, emptyWatchState, noFilters, type Connection, type FareFilters, type Traveller,
} from '../../src/lib/types.js'
import type { OperatorProvider, OperatorTrip } from '../../src/lib/operators.js'

const provider = (id: string, name: string): OperatorProvider => ({
	id, name,
	serves: () => null,
	blocks: () => null,
	day: async () => [],
	bookingLink: () => ({ href: '', precision: 'route-day' }),
})

const PROVIDERS = [
	provider('flix', 'FlixTrain'),
	provider('westbahn', 'Westbahn'),
	provider('leo', 'Leo Express'),
	provider('govolta', 'GoVolta'),
]

const trip = (over: Partial<OperatorTrip>): OperatorTrip => ({
	id: 'operator-trip', providerId: 'operator', operator: 'Anderer Anbieter',
	departure: '2026-08-22T08:00:00+02:00', arrival: '2026-08-22T12:00:00+02:00',
	durationMs: 4 * 3600_000, price: 29.99, changes: 0,
	departureStation: 'Frankfurt (Main) S\u00fcd', arrivalStation: 'Prag Hbf',
	departureStopId: 'from', arrivalStopId: 'to',
	...over,
})

const dticketConnection: Connection = {
	departure: '2026-08-22T08:00:00+02:00',
	arrival: '2026-08-22T12:00:00+02:00',
	durationMs: 4 * 3600_000,
	changes: 0,
	price: 6,
	refreshToken: 'dticket-visual',
	legs: [],
	stopovers: [],
	occupancy: null,
	departureRealtime: null,
	arrivalRealtime: null,
	disruption: null,
	notices: [],
	hasPartialPrice: false,
	cancelled: false,
	runsOn: null,
}

const sellerOrigin = { identifiers: ['db:8011102'], displayName: 'Berlin Gesundbrunnen' }
const sellerDestination = { identifiers: ['db:5100065'], displayName: 'Warszawa Centralna' }
const sellerItinerary = { legs: [{
	mode: 'rail' as const,
	origin: sellerOrigin,
	destination: sellerDestination,
	departure: '2026-08-28T05:44:00+02:00',
	arrival: '2026-08-28T11:20:00+02:00',
	trainCategory: 'EC',
	trainNumber: '43',
}] }
const sellerRequest: SellerQuoteRequest = {
	origin: sellerOrigin,
	destination: sellerDestination,
	isoDay: '2026-08-28',
	travelClass: 'second',
	travellers: [{ type: 'ERWACHSENER', age: 30, bahncard: null, deutschlandTicket: false }],
	bikeCarriage: false,
	itinerary: sellerItinerary,
}
const sellerQuote = (
	id: string,
	name: string,
	amount: number,
	href: string,
	flexible: boolean,
): SellerFareQuote => ({
	id,
	providerId: id,
	seller: { id, name },
	operators: [{ id: 'pkp-intercity', name: 'PKP Intercity' }],
	fareName: flexible ? 'Flexpreis Europa' : 'Super Promo International',
	quotedFor: {
		origin: sellerOrigin,
		destination: sellerDestination,
		isoDay: sellerRequest.isoDay,
		travelClass: sellerRequest.travelClass,
	},
	itinerary: sellerItinerary,
	total: { amount, currency: 'EUR' },
	completeness: {
		partyTotal: 'complete', itinerary: 'complete',
		requiredFees: 'included', requiredAddOns: 'included',
	},
	terms: {
		trainBinding: flexible ? 'unbound' : 'bound',
		validity: { kind: flexible ? 'day' : 'itinerary' },
		refund: flexible ? 'permitted-free' : 'not-permitted',
		exchange: flexible ? 'permitted-free' : 'not-permitted',
		seatReservation: 'included',
		localTransit: 'not-included',
	},
	discounts: { bahnCard: 'not-applicable', deutschlandTicket: 'not-applicable' },
	booking: { href, precision: 'fare' },
})
const sellerReference = sellerQuote('db', 'Deutsche Bahn', 60, 'https://int.bahn.de/exact', true)
const sellerCandidate = sellerQuote('pkp', 'PKP Intercity', 45, 'https://ebilet.intercity.pl/exact', false)
const sellerSaving: NonNullable<SellerAuditOutcome['bestSaving']> = {
	quote: sellerCandidate,
	reference: sellerReference,
	savingEur: 15,
	percent: 25,
	approximate: false,
	rate: null,
	cardOrIssuerFxFeesExcluded: false,
	tradeoffs: [
		{ kind: 'refund', reference: 'permitted-free', candidate: 'not-permitted' },
		{ kind: 'exchange', reference: 'permitted-free', candidate: 'not-permitted' },
	],
}
const sellerOutcome: SellerAuditOutcome = {
	request: sellerRequest,
	reference: sellerReference,
	referenceState: 'available',
	providerResults: [{
		providerId: 'pkp',
		providerName: 'PKP Intercity',
		result: { kind: 'success', quotes: [sellerCandidate] },
	}],
	savings: [sellerSaving],
	bestSaving: sellerSaving,
	coverage: [],
	providerFailures: [],
}

/** A tapped price alert, on the day it named (P4): the found line, one hand-off. */
const ALERT_NOW = Date.parse('2026-09-14T07:15:00+02:00')
const alertWatch = {
	...emptyWatchState(),
	id: 'fixture-alert',
	origin: { id: 'A=1@O=M\u00fcnchen Hbf@', extId: '8000261', name: 'M\u00fcnchen Hbf' },
	destination: { id: 'A=1@O=Berlin Hbf@', extId: '8011160', name: 'Berlin Hbf' },
	options: { ...defaultFareOptions(), travellers: [{ type: 'ERWACHSENER' as const, bahncard: 'BC25_2' as const }] },
	filters: noFilters(),
	threshold: 16.99,
	days: 1,
	dates: ['2026-09-15'],
	createdAt: ALERT_NOW - 7 * 86_400_000,
	lastCheckedAt: ALERT_NOW - 60_000,
	observations: {
		'2026-09-15': [
			{ at: ALERT_NOW - 3 * 86_400_000, price: 17.99, connection: null },
			{
				at: ALERT_NOW - 60_000,
				price: 15.99,
				connection: {
					departure: '2026-09-15T08:29:00+02:00', arrival: '2026-09-15T12:03:00+02:00',
					durationMs: 12_840_000, changes: 0, lines: ['ICE 1005'], occupancy: 2, disruption: null,
				},
			},
		],
	},
}

const requestedFixture = new URLSearchParams(globalThis.location.search).get('fixture')
const showFixture = (name: string): boolean => requestedFixture === null || requestedFixture === name

const ComponentFixture = () => {
	const [travellers, setTravellers] = useState<Traveller[]>([{
		type: 'JUGENDLICHER', age: 18, bahncard: null, deutschlandTicket: true,
	}])
	const [filters, setFilters] = useState<FareFilters>(noFilters())

	return (
		<main className="page" style={{ maxWidth: 900, padding: 16 }}>
			{showFixture('age') && <section className="card" data-fixture="age">
				<h2>Reisende</h2>
				<TravellerEditor travellers={travellers} onChange={setTravellers} />
			</section>}

			{showFixture('providers') && <section className="card" data-fixture="providers">
				<h2>Anbieterfilter</h2>
				<FilterBar filters={filters} operators={PROVIDERS} onChange={setFilters} />
			</section>}

			{showFixture('classes') && <section className="card" data-fixture="classes">
				<h2>Klassen bei Anbietern</h2>
				<ul className="connections">
					<OperatorRow
						providerName="Leo Express"
						trip={trip({
							id: 'leo-business', providerId: 'leo', operator: 'Leo Express',
							className: 'Business bei Leo Express',
						})}
						dbCheapest={55}
						selected={false}
						onSelect={() => {}}
					/>
					<OperatorRow
						providerName="GoVolta"
						trip={trip({
							id: 'govolta-premium', providerId: 'govolta', operator: 'GoVolta',
							className: 'Premium bei GoVolta', departureStation: 'Amsterdam Centraal',
						})}
						dbCheapest={55}
						selected
						onSelect={() => {}}
					/>
				</ul>
			</section>}

			{showFixture('approximate-operator') && (
				<section className="card" data-fixture="approximate-operator">
					<h2>Nachtzug</h2>
					<ul className="connections">
						<OperatorRow
							providerName={'Sn\u00e4llt\u00e5get'}
							trip={trip({
								id: 'snalltaget-stockholm',
								providerId: 'snalltaget',
								operator: 'Sn\u00e4llt\u00e5get',
								price: 45.03,
								originalPrice: { amount: 499, currency: 'SEK' },
								priceApproximation: {
									source: 'ECB', observedOn: '2026-08-24', unitsPerEuro: 11.08,
									cardOrIssuerFxFeesExcluded: true,
								},
								departureStation: 'Berlin Hbf', arrivalStation: 'Stockholm Central',
							})}
							dbCheapest={69.99}
							selected={false}
							onSelect={() => {}}
						/>
					</ul>
				</section>
			)}

			{showFixture('provider-calendar') && (
				<section className="card" data-fixture="provider-calendar">
					<h2>G&uuml;nstigster Reisetag</h2>
					<FareGrid
						cells={Array.from({ length: 7 }, (_, index) => ({
							isoDay: `2026-09-${String(14 + index).padStart(2, '0')}`,
							past: false,
							resolved: true,
							price: index === 2 ? null : 69.99 + index * 5,
							durationMs: 5 * 3600_000,
							changes: index % 2,
							partial: false,
						}))}
						operatorFares={{
							'2026-09-15': trip({
								id: 'mav-calendar', providerId: 'mav', operator: 'M\u00c1V', price: 51,
							}),
							'2026-09-16': trip({
								id: 'snalltaget-calendar', providerId: 'snalltaget', operator: 'Sn\u00e4llt\u00e5get',
								price: 45.03,
								originalPrice: { amount: 499, currency: 'SEK' },
								priceApproximation: {
									source: 'ECB', observedOn: '2026-08-24', unitsPerEuro: 11.08,
									cardOrIssuerFxFeesExcluded: true,
								},
							}),
						}}
						selectedDay="2026-09-16"
						onOpenDay={() => {}}
					/>
				</section>
			)}

			{showFixture('split') && <section className="card" data-fixture="split">
				<h2>D-Ticket und Split-Ticket</h2>
				<SplitPanel
					state={{
						kind: 'ready',
						value: {
							originalPrice: 120, candidatesChecked: 2, stopsTotal: 2,
							options: [{
								vias: ['Halle (Saale) Hbf'], total: 70, saving: 50, allTransfers: true,
								segments: [{
									from: 'Berlin Hbf', to: 'Halle (Saale) Hbf',
									fromId: 'berlin', toId: 'halle',
									departure: '2026-08-22T08:00:00+02:00',
									arrival: '2026-08-22T09:10:00+02:00',
									regularPrice: 40, price: 20, deutschlandTicketCoveredTravellers: 1,
								}, {
									from: 'Halle (Saale) Hbf', to: 'M\u00fcnchen Hbf',
									fromId: 'halle', toId: 'muenchen',
									departure: '2026-08-22T09:15:00+02:00',
									arrival: '2026-08-22T12:30:00+02:00',
									regularPrice: 50, price: 50, deutschlandTicketCoveredTravellers: 0,
								}],
							}],
						},
					}}
					options={{
						firstClass: false,
						travellers,
						products: ['ICE', 'EC_IC', 'IR', 'REGIONAL', 'SBAHN'],
						bikeCarriage: false, deutschlandTicketOnly: false,
						maxTransfers: null, minTransferMinutes: null, via: [], arriveBy: false,
					}}
					ownsDeutschlandTicket
				/>
			</section>}

			{/* PR3: the two things a phone can get wrong, as the Profil sheet shows them. */}
			{showFixture('profil-notifications') && (
				<section className="sheet-body" data-fixture="profil-notifications">
					<BackgroundSetup
						background={{ platform: 'android', state: 'restricted', powerSaveMode: false }}
						permission="denied"
						test={{ run: () => {}, busy: false, report: { kind: 'warn', text: 'Pr\u00fcfung ohne Antwort; Preise neu geladen.' } }}
						onRequestPermission={() => {}}
						onOpenSettings={async () => true}
						onOpenGuide={() => {}}
					/>
				</section>
			)}

			{/* PR5: DB account and iCloud, connected and on. */}
			{showFixture('profil-data') && (
				<section className="sheet-body" data-fixture="profil-data">
					<SyncSettings
						platform="ios"
						iCloud={{ enabled: true, phase: 'idle', lastSyncedAt: Date.parse('2026-08-18T09:12:00+02:00'), message: null }}
						db={{
							phase: 'signedIn',
							identity: 'max@example.com',
							summary: { imported: 2, total: 2, failed: 0, completedAt: Date.parse('2026-08-18T09:12:00+02:00') },
							message: null,
						}}
						bahnBonus={{ load: async () => ({
							subscribed: true, locked: false, bonusPoints: 0, statusPoints: 0, hasNoStatusLevel: true,
						}) }}
						onEnableICloud={() => {}}
						onRetryICloud={() => {}}
						onDbLogin={() => {}}
						onDbRefresh={() => {}}
						onDbLogout={() => {}}
					/>
				</section>
			)}

			{showFixture('today-empty') && <section className="card" data-fixture="today-empty">
				<h2>Heute &middot; ab jetzt</h2>
				<FareGrid
					cells={[
						{ isoDay: '2026-08-18', past: false, resolved: true, fromNow: true, price: null },
						...Array.from({ length: 6 }, (_, index) => ({
							isoDay: `2026-08-${String(19 + index).padStart(2, '0')}`,
							past: false, skipped: true,
						})),
					]}
					onOpenDay={() => {}}
				/>
				<p className="muted">Heute keine buchbare Verbindung mehr.</p>
				<button type="button" className="is-quiet">Jetzt pr&uuml;fen</button>
			</section>}

			{showFixture('dticket-purchase') && <section className="card" data-fixture="dticket-purchase">
				<h2>Sparpotenzial</h2>
				<DTicketPanel
					offer={{
						kind: 'ready',
						value: {
							connection: dticketConnection,
							price: 6,
							reference: 149,
							saving: 143,
							partial: false,
							covered: false,
							purchase: {
								ticketsNeeded: 2,
								purchaseCost: 126,
								fareAfterPurchase: 6,
								total: 132,
								saving: 17,
								// 126 EUR of tickets against 143 EUR saved per trip: this trip pays it off.
								tripsToPayOff: 1,
							},
						},
					}}
					covered={{ kind: 'idle' }}
					coveredHref={() => '#'}
				/>
			</section>}

			{showFixture('alert') && <section data-fixture="alert">
				<WatchCard
					watch={alertWatch}
					today="2026-09-14"
					now={ALERT_NOW}
					ownsDeutschlandTicket={false}
					layout="pane"
					markedDay="2026-09-15"
					onRemove={() => {}}
					onPatch={() => {}}
					onClone={() => {}}
				/>
			</section>}

			{showFixture('seller-fare') && <section className="card" data-fixture="seller-fare">
				<h2>Sparpotenzial</h2>
				<h3>Gleiche Fahrt g&uuml;nstiger woanders buchen</h3>
				<SellerPanel state={{ kind: 'ready', value: sellerOutcome }} onRetry={() => {}} />
				<SellerCheckout outcome={sellerOutcome} checkout={null} />
			</section>}
			{showFixture('bahncard-fares') && <section className="card" data-fixture="bahncard-fares">
				<h2>Alle Tarife</h2>
				<FareLadder state={{ kind: 'ready', value: [
					{ name: 'Super Sparpreis', price: 14.99, bahncardSaving: 5, bahncardRequirement: 'BahnCard 25' },
					{ name: 'Sparpreis', price: 18.74, bahncardSaving: 6.25, bahncardRequirement: 'BahnCard 25' },
					{ name: 'Super Sparpreis', price: 19.99, bahncardSaving: null },
					{ name: 'Sparpreis', price: 24.99, bahncardSaving: null },
				].map(offer => ({
					...offer, firstClass: false, partial: false, isBahnCardOffer: false,
					requiresSecondClassTicket: false,
					conditions: ['Zugbindung', offer.name === 'Super Sparpreis'
						? 'Stornierung ausgeschlossen' : 'Stornierung vor 1. Geltungstag kostenpflichtig', 'Kein City-Ticket'],
				})) }} hasBahnCard firstClass={false} />
			</section>}
		</main>
	)
}

createRoot(document.getElementById('root') as HTMLElement).render(<ComponentFixture />)
