import { createElement, type ReactNode } from 'react'
import { CHRISTMAS_CAMPAIGN, christmasCampaignPhase } from '../lib/christmas-campaign.js'
import { useChristmasProgress } from '../lib/use-christmas-progress.js'
import { useAppLocale } from '../lib/i18n.js'
import seasonalLogo from '../assets/christmas-2026-logo.webp'
import { CloseIcon, InfoIcon, OutboundIcon } from './Icons.js'

type Phase = ReturnType<typeof christmasCampaignPhase>
type TriggerHandler = (trigger: HTMLButtonElement) => void

const HideButton = ({ onRequestHide }: { onRequestHide: TriggerHandler }) => (
	<button type="button" className="christmas-app-action is-hide"
		aria-label="Weihnachtsaktion dauerhaft ausblenden"
		onClick={event => onRequestHide(event.currentTarget)}>
		<CloseIcon />
		<span>Ausblenden</span>
	</button>
)

const CampaignInvite = () => (
	<a className="christmas-app-invite" href={CHRISTMAS_CAMPAIGN.href} target="_blank" rel="noopener noreferrer"
		aria-label={'Weihnachtsw\u00fcnsche f\u00fcr Kinder in Not \u2013 Spendenaktion ansehen'}>
		<span>{'Weihnachtsw\u00fcnsche'}</span>
		<strong>{'f\u00fcr Kinder in Not'} <OutboundIcon /></strong>
	</a>
)

const CampaignThanks = ({ amount }: { amount: ReactNode }) => (
	<div className="christmas-app-thanks">
		<strong>{amount ? <><span>{'Danke f\u00fcr'}</span>{' '}{amount}</> : 'Danke f\u00fcr eure Hilfe'}</strong>
		<span>{'f\u00fcr Kinder in Not'}</span>
	</div>
)

const CampaignProgress = ({ amount, onOpenCampaign, onRequestHide }: {
	amount: ReactNode
	onOpenCampaign?: TriggerHandler
	onRequestHide?: TriggerHandler
}) => (
	<div className="christmas-app-progress">
		<div className="christmas-app-amount">
			{amount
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
			{onRequestHide && <HideButton onRequestHide={onRequestHide} />}
		</div>}
	</div>
)

const CampaignGreeting = ({ onRequestHide }: { onRequestHide?: TriggerHandler }) => (
	<div className="christmas-app-greeting-row">
		<p className="christmas-app-greeting">{'Frohe Weihnachten und eine sch\u00f6ne Zeit mit Familie und Freunden.'}</p>
		{onRequestHide && <HideButton onRequestHide={onRequestHide} />}
	</div>
)

const SeasonalContent = ({ phase, amount, onOpenCampaign, onRequestHide }: {
	phase: Phase
	amount: ReactNode
	onOpenCampaign?: TriggerHandler
	onRequestHide?: TriggerHandler
}) => {
	const active = phase === 'active'
	return <>
		<h1 className="wordmark"><img className="christmas-app-logo" src={seasonalLogo} alt="" aria-hidden="true" />Bahnsparer</h1>
		{active ? <CampaignInvite /> : <CampaignThanks amount={amount} />}
		{active
			? <CampaignProgress amount={amount} onOpenCampaign={onOpenCampaign} onRequestHide={onRequestHide} />
			: <CampaignGreeting onRequestHide={onRequestHide} />}
	</>
}

export const SeasonalMasthead = ({ children, inactive, covered, phase, onOpenCampaign, onRequestHide }: {
	children: ReactNode
	inactive: boolean
	covered: boolean
	phase: Phase
	onOpenCampaign?: TriggerHandler
	onRequestHide?: TriggerHandler
}) => {
	const locale = useAppLocale()
	const seasonal = phase !== 'normal' && !inactive
	const progress = useChristmasProgress(seasonal)
	const money = (cents: number) => createElement('span', null, new Intl.NumberFormat(locale === 'de' ? 'de-DE' : 'en-GB', {
		style: 'currency', currency: 'EUR', minimumFractionDigits: cents % 100 ? 2 : 0
	}).format(cents / 100))
	const amount = progress ? money(progress.donatedCents) : null
	const hidden = inactive || covered || undefined
	return (
		<header className={`masthead${seasonal ? ' christmas-app-masthead' : ''}`}
			aria-hidden={hidden} inert={hidden}>
			{seasonal
				? <SeasonalContent phase={phase} amount={amount} onOpenCampaign={onOpenCampaign} onRequestHide={onRequestHide} />
				: children}
		</header>
	)
}
