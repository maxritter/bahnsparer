// Benchmark configuration and sample days for operator-discovery-benchmark-collect.ts.

import type { Station } from '../src/lib/types.js'

export interface DiscoveryRouteConfig {
	origin: Station
	destination: Station
	target: number
	days?: string[]
}

export interface DiscoveryProviderConfig {
	id: string
	name: string
	role: 'operator' | 'journey-seller'
	target: number
	weekdays: number[]
	coverageLimitation: string
	routes: DiscoveryRouteConfig[]
}

export interface DiscoveryConfig {
	version: number
	timezone: string
	minimumHorizonDays: number
	maximumHorizonDays: number
	providers: DiscoveryProviderConfig[]
}

export interface DiscoverySample {
	route: DiscoveryRouteConfig
	isoDay: string
	corridor: string
}

const berlinDay = (): string => new Intl.DateTimeFormat('en-CA', {
	timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date())

const addDays = (day: string, offset: number): string =>
	new Date(Date.parse(`${day}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10)

const sampleDays = (
	minimumHorizonDays: number,
	maximumHorizonDays: number,
	weekdays: readonly number[],
): string[] => {
	const today = berlinDay()
	const result: string[] = []
	for (let offset = minimumHorizonDays; offset <= maximumHorizonDays; offset += 1) {
		const day = addDays(today, offset)
		if (weekdays.includes(new Date(`${day}T12:00:00Z`).getUTCDay())) {
			result.push(day)
		}
	}
	return result
}

/** A real calendar day in ISO form, which a date such as 2026-02-30 is not. */
const isCalendarDay = (day: string): boolean =>
	/^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(`${day}T12:00:00Z`).toISOString().slice(0, 10) === day

const validRouteDays = (days: readonly string[], target: number): boolean =>
	days.length === target && new Set(days).size === days.length && days.every(isCalendarDay)

export const samplesFor = (
	config: DiscoveryConfig,
	provider: DiscoveryProviderConfig,
	target: number,
): DiscoverySample[] => {
	const days = sampleDays(config.minimumHorizonDays, config.maximumHorizonDays, provider.weekdays)
	const samples: DiscoverySample[] = []
	for (const route of provider.routes) {
		const routeDays = route.days ?? days.slice(0, route.target)
		if (!validRouteDays(routeDays, route.target)) {
			throw new Error(`Invalid explicit sample days for ${provider.id}`)
		}
		for (const isoDay of routeDays) {
			samples.push({
				route,
				isoDay,
				corridor: `${route.origin.name} - ${route.destination.name}`,
			})
		}
	}
	if (samples.length < target) {
		throw new Error(`Not enough configured samples for ${provider.id}`)
	}
	return samples.slice(0, target)
}

const isPositiveInteger = (value: number): boolean => Number.isSafeInteger(value) && value >= 1

const validHorizon = (config: DiscoveryConfig): boolean =>
	isPositiveInteger(config.minimumHorizonDays) && isPositiveInteger(config.maximumHorizonDays) &&
	config.minimumHorizonDays <= config.maximumHorizonDays

/** Version 1, Berlin time, a sane horizon and a provider list; the provider id is the caller's. */
export const validConfig = (config: DiscoveryConfig): boolean =>
	config.version === 1 && config.timezone === 'Europe/Berlin' &&
	validHorizon(config) && Array.isArray(config.providers)

const isWeekday = (day: number): boolean => Number.isSafeInteger(day) && day >= 0 && day <= 6

export const validRouteTargets = (provider: DiscoveryProviderConfig): boolean =>
	provider.routes.reduce((sum, route) => sum + route.target, 0) === provider.target &&
	provider.weekdays.every(isWeekday)
