import { APP_STORE_REVIEW_URL, PLAY_STORE_URL, markReviewOffered } from '../lib/app-review.js'
import type { AppDistribution } from '../lib/app-distribution.js'
import { shareApp, shareButtonLabel, socialShareLinks, type ShareOutcome } from '../lib/share.js'
import { ChevronIcon, GiftIcon } from './Icons.js'
import { DOT, storeInstall } from './SettingsViewValues.js'

const offerReview = () => {
	void markReviewOffered()
}

export type ShareState = {
	outcome: ShareOutcome | null
	open: boolean
	/** Desktop: open or close the list of share links. Elsewhere: the share sheet. */
	onShare: () => void
	recommend: () => Promise<void>
}

const StoreLinks = ({ distribution, desktop }: { distribution: AppDistribution, desktop: boolean }) => (
	<>
		{storeInstall(distribution) && (
			<a className="book" aria-label="Bahnsparer bewerten" href={distribution === 'ios-appstore' ? APP_STORE_REVIEW_URL : PLAY_STORE_URL}
				target="_blank" rel="noopener noreferrer" onClick={offerReview}>
				Bewerten
			</a>
		)}
		{desktop && (
			<>
				<a className="book" href={APP_STORE_REVIEW_URL} target="_blank" rel="noopener noreferrer"
					onClick={offerReview}>App&nbsp;Store &ouml;ffnen</a>
				<a className="book is-quiet" href={PLAY_STORE_URL} target="_blank" rel="noopener noreferrer"
					onClick={offerReview}>Play&nbsp;Store &ouml;ffnen</a>
			</>
		)}
	</>
)

const ShareLinks = ({ recommend }: { recommend: () => Promise<void> }) => (
	<fieldset className="settings-confirm" aria-label="Bahnsparer empfehlen">
		<div className="settings-confirm-actions">
			{socialShareLinks(shareApp()).map(link => (
				<a key={link.id} className="book is-quiet" href={link.href} target="_blank" rel="noopener noreferrer">
					{link.label}
				</a>
			))}
			<button type="button" onClick={() => void recommend()}>Link kopieren</button>
		</div>
	</fieldset>
)

/** The profile's support card: rate, open the stores, or recommend the app. */
const ProfileSupport = ({ distribution, desktop, share }: {
	distribution: AppDistribution
	desktop: boolean
	share: ShareState
}) => (
	<section className="profile-support" aria-labelledby="profile-support-title">
		<div className="profile-support-copy">
			<h3 id="profile-support-title">Bahnsparer unterst&uuml;tzen<span aria-hidden="true">.</span></h3>
			<p>
				{storeInstall(distribution) || desktop
					? 'Jede Bewertung hilft.'
					: 'Empfehlen hilft.'}
			</p>
		</div>
		<div className="profile-support-actions">
			<StoreLinks distribution={distribution} desktop={desktop} />
			<button type="button" className="book is-quiet"
				aria-label={shareButtonLabel(share.outcome, 'Bahnsparer empfehlen', 'Link kopiert')}
				aria-expanded={desktop ? share.open : undefined}
				onClick={share.onShare}>
				{shareButtonLabel(share.outcome, 'Empfehlen', 'Link kopiert')}
			</button>
		</div>
		{desktop && <p className="caption">Bewerten geht am Ger&auml;t mit der App. Die Links &ouml;ffnen die Store-Seiten im Browser.</p>}
		{desktop && share.open && <ShareLinks recommend={share.recommend} />}
	</section>
)

/** The campaign entry while it runs; the support card otherwise. */
export const ProfileTop = ({ onOpenCampaign, distribution, desktop, share }: {
	onOpenCampaign?: (trigger: HTMLButtonElement) => void
	distribution: AppDistribution
	desktop: boolean
	share: ShareState
}) => {
	if (!onOpenCampaign) {
		return <ProfileSupport distribution={distribution} desktop={desktop} share={share} />
	}
	return (
		<button type="button" className="profile-campaign disclosure-row" aria-haspopup="dialog"
			onClick={event => onOpenCampaign(event.currentTarget)}>
			<GiftIcon />
			<span>Weihnachtsaktion</span>
			<ChevronIcon />
		</button>
	)
}

/** The independence statement lives once, here, with the credit. */
export const ProfileFooter = () => (
	<footer className="footer profile-footer">
		<p className="caption">
			Unabh&auml;ngig von der Deutschen Bahn und allen Anbietern. Keine Anmeldung,
			{' '}keine Zahlungsdaten. Preise unverbindlich; Buchung beim Anbieter.
		</p>
		<p className="caption">
			Entwickelt von{' '}
			<a href="https://www.maxritter.net/" target="_blank" rel="noreferrer">Max Ritter</a>.
			{DOT}
			<a href="https://www.instagram.com/bahnsparer" target="_blank" rel="noreferrer">Instagram</a>
			{DOT}
			<a href="https://www.linkedin.com/in/rittermax/" target="_blank" rel="noreferrer">LinkedIn</a>
			{DOT}
			<a href="https://bahnsparer.de/datenschutz" target="_blank" rel="noreferrer">Datenschutz</a>
			{DOT}
			<a href="https://bahnsparer.de/impressum" target="_blank" rel="noreferrer">Impressum</a>
		</p>
	</footer>
)
