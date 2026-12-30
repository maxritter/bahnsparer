// Verified German/foreign border-station helpers for beyond-border fare checks.
//
// A German domestic station always carries an 80xxxxx EVA number (including DB
// tariff stations across the border like Basel Bad Bf 8000026). The first stop
// outside Germany on the same train carries a non-80 7-digit EVA (81 AT, 85 CH,
// 54 CZ, 51 PL, 84 NL, 86 DK, 87 FR, 82 LU, 88 BE, 83 IT).

import type { RunStop } from './db-vendo.js'

export interface BeyondBorderStop {
	/** Short DB location id for `journeysAt` and `connectionShopLink`. */
	id: string
	/** 7-digit foreign EVA number. */
	extId: string
	name: string
}

/** A stop found on a `TrainRun` before its short DB location id is confirmed. */
export interface UnresolvedForeignStop {
	id: string | null
	extId: string
	name: string
}

const SEVEN_DIGIT_EVA = /^\d{7}$/

/** True when `eva` is a domestic German DB tariff station (`80xxxxx`). */
export const isGermanEva = (eva: string | null | undefined): boolean => {
	const value = eva?.trim() ?? ''
	return SEVEN_DIGIT_EVA.test(value) && value.startsWith('80')
}

/** True when `eva` is a valid 7-digit station outside the German `80xxxxx` range. */
export const isForeignEva = (eva: string | null | undefined): boolean => {
	const value = eva?.trim() ?? ''
	return SEVEN_DIGIT_EVA.test(value) && !value.startsWith('80')
}

const LAST_STOP_MARKER = /#LS#(\d+)#/

/**
 * Extracts the train run's final stop EVA from DB's `journeyId` (`#LS#<eva>#`),
 * or null when absent. Free check: rules out domestic-terminating trains with
 * zero extra requests.
 */
export const lastStopEvaFromJourneyId = (journeyId: string | null | undefined): string | null => {
	if (!journeyId) {
		return null
	}
	const match = LAST_STOP_MARKER.exec(journeyId)
	return match?.[1] && SEVEN_DIGIT_EVA.test(match[1]) ? match[1] : null
}

/**
 * Verified adjacent foreign stations for German border terminals (measured
 * against `int.bahn.de/web/api/reiseloesung/orte` on 2026-12-30). Used only
 * when the final train terminates right at the German border station; the
 * pricing step still requires exact same-train prefix matching before any
 * saving can surface.
 */
