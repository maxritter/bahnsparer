import { samePhysicalConnection } from '../lib/dticket.js'
import type { Connection, FareOptions } from '../lib/types.js'

/**
 * DB can expose one physical journey under two product aliases, for example
 * IC 184 and RE 50184 with the same times, changes and fare. The train labels
 * therefore belong to the UI identity as well: otherwise React reuses the
 * removed alias row and can leave its old "Gewaehlt" state on screen.
 */
export const connectionKey = (connection: Connection): string => JSON.stringify([
	connection.departure,
	connection.arrival,
	connection.changes,
	connection.price,
	connection.firstClass,
	connection.legs.map(item => [
		item.from,
		item.to,
		item.departure,
		item.arrival,
		item.line,
		item.product,
		item.category,
		item.number,
	]),
])

/**
 * A choice that came from a comparison request rather than from this list:
 * another class, another station, or a paid fare on a D-Ticket-only day.
 */
export const loadedSeparately = (selected: Connection, options: FareOptions): boolean => {
	if (selected.endpoints !== undefined) {
		return true
	}
	if (selected.firstClass === true && !options.firstClass) {
		return true
	}
	return options.deutschlandTicketOnly === true && selected.deutschlandTicketCovered !== true
}

const bothFirstClass = (left: Connection, right: Connection): boolean =>
	left.firstClass === true && right.firstClass === true

const bothCovered = (left: Connection, right: Connection): boolean =>
	left.deutschlandTicketCovered === true && right.deutschlandTicketCovered === true

/**
 * Whether a listed row is the traveller's choice: the same row, or the same
 * physical train in first class or under the D-Ticket, whose price the list
 * may state differently.
 */
export const sameChoice = (candidate: Connection, selected: Connection): boolean => {
	if (connectionKey(candidate) === connectionKey(selected)) {
		return true
	}
	return (bothFirstClass(selected, candidate) || bothCovered(selected, candidate)) &&
		samePhysicalConnection(candidate, selected)
}

const priceOrLast = (connection: Connection): number => connection.price ?? Number.POSITIVE_INFINITY

/** Cheapest first, the shorter journey breaking a tie; unpriced rows last. */
export const byPriceThenDuration = (left: Connection, right: Connection): number =>
	(priceOrLast(left) - priceOrLast(right)) || (left.durationMs - right.durationMs)

/** A complete fare with an amount: the only kind a comparison may rank. */
export const isCompletelyPriced = (connection: Connection): connection is Connection & { price: number } =>
	connection.hasPartialPrice === false && typeof connection.price === 'number'

/** The same physical train with a complete fare. */
export const isCompleteSameTrain = (candidate: Connection, choice: Connection): boolean =>
	candidate.hasPartialPrice === false && samePhysicalConnection(candidate, choice)

/** The same physical train at the same price. */
export const sameFare = (left: Connection, right: Connection): boolean =>
	samePhysicalConnection(left, right) && left.price === right.price

/** The chosen row at its verified total, when that total differs from the price it was chosen at. */
export const repricedSelection = (
	selected: Connection | null,
	raw: Connection | null,
	price: number | null,
): Connection | null => {
	if (!selected || !raw || price === null) {
		return null
	}
	return selected.price === price ? null : { ...raw, price }
}

/** Whether the traveller chose this train at its own (not D-Ticket) fare. */
export const choseUncoveredTrain = (selected: Connection | null, row: Connection | null): boolean => {
	if (!selected || !row || selected.deutschlandTicketCovered === true) {
		return false
	}
	return samePhysicalConnection(selected, row)
}

/** A complete fare's amount; a partial one is no price to compare with. */
export const completePrice = (connection: Connection | null): number | null =>
	connection?.hasPartialPrice === false ? connection.price : null

/**
 * The second-class fare the first-class row is measured against: the same
 * train when the list has it complete, otherwise the chosen second-class train.
 */
export const comparisonTarget = (sameTrain: Connection | null, selection: Connection | null): Connection | null => {
	if (sameTrain && isCompletelyPriced(sameTrain)) {
		return sameTrain
	}
	if (selection && isCompletelyPriced(selection) && selection.firstClass !== true) {
		return selection
	}
	return null
}

export const comparisonReferenceKind = (
	against: Connection | null,
	sameTrain: Connection | null,
): 'same-train' | 'selection' | 'cheapest' => {
	if (!against) {
		return 'cheapest'
	}
	return against === sameTrain ? 'same-train' : 'selection'
}

/** The row is the choice, or the same physical train chosen in first class. */
export const isChosenFirstClass = (selected: Connection | null, row: Connection): boolean => {
	if (!selected) {
		return false
	}
	return connectionKey(selected) === connectionKey(row) ||
		(selected.firstClass === true && samePhysicalConnection(selected, row))
}

/** The same physical train, chosen in first class and listed in first class. */
export const isChosenFirstClassTrain = (selected: Connection | null, row: Connection): boolean =>
	selected !== null && bothFirstClass(selected, row) && samePhysicalConnection(selected, row)
