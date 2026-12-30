// Parsing of Trenitalia's ticket/solutions response into exact candidates.
// Final fares and live cart proofs are read in seller-trenitalia-fare.ts.

import type { SellerItinerary, SellerStationIdentity } from './seller-match.js'
import type { SellerFareTerms, SellerOperatorIdentity } from './seller-quotes.js'
import type { TrenitaliaBookingTrain } from './seller-trenitalia.js'

export interface RawMoney {
	currency?: string
	amount?: number
	indicative?: boolean
}

export interface RawTrain {
	description?: string
	trainCategory?: string
	acronym?: string
	denomination?: string
	name?: string
}

export interface RawNode {
	id?: string
	origin?: string
	destination?: string
	departureTime?: string
	arrivalTime?: string
	train?: RawTrain
}

export interface RawOffer {
	offerId?: number
	serviceId?: number
	serviceName?: string
	name?: string
	description?: string
	price?: RawMoney
	status?: string
	selected?: boolean
	selecteable?: boolean
	offerKeys?: string[]
}

export interface RawService {
	id?: number
	name?: string
	offers?: RawOffer[]
}

export interface RawGrid {
	id?: string
	selectedOfferId?: number
	selectedServiceId?: number
	services?: RawService[]
}

export interface RawSolution {
	id?: string
	origin?: string
	destination?: string
	departureTime?: string
	arrivalTime?: string
	status?: string
	price?: RawMoney
	trains?: RawTrain[]
	nodes?: RawNode[]
}

export interface RawSolutionEnvelope {
	solution?: RawSolution
	grids?: RawGrid[]
}

export interface RawReservationSolution {
	id?: string
	price?: RawMoney
}

export interface RawReservationResponse {
	solutions?: RawReservationSolution[]
}

export interface RawCartOfferSummary {
	serviceId?: number
	serviceName?: string
	offerId?: number
	offerName?: string
	price?: RawMoney
	seatInfo?: unknown[]
}

export interface RawCartOfferContainer {
	offerSummaryViews?: RawCartOfferSummary[]
}

export interface RawCartNodeSummary {
	nodeView?: RawNode
	price?: RawMoney
	offerContainerSummaryViews?: RawCartOfferContainer[]
}

export interface RawCartSolutionSummary {
	originId?: number
	destinationId?: number
	departureTime?: string
	arrivalTime?: string
	adults?: number
	children?: number
	totalPrice?: RawMoney
}

export interface RawCartSolutionContainer {
	id?: string
	totalPrice?: RawMoney
	solutionSummary?: RawCartSolutionSummary
	nodeSummaries?: RawCartNodeSummary[]
	otherServices?: {
		additionalFees?: unknown[]
	}
}

export interface RawCartResponse {
	status?: string
	totalPrice?: RawMoney
	solutionContainers?: RawCartSolutionContainer[]
}

export interface Candidate {
	solutionId: string
	nodeIds: string[]
	itinerary: SellerItinerary
	trains: TrenitaliaBookingTrain[]
	operators: SellerOperatorIdentity[]
}

export interface SelectedGridOffer {
	nodeId: string
	offerId: number
	serviceId: number
	offerKey: string | null
	offerName: string
	serviceName: string
	amount: number
	indicative: boolean
	defaultSelected: boolean
	terms: SellerFareTerms
}

export interface FinalFare {
	name: string
	serviceName: string
	amount: number
	indicative: boolean
	terms: SellerFareTerms
	selected: readonly SelectedGridOffer[]
}

export type ReturnedStationResolver = (name: string) => SellerStationIdentity | null

const SALEABLE = 'SALEABLE'
export const NOT_PERMITTED = 'not-permitted'

export const nonEmpty = (value: string | undefined): string | null => {
	const trimmed = value?.trim()
	return trimmed || null
}

const isEuro = (currency: string | undefined): boolean => currency === '\u20ac' || currency === 'EUR'

export const eur = (money: RawMoney | undefined, final: boolean): number | null => {
	const amount = money?.amount
	if (!money || !isEuro(money.currency)) {
		return null
	}
	if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
		return null
	}
	if (final && money.indicative !== false) {
		return null
	}
	return Number(amount.toFixed(2))
}

const station = (name: string | undefined, resolve: ReturnedStationResolver): SellerStationIdentity | null => {
	const present = nonEmpty(name)
	return present ? resolve(present) : null
}

const TRENITALIA_BRAND = /Trenitalia|Frecciarossa|Frecciargento|Frecciabianca|Intercity|EuroCity|Eurocity|Regionale|Regionaler Schnellzug|Regional-Express/i

const operatorFrom = (train: RawTrain): SellerOperatorIdentity | null => {
	const label = nonEmpty(train.denomination) ?? nonEmpty(train.description)
	if (!label) {
		return null
	}
	if (/DB AG/i.test(label)) {
		return { id: 'db-fernverkehr', name: 'DB Fernverkehr' }
	}
	if (/\u00d6BB|OEBB/i.test(label)) {
		return { id: 'oebb', name: '\u00d6BB' }
	}
	if (/SBB/i.test(label)) {
		return { id: 'sbb', name: 'SBB' }
	}
	if (/TRENORD/i.test(label)) {
		return { id: 'trenord', name: 'Trenord' }
	}
	if (TRENITALIA_BRAND.test(label)) {
		return { id: 'trenitalia-operating', name: 'Trenitalia' }
	}
	return null
}

