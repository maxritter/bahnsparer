import { useState } from 'react'
import type { DbApi } from '../lib/db-api.js'
import type { OperatorProvider } from '../lib/operators.js'
import { defaultFareOptions, noFilters, type FareFilters, type FareOptions } from '../lib/types.js'
import { activeFilterEntries, FilterFields } from './FilterBar.js'
import { SearchOptions } from './SearchOptions.js'
import { CloseIcon } from './Icons.js'

export const ConnectionOptions = ({
	options, filters, defaultOptions, defaultFilters, api, operators, returnTrip,
	onOptions, onFilters, onValidityChange,
}: {
	options: FareOptions
	filters: FareFilters
	defaultOptions: FareOptions
	defaultFilters: FareFilters
	api: DbApi
	operators: OperatorProvider[]
	returnTrip: boolean
	onOptions: (next: FareOptions) => void
	onFilters: (next: FareFilters) => void
	onValidityChange: (valid: boolean) => void
}) => {
	const active = activeFilterEntries(filters, operators)
	const [resetKey, setResetKey] = useState(0)
	const reset = (personal: boolean): void => {
		setResetKey(current => current + 1)
		onValidityChange(true)
		const source = personal ? defaultOptions : defaultFareOptions()
		onOptions({
			...options,
			products: [...source.products],
			maxTransfers: source.maxTransfers,
			minTransferMinutes: source.minTransferMinutes,
			via: [],
			arriveBy: false,
		})
		onFilters(personal ? { ...defaultFilters, hiddenOperators: [...defaultFilters.hiddenOperators] } : noFilters())
	}
	return (
		<div className="connection-options">
			{active.length > 0 && <div className="chips" role="group" aria-label="Aktive Ergebnisfilter">
				{active.map(entry => <button key={entry.key} type="button" className="chip-button" aria-label={`${entry.label} aufheben`} onClick={() => onFilters(entry.without)}>{entry.label} <CloseIcon /></button>)}
			</div>}
			<SearchOptions section="common" options={options} api={api} onChange={onOptions} />
			<FilterFields
				filters={filters} operators={operators} onChange={onFilters}
				onValidityChange={onValidityChange} returnTrip={returnTrip} resetKey={resetKey}
				afterTimes={<>
					<label className="switch option-switch"><input type="checkbox" checked={options.arriveBy} onChange={event => onOptions({ ...options, arriveBy: event.target.checked })} /><span>DB-Suche nach Ankunft<span className="caption">Zeitgrenzen gelten zus&auml;tzlich f&uuml;r die gefundenen Verbindungen.</span></span></label>
					<SearchOptions section="route" options={options} api={api} onChange={onOptions} />
					<SearchOptions section="products" options={options} api={api} onChange={onOptions} />
				</>}
			/>
			<div className="connection-reset">
				<p className="caption">Setzt Zugwahl, Umstiege, Route und Filter zur&uuml;ck. Reisende und Tickets bleiben erhalten.</p>
				<button type="button" className="is-quiet" onClick={() => reset(true)}>Meine Standards</button>
				<button type="button" className="is-quiet" onClick={() => reset(false)}>Ohne Einschr&auml;nkungen</button>
			</div>
		</div>
	)
}
