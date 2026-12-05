import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { AppLauncher } from '@capacitor/app-launcher'
import { Capacitor } from '@capacitor/core'
import { CHRISTMAS_CAMPAIGN_PAGE } from '../lib/christmas-campaign.js'
import seasonalLogo from '../assets/christmas-2026-logo.webp'
import christkindlLogo from '../assets/christmas-campaign/christkindl.webp'
import cover from '../assets/christmas-campaign/cover.webp'
import maxPortrait from '../assets/christmas-campaign/max-portrait.jpg'
import stepWishes from '../assets/christmas-campaign/schritt-1.jpg'
import stepWrapping from '../assets/christmas-campaign/schritt-2.jpg'
import stepGiving from '../assets/christmas-campaign/schritt-3.jpg'
import franzi from '../assets/christmas-campaign/franziska-portrait.jpg'
import benedikt from '../assets/christmas-campaign/benedikt-portrait.jpg'
import wishes from '../assets/christmas-campaign/wishes.jpg'
import workshop from '../assets/christmas-campaign/workshop.jpg'
import wrapping from '../assets/christmas-campaign/wrapping.jpg'
import gifts from '../assets/christmas-campaign/gifts.jpg'
import { CloseIcon, ExternalLinkIcon, HeartIcon } from './Icons.js'
import './christmas-campaign.css'

const Photo = ({ src, alt = '', width, height, children }: {
	src: string
	alt?: string
	width: number
	height: number
	children: ReactNode
}) => (
	<figure>
		<img src={src} alt={alt} width={width} height={height} loading="lazy" />
		<figcaption>{children}</figcaption>
	</figure>
)

const ChristmasCampaignLink = ({ onOpened }: { onOpened: () => void }) => {
	const [opening, setOpening] = useState(false)
	const [failed, setFailed] = useState(false)
	const open = async (event: MouseEvent<HTMLAnchorElement>): Promise<void> => {
		const anchor = event.currentTarget
		if (!Capacitor.isNativePlatform()) {
			if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
				window.setTimeout(() => { if (anchor.isConnected) onOpened() }, 0)
			}
			return
		}
		event.preventDefault()
		if (opening) return
		setOpening(true)
		setFailed(false)
		try {
			const result = await AppLauncher.openUrl({ url: CHRISTMAS_CAMPAIGN_PAGE })
			if (result.completed && anchor.isConnected) onOpened()
			else setFailed(true)
		} catch {
			setFailed(true)
		} finally {
			setOpening(false)
		}
	}

	return <>
		<a className="book christmas-campaign-cta" href={CHRISTMAS_CAMPAIGN_PAGE}
			target="_blank" rel="noopener noreferrer" aria-busy={opening || undefined} onClick={open}>
			<span className="christmas-campaign-label">Zur Weihnachtsaktion</span>
			<span className="christmas-campaign-compact-label">Zur Aktion</span>
			<ExternalLinkIcon />
			<span className="sr-only">{'(\u00f6ffnet im Browser)'}</span>
		</a>
		{failed && <p className="christmas-campaign-error" role="alert">
			{'Der Browser konnte nicht ge\u00f6ffnet werden. Versuche es erneut.'}
		</p>}
	</>
}

