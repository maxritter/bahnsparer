// Defensive readers for SNCF Connect JSON and its display text. Every reader
// returns null for anything it cannot read exactly.

import type { SellerProviderFailure } from './seller-quotes.js'
import { ISO_INSTANT } from './seller-sncf-values.js'

const MAX_EUR = 10_000
/** DB labels the measured Germany-France ICE services as RHI; SNCF returns ICE. */
const DB_SNCF_ICE_LABELS: ReadonlySet<string> = new Set(['rhi', 'ice'])

export interface Failure {
	kind: 'failure'
	failure: SellerProviderFailure
}

export const failure = (code: SellerProviderFailure['code'], retryable: boolean): Failure =>
	({ kind: 'failure', failure: { code, retryable, message: null } })

export const objectValue = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null

export const stringValue = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

export const integer = (value: unknown): number | null =>
	typeof value === 'number' && Number.isSafeInteger(value) ? value : null

export const booleanValue = (value: unknown): boolean | null =>
	typeof value === 'boolean' ? value : null

export const isAbsent = (value: unknown): value is null | undefined => value === undefined || value === null

/** The only element of a one-element array, when it is an object. */
export const onlyObject = (value: unknown): Record<string, unknown> | null =>
	Array.isArray(value) && value.length === 1 ? objectValue(value[0]) : null

export const boundedText = (value: string | null, maximum = 180): string | null =>
	value !== null && value.length <= maximum ? value : null

export const validInstant = (value: string | null | undefined): value is string =>
	typeof value === 'string' && ISO_INSTANT.test(value) && Number.isFinite(Date.parse(value))

export const folded = (value: string): string => value.normalize('NFKD')
	.replaceAll(/[\u0300-\u036f]/g, '')
	.replaceAll(/[\u2018\u2019]/g, "'")
	.replaceAll(/\s+/g, ' ')
	.trim()
	.toLowerCase()

export const normalizedTrain = (value: string): string => folded(value).replaceAll(/[^a-z0-9]/g, '')

const iceLabelPair = (left: string, right: string): boolean =>
	left !== right && DB_SNCF_ICE_LABELS.has(left) && DB_SNCF_ICE_LABELS.has(right)

/** DB labels the measured Germany-France ICE services as RHI; SNCF returns ICE. */
export const sncfTrainCategoriesEquivalent = (left: string, right: string): boolean => {
	const normalizedLeft = normalizedTrain(left)
	const normalizedRight = normalizedTrain(right)
	return normalizedLeft === normalizedRight || iceLabelPair(normalizedLeft, normalizedRight)
}

export const trainNumber = (value: unknown): string | null => {
	const raw = stringValue(value)
	if (!raw) {
		return null
	}
	const normalized = raw.replace(/^n\s*[\u00b0o.]?\s*/i, '').trim()
	return /^[A-Za-z0-9 -]{1,30}$/.test(normalized) ? normalized : null
}

export const euroAmount = (value: unknown): number | null => {
	const raw = stringValue(value)
	if (!raw) {
		return null
	}
	const normalized = raw.replaceAll(/[\u00a0\u202f]/g, ' ').trim()
	const match = /^(\d{1,4}(?:[ .]\d{3})*(?:[,.]\d{1,2})?)\s*(?:\u20ac|EUR)$/.exec(normalized)
	if (!match?.[1]) {
		return null
	}
	const amount = Number(match[1].replaceAll(/[ .](?=\d{3}(?:\D|$))/g, '').replace(',', '.'))
	return Number.isFinite(amount) && amount > 0 && amount <= MAX_EUR
		? Number(amount.toFixed(2))
		: null
}
