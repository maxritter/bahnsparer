// Every train of the journey with its platforms and delays, and the transfer
// card between two of them.

import type { ReactNode } from 'react'
import type { RunStop, TrainRun } from '../lib/db-vendo.js'
import { sharedCorridorAhead, type JourneyProgress, type JourneyTransfer, type LegDelays } from '../lib/journey-track.js'
import type { RescueResult } from '../lib/rescue.js'
import { missedChangeTicket } from '../lib/separate-tickets.js'
import type { Leg } from '../lib/types.js'
import { type Async, hhmm, shift } from './JourneyCompanionClock.js'
import { platformOf, stopOf } from './JourneyCompanionModel.js'
import { DelayChip } from './JourneyCompanionParts.js'
import { TransferCard } from './JourneyCompanionTransfer.js'
import { ChevronIcon, TrainIcon } from './Icons.js'

/** One change of `legs` as its card, with live platforms where the runs carry them. */
export const CompanionTransferCard = ({
	transfer, urgent, legs, runs, delays, state, onSearch, deutschlandTicketForAll = false,
}: {
	transfer: JourneyTransfer
	urgent: boolean
	/** Every traveller saved this trip with a Deutschlandticket. */
	deutschlandTicketForAll?: boolean
	legs: Leg[]
	runs: Array<TrainRun | null>
	delays: LegDelays[]
	state: Async<RescueResult> | undefined
	onSearch: () => void
}) => {
	const arriving = legs[transfer.fromLegIndex]
	const onward = legs[transfer.fromLegIndex + 1]
	if (!arriving || !onward) {
		return null
	}
	const arrivingRun = runs[transfer.fromLegIndex]
	const onwardRun = runs[transfer.fromLegIndex + 1]
	return (
		<TransferCard
			corridor={sharedCorridorAhead(arrivingRun?.stops ?? [], onwardRun?.stops ?? [], transfer.station)}
			transfer={transfer}
			urgent={urgent}
			arrivalDelayMin={delays[transfer.fromLegIndex]?.arrivalDelayMin ?? 0}
			departureDelayMin={delays[transfer.fromLegIndex + 1]?.departureDelayMin ?? 0}
			arrivalPlatform={platformOf(stopOf(arrivingRun, arriving.to)) ?? arriving.toPlatformActual ?? arriving.toPlatform}
			departurePlatform={platformOf(stopOf(onwardRun, onward.from)) ?? onward.fromPlatformActual ?? onward.fromPlatform}
			arrivingLeg={arriving}
			onwardLeg={onward}
			ticket={missedChangeTicket(arriving, onward, deutschlandTicketForAll)}
			state={state}
			onSearch={onSearch}
		/>
	)
}

const platformChanged = (stop: RunStop | null): boolean =>
	!!stop?.platformActual && stop.platformActual !== stop.platform

/** One end of a leg: planned and live time, station, platform and delay. */
const LegStop = ({ iso, delay, station, platform, stop }: {
	iso: string
	delay: number
	station: string
	platform: string | null
	stop: RunStop | null
}) => {
	const changed = platformChanged(stop)
	return (
		<p className="jc-stop">
			<span className="jc-time">
				<span className={delay ? 'jc-planned' : ''}>{hhmm(iso)}</span>
				{delay ? <span>{shift(iso, delay)}</span> : null}
			</span>
			{station}
			{platform && (
				<span className={`jc-gleis${changed ? ' is-changed' : ''}`}>
					Gl. {platform}
					{changed && stop?.platform && (
						<span className="jc-gleis-was"> (statt {stop.platform})</span>
					)}
				</span>
			)}
			<DelayChip min={delay} />
		</p>
	)
}

const LegItem = ({ leg, delays, run, current, unreachable, transferSlot }: {
	leg: Leg
	delays: LegDelays | undefined
	run: TrainRun | null | undefined
	current: boolean
	unreachable: boolean
	transferSlot: ReactNode
}) => {
	const fromStop = stopOf(run, leg.from)
	const toStop = stopOf(run, leg.to)
	return (
		<li>
			<div className={`jc-leg${current ? ' is-current' : ''}`}>
				<span className={`jc-line${unreachable ? ' is-unreachable' : ''}`}>{leg.line}</span>
				<div className="jc-leg-body">
					<LegStop
						iso={leg.departure}
						delay={delays?.departureDelayMin ?? 0}
						station={leg.from}
						platform={platformOf(fromStop) ?? leg.fromPlatformActual ?? leg.fromPlatform}
						stop={fromStop}
					/>
					<LegStop
						iso={leg.arrival}
						delay={delays?.arrivalDelayMin ?? 0}
						station={leg.to}
						platform={platformOf(toStop) ?? leg.toPlatformActual ?? leg.toPlatform}
						stop={toStop}
					/>
					{unreachable && (
						<p className="caption jc-leg-unreachable">
							Dein gebuchter Zug &middot; nach aktuellem Stand nicht erreichbar.
						</p>
					)}
				</div>
			</div>
			{transferSlot}
		</li>
	)
}

/** All trains and platforms, each change between them under its arriving train. */
export const LegsDisclosure = ({ legs, delays, runs, progress, transfers, currentTransferIndex, renderTransfer }: {
	legs: Leg[]
	delays: LegDelays[]
	runs: Array<TrainRun | null>
	progress: JourneyProgress
	transfers: JourneyTransfer[]
	currentTransferIndex: number
	renderTransfer: (index: number) => ReactNode
}) => {
	const onActiveLeg = progress.phase === 'riding' || progress.phase === 'before'
	return (
		<details className="jc-tool-disclosure jc-legs-disclosure">
			<summary>
				<TrainIcon /><strong>Alle Z&uuml;ge und Gleise</strong>
				<span className="caption">{legs.length} {legs.length === 1 ? 'Zug' : 'Z\u00fcge'}</span><ChevronIcon />
			</summary>
			<ol className="jc-legs">
				{legs.map((leg, i) => {
					const transferIndex = transfers.findIndex(one => one.fromLegIndex === i)
					const showsTransfer = transferIndex >= 0 && transferIndex !== currentTransferIndex
					return (
						<LegItem
							key={`${leg.line}-${i}`}
							leg={leg}
							delays={delays[i]}
							run={runs[i]}
							current={onActiveLeg && progress.activeLegIndex === i}
							unreachable={transfers.find(one => one.fromLegIndex === i - 1)?.tier === 'missed'}
							transferSlot={showsTransfer && renderTransfer(transferIndex)}
						/>
					)
				})}
			</ol>
		</details>
	)
}
