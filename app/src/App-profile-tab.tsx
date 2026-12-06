import type { ComponentProps } from 'react'
import { SettingsView } from './components/SettingsView.js'
import { openBackgroundSettings } from './lib/background-settings.js'
import { OPERATOR_SETTINGS_CATALOG } from './lib/operator-registry.js'
import { AUTOMATIC_RESERVATION_PROVIDERS } from './lib/reservation-provider-registry.js'
import { AUTOMATIC_TICKET_SELLERS } from './lib/seller-registry.js'
import type { Settings } from './lib/settings.js'
import type { Watch } from './lib/types.js'
import type { DbAccountImport } from './App-db-account.js'
import type { ICloudSync } from './App-icloud.js'
import { native, platform } from './App-platform.js'
import type { AppUi } from './App-ui.js'

type NativeProfileProps = Partial<Pick<ComponentProps<typeof SettingsView>, 'backgroundTest' | 'sync'>>

export interface ProfileTabProps {
	ui: AppUi
	settings: Settings
	watches: Watch[]
	cloud: ICloudSync
	db: DbAccountImport
	onBackgroundTest: () => void
	onChange: (settings: Settings) => void
	onOpenCampaign: ((trigger: HTMLButtonElement) => void) | undefined
	onResetAll: () => void
}

/** The latest check across all watches, or null before the first one. */
const lastCheckedAt = (watches: Watch[]): number | null => watches.reduce<number | null>(
	(best, watch) => (watch.lastCheckedAt !== null && (best === null || watch.lastCheckedAt > best)
		? watch.lastCheckedAt
		: best),
	null,
)

/** The background test and the account sync exist only in the native apps. */
const nativeProfileProps = ({ ui, cloud, db, onBackgroundTest }: ProfileTabProps): NativeProfileProps => {
	if (!native) {
		return {}
	}
	return {
		backgroundTest: { run: onBackgroundTest, busy: ui.checking, report: ui.runReport },
		sync: {
			platform,
			iCloud: {
				...cloud.iCloudStatus,
				enabled: cloud.iCloudState?.enabled ?? cloud.iCloudStatus.enabled,
			},
			db: db.dbStatus,
			bahnBonus: { load: db.loadBahnBonus },
			onEnableICloud: () => {
				void cloud.toggleICloud()
			},
			onRetryICloud: () => {
				void cloud.retryICloud()
			},
			onDbLogin: () => {
				void db.loginDbAccount()
			},
			onDbRefresh: () => {
				void db.refreshDbJourneys()
			},
			onDbLogout: () => {
				void db.logoutDbAccount()
			},
		},
	}
}

/** Profil: settings, the native sync accounts and the data reset. */
export const ProfileTab = (props: ProfileTabProps) => {
	const { ui } = props
	return (
		<section className="hub profile-hub" aria-labelledby="profile-title">
			<h2 id="profile-title">Profil</h2>
			<SettingsView
				operators={OPERATOR_SETTINGS_CATALOG}
				ticketSellers={AUTOMATIC_TICKET_SELLERS}
				reservationProviders={AUTOMATIC_RESERVATION_PROVIDERS}
				settings={props.settings}
				permission={ui.permission}
				background={ui.background}
				now={Date.now()}
				lastCheckedAt={lastCheckedAt(props.watches)}
				{...nativeProfileProps(props)}
				onChange={props.onChange}
				onRequestPermission={() => void ui.requestNotifications()}
				onOpenBackgroundSettings={openBackgroundSettings}
				onReplayTour={() => {
					ui.setTab('search')
					ui.setTour(true)
				}}
				onOpenGuide={anchor => ui.setGuide(anchor ?? '')}
				onOpenCampaign={props.onOpenCampaign}
				onResetAll={props.onResetAll}
			/>
		</section>
	)
}
