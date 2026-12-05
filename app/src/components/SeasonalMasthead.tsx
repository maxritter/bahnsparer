import { createElement, useEffect, useState, type ReactNode } from 'react'
import { CHRISTMAS_CAMPAIGN, christmasCampaignPhase } from '../lib/christmas-campaign.js'
import { useChristmasProgress } from '../lib/use-christmas-progress.js'
import { useAppLocale } from '../lib/i18n.js'
import seasonalLogo from '../assets/christmas-2026-logo.webp'
import { OutboundIcon } from './Icons.js'

export const SeasonalMasthead = ({ children, inactive }: { children: ReactNode, inactive: boolean }) => {
	const [phase, setPhase] = useState(() => christmasCampaignPhase(Date.now()))
	const locale = useAppLocale()
	const seasonal = phase !== 'normal' && !inactive
	const progress = useChristmasProgress(seasonal)
	const money = (cents: number) => createElement('span', null, new Intl.NumberFormat(locale === 'de' ? 'de-DE' : 'en-GB', {
		style: 'currency', currency: 'EUR', minimumFractionDigits: cents % 100 ? 2 : 0
	}).format(cents / 100))
	const amount = progress ? money(progress.donatedCents) : null
	const goal = progress?.goalCents ? money(progress.goalCents) : null
	useEffect(() => {
		const refresh = (): void => setPhase(christmasCampaignPhase(Date.now()))
		const timer = window.setInterval(refresh, 60_000)
		document.addEventListener('visibilitychange', refresh)
		return () => {
			window.clearInterval(timer)
			document.removeEventListener('visibilitychange', refresh)
		}
	}, [])
	return <>
		<header className={`masthead${seasonal ? ' christmas-app-masthead' : ''}`}
			aria-hidden={inactive || undefined} {...(inactive ? { inert: true } : {})}>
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
					{progress && amount ? <>
						<span><strong>{amount}</strong>{goal ? <>{' von '}{goal}</> : ' gesammelt'}</span>
						{progress.goalCents ? <progress aria-label="Spendenfortschritt" value={Math.min(progress.donatedCents, progress.goalCents)} max={progress.goalCents} /> : null}
					</> : <a href={CHRISTMAS_CAMPAIGN.href} target="_blank" rel="noopener noreferrer">Spendenstand auf betterplace</a>}
				</div> : <p className="christmas-app-greeting">{'Frohe Weihnachten und eine sch\u00f6ne Zeit mit Familie und Freunden.'}</p>}
			</> : children}
		</header>
	</>
}
