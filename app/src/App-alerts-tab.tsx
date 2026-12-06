import { AddWatchForm } from './components/AddWatchForm.js'
import { AlertIcon } from './components/Icons.js'
import { WatchList } from './components/WatchList.js'
import { todayInBerlin } from './lib/calendar.js'
import type { DbApi } from './lib/db-api.js'
import type { VendoApi } from './lib/db-vendo.js'
import type { createOperators } from './lib/operator-registry.js'
import type { Watch } from './lib/types.js'
import { StatusLines } from './App-notices.js'
import { native, newId } from './App-platform.js'
import type { SearchState } from './App-search-state.js'
import type { AppUi } from './App-ui.js'
import type { WatchList as WatchListActions } from './App-watches.js'

export interface AlertsTabProps {
	ui: AppUi
	search: SearchState
	watches: Watch[]
	watchList: WatchListActions
	lookupApi: DbApi
	vendoApi: VendoApi
	operators: ReturnType<typeof createOperators>
	queueReview: () => void
	onCheckNow: () => void
	onBackgroundTest: () => void
}

/** Preise: the price alerts, the form that adds one and the last check's answer. */
export const AlertsTab = ({
	ui, search, watches, watchList, lookupApi, vendoApi, operators, queueReview, onCheckNow, onBackgroundTest,
}: AlertsTabProps) => (
	<section className="hub" aria-labelledby="alerts-title">
		<div className="hub-heading">
			<h2 id="alerts-title">Preisalarme</h2>
			<AddWatchForm
				api={lookupApi}
				vendoApi={vendoApi}
				options={search.options}
				filters={search.filters}
				earliestDay={search.earliestDay}
				latestDay={search.horizon}
				newId={newId}
				onCreate={next => {
					void watchList.createWatches(next, ui.permission, queueReview)
				}}
			/>
		</div>
		{ui.permission === 'denied' && (
			<p className="notice is-warn">
				<AlertIcon /> Benachrichtigungen sind deaktiviert. Preisalarme erscheinen
				dann nur in der App.
			</p>
		)}
		<WatchList
			operators={operators}
			watches={watches}
			busy={ui.checking}
			native={native}
			today={todayInBerlin()}
			// Since settings v6 the Deutschlandticket lives in defaults.travellers;
			// the old flag is always false after normalisation.
			ownsDeutschlandTicket={false}
			focus={ui.focus}
			runReport={ui.runReport}
			onSearch={() => ui.leaveTo('search')}
			onCheckNow={onCheckNow}
			onBackgroundTest={onBackgroundTest}
			onClone={id => void watchList.cloneWatch(id)}
			onRemove={watchList.removeWatch}
			onPatch={watchList.patchWatch}
		/>
		<StatusLines status={ui.status} error={ui.error} />
	</section>
)