export const ChristmasCampaign = ({ returnFocusTo, onClose, onHidePermanently }: {
	returnFocusTo: HTMLButtonElement | null
	onClose: () => void
	onHidePermanently: () => void
}) => {
	const dialogRef = useRef<HTMLDialogElement>(null)
	const closeRef = useRef<HTMLButtonElement>(null)
	const hideRef = useRef<HTMLButtonElement>(null)
	const cancelHideRef = useRef<HTMLButtonElement>(null)
	const [confirmingHide, setConfirmingHide] = useState(false)
	const title = useId()
	const lede = useId()

	useLayoutEffect(() => {
		const dialog = dialogRef.current
		if (!dialog) return
		const hasModal = typeof dialog.showModal === 'function'
		const keepFocus = (event: FocusEvent): void => {
			if (event.target instanceof Node && !dialog.contains(event.target)) closeRef.current?.focus()
		}
		document.documentElement.classList.add('campaign-modal-open')
		if (hasModal) dialog.showModal()
		else {
			dialog.setAttribute('open', '')
			document.addEventListener('focusin', keepFocus)
		}
		closeRef.current?.focus()
		return () => {
			document.documentElement.classList.remove('campaign-modal-open')
			if (hasModal) dialog.close()
			else {
				dialog.removeAttribute('open')
				document.removeEventListener('focusin', keepFocus)
			}
			// Restore after the underlying view is interactive again.
			queueMicrotask(() => {
				if (dialog.isConnected) return
				if (returnFocusTo?.isConnected) returnFocusTo.focus({ preventScroll: true })
				else document.getElementById('hauptinhalt')?.focus({ preventScroll: true })
			})
		}
	}, [returnFocusTo])

	useEffect(() => {
		if (confirmingHide) cancelHideRef.current?.focus()
	}, [confirmingHide])

	const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>): void => {
		if (event.key === 'Escape' && typeof event.currentTarget.showModal !== 'function') {
			event.preventDefault()
			if (confirmingHide) {
				setConfirmingHide(false)
				hideRef.current?.focus()
			} else {
				onClose()
			}
		}
		if (event.key !== 'Tab') return
		const first = closeRef.current
		const last = confirmingHide ? cancelHideRef.current : hideRef.current
		const departure = event.shiftKey ? first : last
		if (event.target !== departure) return
		event.preventDefault()
		const next = event.shiftKey ? last : first
		next?.focus()
	}

	return (
		<dialog className="christmas-campaign" ref={dialogRef} role="dialog" aria-modal="true"
			aria-labelledby={title} aria-describedby={lede} onKeyDown={handleKeyDown} onCancel={event => {
				event.preventDefault()
				if (confirmingHide) setConfirmingHide(false)
				else onClose()
			}}>
			<header className="christmas-campaign-header">
				<div className="christmas-campaign-header-inner">
					<strong>Bahnsparer</strong>
					<div className="christmas-campaign-partner" role="img" aria-label={'Bahnsparer unterst\u00fctzt Christkindl e.V.'}>
						<img src={seasonalLogo} alt="" width="36" height="36" />
						<HeartIcon />
						<img src={christkindlLogo} alt="" width="36" height="36" />
					</div>
					<button ref={closeRef} type="button" className="icon-button" aria-label={'Schlie\u00dfen'} onClick={onClose}>
						<CloseIcon />
					</button>
				</div>
			</header>
			<div className="christmas-campaign-scroll" tabIndex={0} role="region" aria-labelledby={title}>
				<div className="christmas-campaign-content">
					<img className="christmas-campaign-cover" src={cover} width="1774" height="887"
						alt="Illustrierter Bahnsparer-Geschenkzug mit Kindern und Weihnachtsgeschenken" />
					<h2 id={title}>{'Weihnachts\u00adw\u00fcnsche f\u00fcr Kinder in Not'}</h2>
					<p id={lede}>{'Bahnsparer ist kostenlos. Ich stecke viel Zeit und Energie in die App und trage alle laufenden Kosten selbst. Wenn sie dir geholfen hat, kannst du zu Weihnachten gemeinsam mit anderen Reisenden einem Kind eine Freude machen.'}</p>
					<p className="christmas-campaign-byline">Max, Entwickler von Bahnsparer</p>
					<img className="christmas-campaign-author-photo" src={maxPortrait} alt="" width="288" height="319" />

					<section className="christmas-campaign-steps">
						<h3>Vom Wunschzettel zur Bescherung</h3>
						<ol role="list">
							<li><Photo src={stepWishes} width={328} height={328}>
								<strong>{'W\u00fcnsche malen'}</strong>
								Die Kinder malen ihre eigenen Wunschzettel.
							</Photo></li>
							<li><Photo src={stepWrapping} width={328} height={328}>
								<strong>Gemeinsam einpacken</strong>
								Viele Ehrenamtliche besorgen und verpacken die Geschenke.
							</Photo></li>
							<li><Photo src={stepGiving} width={328} height={328}>
								<strong>{'Pers\u00f6nlich \u00fcbergeben'}</strong>
								Die Kinder bekommen ihre Geschenke bei einer Weihnachtsfeier.
							</Photo></li>
						</ol>
					</section>

					<section className="christmas-campaign-reportage">
						<h3>{'Ein Geschenk f\u00fcr genau diesen Wunsch'}</h3>
						<p>{'Ein Buch, ein Fu\u00dfball oder ein Kapuzenpulli. Die Kinder in den sozialen Einrichtungen malen die W\u00fcnsche selbst. Der Zettel kommt mit zum Geschenk.'}</p>
						<Photo src={wishes} width={640} height={426}
							alt="Eingepackte Weihnachtsgeschenke mit selbst gemalten Wunschzetteln">
							Die Wunschzettel bleiben bei den Geschenken.
						</Photo>
					</section>

					<section className="christmas-campaign-people">
						<h3>Die Menschen hinter der Aktion</h3>
						<div className="christmas-campaign-pair">
							<Photo src={franzi} width={288} height={360}>Franzi</Photo>
							<Photo src={benedikt} width={288} height={360}>Benedikt</Photo>
						</div>
						<p className="christmas-campaign-credit">Fotos: Christkindl e.V.</p>
						<p>{'Franzi und Benedikt haben Christkindl e.V. mitgegr\u00fcndet. Viele Ehrenamtliche helfen in der Werkstatt und bringen die Geschenke zu den Kindern.'}</p>
					</section>

					<section className="christmas-campaign-reportage">
						<h3>{'Viele H\u00e4nde in der Christkindl-Werkstatt'}</h3>
						<p>{'Die Ehrenamtlichen besorgen die Geschenke, packen sie von Hand ein und bringen sie pers\u00f6nlich zu den Weihnachtsfeiern in den Einrichtungen.'}</p>
						<Photo src={workshop} width={640} height={426}
							alt="Ehrenamtliche verpacken Geschenke an einem Tisch mit Papier und Schleifenband">
							Beim gemeinsamen Einpacken in der Werkstatt.
						</Photo>
						<div className="christmas-campaign-pair">
							<Photo src={wrapping} width={640} height={427}
								alt={'H\u00e4nde wickeln ein Geschenk in buntes Papier'}>
								Jedes Geschenk wird von Hand eingepackt.
							</Photo>
							<Photo src={gifts} width={640} height={427}
								alt="Eine Transportkiste mit verpackten Weihnachtsgeschenken und Wunschzetteln">
								{'Fertig f\u00fcr die Fahrt zu den Einrichtungen.'}
							</Photo>
						</div>
						<p className="christmas-campaign-credit">Fotos: Christkindl e.V.</p>
					</section>
					<p className="christmas-campaign-fine">{'Die drei Bilder im Einstieg sind Illustrationen. Die Spenden gehen \u00fcber betterplace an Christkindl e.V. Bahnsparer erh\u00e4lt keinen Anteil.'}</p>
				</div>
			</div>
			<footer className="christmas-campaign-footer">
				{confirmingHide ? (
					<div className="christmas-campaign-confirm" role="group" aria-label="Weihnachtsaktion ausblenden?">
						<p>{'Hinweis im Kopfbereich und im Profil dauerhaft ausblenden?'}</p>
						<div className="christmas-campaign-confirm-actions">
							<button type="button" className="book christmas-campaign-confirm-hide" onClick={onHidePermanently}>
								Dauerhaft ausblenden
							</button>
							<button ref={cancelHideRef} type="button" className="book is-quiet christmas-campaign-skip"
								onClick={() => {
									setConfirmingHide(false)
									queueMicrotask(() => hideRef.current?.focus())
								}}>
								Abbrechen
							</button>
						</div>
					</div>
				) : (
					<div className="christmas-campaign-actions">
						<ChristmasCampaignLink onOpened={onClose} />
						<button type="button" className="book is-quiet christmas-campaign-skip" onClick={onClose}>
							{'Schlie\u00dfen'}
						</button>
						<button ref={hideRef} type="button" className="christmas-campaign-hide" onClick={() => setConfirmingHide(true)}>
							Weihnachtsaktion dauerhaft ausblenden
						</button>
					</div>
				)}
			</footer>
		</dialog>
	)
}
