import { useCallback, useEffect, useRef, useState } from 'react'
import {
	christmasCampaignPhase, clearChristmasCampaignHidden, hideChristmasCampaign, isChristmasCampaignHidden,
} from './lib/christmas-campaign.js'

const focusMainContent = (): void => {
	document.getElementById('hauptinhalt')?.focus({ preventScroll: true })
}

/** The seasonal campaign: its phase, its dialog and the permanent opt-out. */
export const useCampaign = () => {
	const [campaignPhase, setCampaignPhase] = useState(() => christmasCampaignPhase(Date.now()))
	const [campaignHidden, setCampaignHidden] = useState(isChristmasCampaignHidden)
	const [campaignOpen, setCampaignOpen] = useState(false)
	const [confirmHideCampaign, setConfirmHideCampaign] = useState(false)
	const campaignTriggerRef = useRef<HTMLButtonElement | null>(null)
	const hideCampaignTriggerRef = useRef<HTMLButtonElement | null>(null)
	const visibleCampaignPhase = campaignHidden ? 'normal' : campaignPhase
	const openCampaign = useCallback((trigger: HTMLButtonElement) => {
		campaignTriggerRef.current = trigger
		setConfirmHideCampaign(false)
		setCampaignOpen(true)
	}, [])
	const closeCampaign = useCallback(() => {
		setCampaignOpen(false)
	}, [])
	const requestHideCampaign = useCallback((trigger: HTMLButtonElement) => {
		hideCampaignTriggerRef.current = trigger
		setCampaignOpen(false)
		setConfirmHideCampaign(true)
	}, [])
	const closeHideCampaign = useCallback(() => {
		setConfirmHideCampaign(false)
		queueMicrotask(() => {
			const trigger = hideCampaignTriggerRef.current
			if (trigger?.isConnected) {
				trigger.focus({ preventScroll: true })
			}
		})
	}, [])
	const hideCampaignPermanently = useCallback(() => {
		hideChristmasCampaign()
		setCampaignHidden(true)
		setCampaignOpen(false)
		setConfirmHideCampaign(false)
		queueMicrotask(focusMainContent)
	}, [])
	/** Forgets the opt-out, for the full data reset. */
	const resetCampaign = useCallback(() => {
		clearChristmasCampaignHidden()
		setCampaignHidden(false)
	}, [])
	useEffect(() => {
		const refresh = (): void => setCampaignPhase(christmasCampaignPhase(Date.now()))
		const timer = globalThis.setInterval(refresh, 60_000)
		document.addEventListener('visibilitychange', refresh)
		return () => {
			globalThis.clearInterval(timer)
			document.removeEventListener('visibilitychange', refresh)
		}
	}, [])
	useEffect(() => {
		if (visibleCampaignPhase !== 'active') {
			setCampaignOpen(false)
		}
		if (visibleCampaignPhase === 'normal') {
			setConfirmHideCampaign(false)
		}
	}, [visibleCampaignPhase])
	return {
		visibleCampaignPhase, campaignOpen, confirmHideCampaign, campaignTriggerRef,
		openCampaign, closeCampaign, requestHideCampaign, closeHideCampaign, hideCampaignPermanently, resetCampaign,
	}
}

export type Campaign = ReturnType<typeof useCampaign>
