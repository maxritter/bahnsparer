import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react'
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
import { handleCampaignKey, useCampaignModal } from './ChristmasCampaignModal.js'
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

const hasModifierKey = (event: MouseEvent<HTMLAnchorElement>): boolean =>
	event.metaKey || event.ctrlKey || event.shiftKey || event.altKey

/** A plain left click opens the page in this browser's next tab. */
const isPlainPrimaryClick = (event: MouseEvent<HTMLAnchorElement>): boolean =>
	event.button === 0 && !hasModifierKey(event)

/** Resolves true when the system browser took the campaign page. */
const openCampaignPage = async (): Promise<boolean> => {
	try {
		const result = await AppLauncher.openUrl({ url: CHRISTMAS_CAMPAIGN_PAGE })
		return result.completed
	} catch {
		return false
	}
}

/** Closes the campaign once the browser took the click, unless the link is gone. */
const closeAfterBrowserOpens = (anchor: HTMLAnchorElement, onOpened: () => void): void => {
	globalThis.setTimeout(() => {
		if (anchor.isConnected) {
			onOpened()
		}
	}, 0)
}

const ChristmasCampaignLink = ({ onOpened }: { onOpened: () => void }) => {
	const [opening, setOpening] = useState(false)
	const [failed, setFailed] = useState(false)
	const openNatively = async (anchor: HTMLAnchorElement): Promise<void> => {
		setOpening(true)
		setFailed(false)
		const opened = await openCampaignPage() && anchor.isConnected
		if (opened) {
			onOpened()
		}
		setFailed(!opened)
		setOpening(false)
	}
	const open = async (event: MouseEvent<HTMLAnchorElement>): Promise<void> => {
		const anchor = event.currentTarget
		if (Capacitor.isNativePlatform()) {
			event.preventDefault()
			if (!opening) {
				await openNatively(anchor)
			}
		} else if (isPlainPrimaryClick(event)) {
			closeAfterBrowserOpens(anchor, onOpened)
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

/** The campaign story; static apart from the ids the dialog points to. */
const CampaignStory = ({ title, lede }: { title: string, lede: string }) => (
	<div className="christmas-campaign-content">
		<img className="christmas-campaign-cover" src={cover} width="1774" height="887"
			alt="Illustrierter Bahnsparer-Geschenkzug mit Kindern und Weihnachtsgeschenken" />
		<h2 id={title}>{'Weihnachts\u00adw\u00fcnsche f\u00fcr Kinder in Not'}</h2>
		<p id={lede}>{'Bahnsparer ist kostenlos. Ich stecke viel Zeit und Energie in die App und trage alle laufenden Kosten selbst. Wenn sie dir geholfen hat, kannst du zu Weihnachten gemeinsam mit anderen Reisenden einem Kind eine Freude machen.'}</p>
		<p className="christmas-campaign-byline">Max, Entwickler von Bahnsparer</p>
		<img className="christmas-campaign-author-photo" src={maxPortrait} alt="" width="288" height="319" />

		<section className="christmas-campaign-steps">
			<h3>Vom Wunschzettel zur Bescherung</h3>
			{/* role="list" stays: WebKit/VoiceOver drops list semantics under list-style: none. */}
			<ol role="list">
				<li><Photo src={stepWishes} width={328} height={328}>
					<strong>{'W\u00fcnsche malen'}</strong>
					{'Die Kinder malen ihre eigenen Wunschzettel.'}
				</Photo></li>
				<li><Photo src={stepWrapping} width={328} height={328}>
					<strong>Gemeinsam einpacken</strong>
					{'Viele Ehrenamtliche besorgen und verpacken die Geschenke.'}
				</Photo></li>
				<li><Photo src={stepGiving} width={328} height={328}>
					<strong>{'Pers\u00f6nlich \u00fcbergeben'}</strong>
					{'Die Kinder bekommen ihre Geschenke bei einer Weihnachtsfeier.'}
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
)

const CampaignFooter = ({ confirmingHide, hideRef, cancelHideRef, onClose, onConfirmHide, onCancelHide, onHidePermanently }: {
	confirmingHide: boolean
	hideRef: RefObject<HTMLButtonElement | null>
	cancelHideRef: RefObject<HTMLButtonElement | null>
	onClose: () => void
	onConfirmHide: () => void
	onCancelHide: () => void
	onHidePermanently: () => void
}) => (
	<footer className="christmas-campaign-footer">
		{confirmingHide ? (
			<fieldset className="christmas-campaign-confirm" aria-label="Weihnachtsaktion ausblenden?">
				<p>{'Hinweis im Kopfbereich und im Profil dauerhaft ausblenden?'}</p>
				<div className="christmas-campaign-confirm-actions">
					<button type="button" className="book christmas-campaign-confirm-hide" onClick={onHidePermanently}>
						Dauerhaft ausblenden
					</button>
					<button ref={cancelHideRef} type="button" className="book is-quiet christmas-campaign-skip"
						onClick={onCancelHide}>
						Abbrechen
					</button>
				</div>
			</fieldset>
		) : (
			<div className="christmas-campaign-actions">
				<ChristmasCampaignLink onOpened={onClose} />
				<button type="button" className="book is-quiet christmas-campaign-skip" onClick={onClose}>
					{'Schlie\u00dfen'}
				</button>
				<button ref={hideRef} type="button" className="christmas-campaign-hide" onClick={onConfirmHide}>
					Weihnachtsaktion dauerhaft ausblenden
				</button>
			</div>
		)}
	</footer>
)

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

	useCampaignModal(dialogRef, closeRef, returnFocusTo)

	useEffect(() => {
		if (confirmingHide) {
			cancelHideRef.current?.focus()
		}
	}, [confirmingHide])

	/** Escape first leaves the hide question, then the campaign. */
	const dismiss = (focusHide: boolean): void => {
		if (!confirmingHide) {
			onClose()
			return
		}
		setConfirmingHide(false)
		if (focusHide) {
			hideRef.current?.focus()
		}
	}

	const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>): void => {
		const last = confirmingHide ? cancelHideRef.current : hideRef.current
		handleCampaignKey(event, closeRef.current, last, () => dismiss(true))
	}

	// Explicit role: WebKit before iOS 15.4 (the app targets 15.0) has no dialog
	// element and so no implicit dialog role.
	return (
		<dialog className="christmas-campaign" ref={dialogRef} role="dialog" aria-modal="true"
			aria-labelledby={title} aria-describedby={lede} onKeyDown={handleKeyDown} onCancel={event => {
				event.preventDefault()
				dismiss(false)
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
			<section className="christmas-campaign-scroll" tabIndex={0} aria-labelledby={title}>
				<CampaignStory title={title} lede={lede} />
			</section>
			<CampaignFooter
				confirmingHide={confirmingHide}
				hideRef={hideRef}
				cancelHideRef={cancelHideRef}
				onClose={onClose}
				onConfirmHide={() => setConfirmingHide(true)}
				onCancelHide={() => {
					setConfirmingHide(false)
					queueMicrotask(() => hideRef.current?.focus())
				}}
				onHidePermanently={onHidePermanently}
			/>
		</dialog>
	)
}