const BORDER_CONTINUATIONS: Readonly<Record<string, BeyondBorderStop>> = {
	// Austria
	'8000108': {
		extId: '8100002',
		name: 'Salzburg Hbf',
		id: 'A=1@O=Salzburg Hbf@X=13045820@Y=47813048@U=80@L=8100002@',
	},
	'8003249': {
		extId: '8100001',
		name: 'Kufstein',
		id: 'A=1@O=Kufstein@X=12165551@Y=47583077@U=80@L=8100001@',
	},
	'8000298': {
		extId: '8100024',
		name: 'Sch\u00e4rding',
		id: 'A=1@O=Sch\u00e4rding@X=13442514@Y=48463724@U=80@L=8100024@',
	},
	'8003693': {
		extId: '8100090',
		name: 'Bregenz',
		id: 'A=1@O=Bregenz@X=9739623@Y=47503001@U=80@L=8100090@',
	},
	'8000230': {
		extId: '8100090',
		name: 'Bregenz',
		id: 'A=1@O=Bregenz@X=9739623@Y=47503001@U=80@L=8100090@',
	},
	// Switzerland
	'8000026': {
		extId: '8500010',
		name: 'Basel SBB',
		id: 'A=1@O=Basel SBB@X=7589566@Y=47547408@U=80@L=8500010@',
	},
	'8000073': {
		extId: '8503424',
		name: 'Schaffhausen',
		id: 'A=1@O=Schaffhausen@X=8632755@Y=47698283@U=80@L=8503424@',
	},
	'8003400': {
		extId: '8506131',
		name: 'Kreuzlingen',
		id: 'A=1@O=Kreuzlingen@X=9169078@Y=47652555@U=80@L=8506131@',
	},
	// Czechia
	'8010022': {
		extId: '5400003',
		name: 'Decin hl.n.',
		id: 'A=1@O=Decin hl.n.@X=14201249@Y=50773412@U=80@L=5400003@',
	},
	'8000247': {
		extId: '5400004',
		name: 'Cheb',
		id: 'A=1@O=Cheb@X=12380699@Y=50073494@U=80@L=5400004@',
	},
	// Poland
	'8010113': {
		extId: '5100082',
		name: 'Rzepin',
		id: 'A=1@O=Rzepin@X=14815077@Y=52350219@U=80@L=5100082@',
	},
	// Netherlands
	'8000190': {
		extId: '8400644',
		name: 'Venlo',
		id: 'A=1@O=Venlo@X=6171841@Y=51364408@U=80@L=8400644@',
	},
	'8001773': {
		extId: '8400071',
		name: 'Arnhem Centraal',
		id: 'A=1@O=Arnhem Centraal@X=5901005@Y=51984780@U=80@L=8400071@',
	},
	'8000879': {
		extId: '8400316',
		name: 'Hengelo',
		id: 'A=1@O=Hengelo@X=6793724@Y=52261855@U=80@L=8400316@',
	},
	// Denmark
	'8000103': {
		extId: '8601899',
		name: 'Padborg st',
		id: 'A=1@O=Padborg st@X=9358804@Y=54824248@U=80@L=8601899@',
	},
	// France
	'8003218': {
		extId: '8700023',
		name: 'Strasbourg',
		id: 'A=1@O=Strasbourg@X=7734067@Y=48585339@U=80@L=8700023@',
	},
	'8000323': {
		extId: '8700271',
		name: 'Forbach(F)',
		id: 'A=1@O=Forbach(F)@X=6900255@Y=49189216@U=80@L=8700271@',
	},
	// Luxembourg
	'8000134': {
		extId: '8200100',
		name: 'Luxembourg',
		id: 'A=1@O=Luxembourg@X=6134392@Y=49599717@U=80@L=8200100@',
	},
	// Belgium
	'8000001': {
		extId: '8800017',
		name: 'Welkenraedt',
		id: 'A=1@O=Welkenraedt@X=5975022@Y=50659510@U=80@L=8800017@',
	},
}

/** Verified adjacent foreign station when a train ends at a German border station. */
export const borderContinuationFor = (eva: string | null | undefined): BeyondBorderStop | null => {
	const value = eva?.trim() ?? ''
	return BORDER_CONTINUATIONS[value] ?? null
}

const stopMatchesDestination = (stop: RunStop, targetEvas: readonly string[]): boolean => {
	if (stop.evaNr && targetEvas.includes(stop.evaNr)) {
		return true
	}
	return Boolean(stop.mainMastEvaNr && targetEvas.includes(stop.mainMastEvaNr))
}

/**
 * Finds the first non-cancelled foreign stop (`!80xxxxx`) strictly after the
 * traveller's domestic exit stop on the exact same train run.
 */
export const firstForeignStopAfter = (
	stops: readonly RunStop[],
	...destinationEvas: Array<string | null | undefined>
): UnresolvedForeignStop | null => {
	const targetEvas = [...new Set(destinationEvas.map(eva => eva?.trim() ?? '').filter(Boolean))]
	if (targetEvas.length === 0) {
		return null
	}
	const exitIndex = stops.findIndex(stop => stopMatchesDestination(stop, targetEvas))
	if (exitIndex < 0 || stops[exitIndex].cancelled) {
		return null
	}
	for (const stop of stops.slice(exitIndex + 1)) {
		if (stop.cancelled || !stop.evaNr || !isForeignEva(stop.evaNr) || !stop.name.trim()) {
			continue
		}
		return {
			id: stop.locationId?.trim() || null,
			extId: stop.evaNr.trim(),
			name: stop.name.trim(),
		}
	}
	return null
}
