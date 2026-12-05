import { createElement, type ReactNode } from 'react'
import { CHRISTMAS_CAMPAIGN, christmasCampaignPhase } from '../lib/christmas-campaign.js'
import { useChristmasProgress } from '../lib/use-christmas-progress.js'
import { useAppLocale } from '../lib/i18n.js'
import seasonalLogo from '../assets/christmas-2026-logo.webp'
import { CloseIcon, InfoIcon, OutboundIcon } from './Icons.js'

export const SeasonalMasthead = ({ children, inactive, covered, phase, onOpenCampaign, onRequestHide }: {
	children: ReactNode
	inactive: boolean
	covered: boolean
	phase: ReturnType<typeof christmasCampaignPhase>
	onOpenCampaign?: (trigger: HTMLButtonElement) => void
	onRequestHide?: (trigger: HTMLButtonElement) => void
}) => {
	const locale = useAppLocale()
	const seasonal = phase !== 'normal' && !inactive
	const progress = useChristmasProgress(seasonal)
	const money = (cents: number) => createElement('span', null, new Intl.NumberFormat(locale === 'de' ? 'de-DE' : 'en-GB', {
		style: 'currency', currency: 'EUR', minimumFractionDigits: cents % 100 ? 2 : 0
	}).format(cents / 100))
	const amount = progress ? money(progress.donatedCents) : null
	return <>
		<header className={`masthead${seasonal ? ' christmas-app-masthead' : ''}`}
			aria-hidden={inactive || covered || undefined} inert={inactive || covered || undefined}>
			{seasonal ? <>
				<h1 className="wordmark"><img className="christmas-app-logo" src={seasonalLogo} alt="" aria-hidden="true" />Bahnsparer</h1>
				{phase === 'active' ? <a className="christmas-app-invite" href={CHRISTMAS_CAMPAIGN.href} target="_blank" rel="noopener noreferrer"
					aria-label={'Weihnachtsw\u00fcnsche f\u00fcr Kinder in Not \u2013 Spendenaktion ansehen'}>
					<span>{'Weihnachtsw\u00fcnsche'}</span>
					<strong>{'f\u00fcr Kinder in Not'} <OutboundIcon /></strong>
				</a> : <div className="christmas-app-thanks">
					<strong>{amount ? <><span>{'Danke f\u00fcr'}</span>{' '}{amount}</> : 'Danke f\u00fcr eure Hilfe'}</strong>
					<span>{'f\u00fcr Kinder in Not'}</span>
				</div>}
				{phase === 'active' ? <div className="christmas-app-progress">
					<div className="christmas-app-amount">
						{progress && amount
							? <span><strong>{amount}</strong>{' gesammelt'}</span>
							: <a href={CHRISTMAS_CAMPAIGN.href} target="_blank" rel="noopener noreferrer">Spendenstand auf betterplace</a>}
					</div>
					{(onOpenCampaign || onRequestHide) && <div className="christmas-app-actions">
						{onOpenCampaign && <button type="button" className="christmas-app-action" aria-haspopup="dialog"
							aria-label="Infos zur Weihnachtsaktion"
							onClick={event => onOpenCampaign(event.currentTarget)}>
							<InfoIcon />
							<span>Infos</span>
						</button>}
						{onRequestHide && <button type="button" className="christmas-app-action is-hide"
							aria-label="Weihnachtsaktion dauerhaft ausblenden"
							onClick={event => onRequestHide(event.currentTarget)}>
							<CloseIcon />
							<span>Ausblenden</span>
						</button>}
					</div>}
				</div> : <div className="christmas-app-greeting-row">
					<p className="christmas-app-greeting">{'Frohe Weihnachten und eine sch\u00f6ne Zeit mit Familie und Freunden.'}</p>
					{onRequestHide && <button type="button" className="christmas-app-action is-hide"
						aria-label="Weihnachtsaktion dauerhaft ausblenden"
						onClick={event => onRequestHide(event.currentTarget)}>
						<CloseIcon />
						<span>Ausblenden</span>
					</button>}
				</div>}
			</> : children}
		</header>
	</>
}