interface ParsedLeg {
	nodeId: string
	leg: SellerItinerary['legs'][number]
	bookingTrain: TrenitaliaBookingTrain
	operator: SellerOperatorIdentity | null
}

const trainTexts = (train: RawTrain | undefined): { category: string, number: string } | null => {
	const category = nonEmpty(train?.acronym)
	const number = nonEmpty(train?.name)
	return category && number ? { category, number } : null
}

const nodeTexts = (node: RawNode | undefined) => {
	const nodeId = nonEmpty(node?.id)
	const originName = nonEmpty(node?.origin)
	const destinationName = nonEmpty(node?.destination)
	const departure = nonEmpty(node?.departureTime)
	const arrival = nonEmpty(node?.arrivalTime)
	if (!nodeId || !originName || !destinationName) {
		return null
	}
	return departure && arrival ? { nodeId, originName, destinationName, departure, arrival } : null
}

const parsedLeg = (
	node: RawNode | undefined,
	train: RawTrain | undefined,
	resolve: ReturnedStationResolver,
): ParsedLeg | null => {
	const trainText = trainTexts(train)
	const nodeText = nodeTexts(node)
	const origin = station(node?.origin, resolve)
	const destination = station(node?.destination, resolve)
	if (!train || !trainText || !nodeText) {
		return null
	}
	if (!origin || !destination) {
		return null
	}
	const { category, number } = trainText
	const { nodeId, originName, destinationName, departure, arrival } = nodeText
	return {
		nodeId,
		leg: {
			mode: 'rail', origin, destination, departure, arrival,
			trainCategory: category, trainNumber: number,
		},
		bookingTrain: { originName, destinationName, departure, arrival, category, number },
		operator: operatorFrom(train),
	}
}

export const selectedOffer = (grid: RawGrid | undefined): { service?: RawService, offer?: RawOffer } => {
	const service = grid?.services?.find(candidate => candidate.id === grid.selectedServiceId)
	const offer = service?.offers?.find(candidate => candidate.offerId === grid?.selectedOfferId)
	return { service, offer }
}

export const isSaleableOffer = (offer: RawOffer | undefined): offer is RawOffer =>
	offer?.status === SALEABLE && offer.selecteable !== false

export const offerServiceName = (offer: RawOffer | undefined, service: RawService | undefined): string | null =>
	nonEmpty(offer?.serviceName) ?? nonEmpty(service?.name)

export const hasIntegerIds = (offer: RawOffer): boolean =>
	Number.isInteger(offer.offerId) && Number.isInteger(offer.serviceId)

export const firstOfferKey = (offer: RawOffer): string | null => {
	const keys = offer.offerKeys
	if (!Array.isArray(keys) || keys.length === 0) {
		return null
	}
	return nonEmpty(keys[0])
}

/** True when a node has a grid with at least one saleable priced offer. */
const nodeHasSaleableGrid = (node: RawNode, grids: readonly RawGrid[]): boolean => {
	const grid = grids.find(candidate => candidate.id === node.id)
	if (!grid || !Array.isArray(grid.services)) {
		return false
	}
	return grid.services.some(service =>
		(service.offers ?? []).some(offer =>
			isSaleableOffer(offer) && nonEmpty(offer.name) !== null &&
			offerServiceName(offer, service) !== null && hasIntegerIds(offer) &&
			eur(offer.price, false) !== null,
		),
	)
}

const hasCompleteGrids = (envelope: RawSolutionEnvelope, nodes: readonly RawNode[]): boolean => {
	const grids = envelope.grids ?? []
	return grids.length === nodes.length && nodes.every(node => nodeHasSaleableGrid(node, grids))
}

const isSaleableSolution = (solution: RawSolution | undefined, nodes: readonly RawNode[], trains: readonly RawTrain[]): boolean =>
	solution?.status === SALEABLE && nodes.length > 0 && nodes.length === trains.length

const addOperator = (operators: SellerOperatorIdentity[], operator: SellerOperatorIdentity | null): void => {
	if (operator && !operators.some(candidate => candidate.id === operator.id)) {
		operators.push(operator)
	}
}

export const candidateFrom = (
	envelope: RawSolutionEnvelope,
	resolve: ReturnedStationResolver,
	requireCompleteInitialFare = true,
): Candidate | null => {
	const solution = envelope.solution
	const solutionId = nonEmpty(solution?.id)
	const nodes = solution?.nodes ?? []
	const trains = solution?.trains ?? []
	if (!solutionId || !isSaleableSolution(solution, nodes, trains)) {
		return null
	}
	const nodeIds: string[] = []
	const itineraryLegs: SellerItinerary['legs'][number][] = []
	const bookingTrains: TrenitaliaBookingTrain[] = []
	const operators: SellerOperatorIdentity[] = []
	for (let index = 0; index < nodes.length; index++) {
		const parsed = parsedLeg(nodes[index], trains[index], resolve)
		if (!parsed || (requireCompleteInitialFare && !parsed.operator)) {
			return null
		}
		nodeIds.push(parsed.nodeId)
		itineraryLegs.push(parsed.leg)
		bookingTrains.push(parsed.bookingTrain)
		addOperator(operators, parsed.operator)
	}
	if (requireCompleteInitialFare && !hasCompleteGrids(envelope, nodes)) {
		return null
	}
	return {
		solutionId,
		nodeIds,
		itinerary: { legs: itineraryLegs },
		trains: bookingTrains,
		operators,
	}
}
