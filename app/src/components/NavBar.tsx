import { BellIcon, GridIcon, TrainIcon, UserIcon } from './Icons.js'

export type Tab = 'search' | 'alerts' | 'journeys' | 'profil'

// Four distinct jobs: find a connection, watch its price, accompany a booked
// trip, and change personal settings. Nothing here duplicates DB Navigator's
// general station board.
const TABS: Array<{ id: Tab, label: string, Icon: () => React.ReactElement }> = [
	{ id: 'search', label: 'Suche', Icon: GridIcon },
	{ id: 'alerts', label: 'Preise', Icon: BellIcon },
	{ id: 'journeys', label: 'Fahrten', Icon: TrainIcon },
	{ id: 'profil', label: 'Profil', Icon: UserIcon },
]

export const NavBar = ({ tab, watchCount, journeyCount, accessibilityHidden = false, onChange }: {
	tab: Tab
	watchCount: number
	/** Tracked trips, same badge as the price watches so Fahrten is not silent. */
	journeyCount: number
	accessibilityHidden?: boolean
	onChange: (tab: Tab) => void
}) => {
	const badge = (id: Tab): number => {
		if (id === 'alerts') {
			return watchCount
		}
		return id === 'journeys' ? journeyCount : 0
	}

	return (
		<nav
			className="navbar"
			aria-hidden={accessibilityHidden || undefined}
			{...(accessibilityHidden ? { inert: true } : {})}
		>
			<div className="nav-inner" role="tablist" aria-label="Bereiche">
				{TABS.map(({ id, label, Icon }) => {
					const count = badge(id)
					return (
					<button
						key={id}
						type="button"
						role="tab"
						aria-selected={tab === id}
						aria-label={count > 0 ? `${label}, ${count}` : label}
						onClick={() => onChange(id)}
					>
						<span className="nav-icon">
							<Icon />
						{count > 0 && (
								<span className="nav-badge" aria-hidden="true">{count}</span>
							)}
						</span>
						<span className="nav-label">{label}</span>
					</button>
					)
				})}
			</div>
		</nav>
	)
}
