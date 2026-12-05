import type { ReactNode } from 'react'
import { partySummary, searchFacts } from './SearchForm.js'
import type { FareOptions } from '../lib/types.js'

/** The same compact heading during the scan and on the completed day comparison. */
export const DayHead = ({ origin, destination, direction, span, options, alternative, actions }: {
	origin: string
	destination: string
	direction: string | null
	span: string | null
	options: FareOptions
	alternative: string | null
	actions?: ReactNode
}) => (
	<header className="search-summary day-head">
		<h2 className="search-summary-route">{origin} <span aria-hidden="true">{'\u2192'}</span> {destination}</h2>
		<p className="caption search-summary-meta">
			{[direction, span, ...searchFacts(options), alternative ? `${alternative} im Vergleich` : null]
				.filter((part): part is string => part !== null).join(' \u00b7 ')}
		</p>
		{actions
			? <div className="day-head-controls"><span className="search-summary-party">{partySummary(options)}</span>{actions}</div>
			: <span className="search-summary-party">{partySummary(options)}</span>}
	</header>
)
