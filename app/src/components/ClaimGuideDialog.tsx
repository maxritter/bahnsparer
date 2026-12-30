import { useId, useState } from 'react'
import { DB_CLAIM_HELP_URL, DB_PAST_JOURNEYS_URL } from '../lib/share.js'
import { useModalDialog } from './ConfirmationDialogModal.js'
import { CloseIcon } from './Icons.js'

/** Guides the traveller into DB's official claim flow without submitting anything. */
export const ClaimGuideDialog = () => {
	const [open, setOpen] = useState(false)
	const close = (): void => setOpen(false)
	const { dialogRef, dismissProps } = useModalDialog(open, close)
	const titleId = useId()
	const descriptionId = useId()

	return (
		<>
			<button type="button" className="text-action claim-guide-link" aria-haspopup="dialog" onClick={() => setOpen(true)}>
				Antragsschritte anzeigen
			</button>
			<dialog
				ref={dialogRef}
				className="claim-dialog"
				aria-labelledby={titleId}
				aria-describedby={descriptionId}
				onCancel={event => {
					event.preventDefault()
					close()
				}}
				onClose={close}
				{...dismissProps}
			>
				<div className="claim-dialog-shell">
					<header className="claim-dialog-head">
						<div>
							<h2 id={titleId}>Entsch&auml;digung bei der DB beantragen</h2>
							<p id={descriptionId}>Die DB pr&uuml;ft den Anspruch. Bahnsparer reicht nichts ein.</p>
						</div>
						<button type="button" className="icon-button" aria-label="Antragsschritte schlie&szlig;en" onClick={close}>
							<CloseIcon />
						</button>
					</header>
					<ol className="claim-steps">
						<li><span>1</span><p>Melde dich auf bahn.de an.</p></li>
						<li><span>2</span><p>W&auml;hle unter &bdquo;Vergangene Reisen&ldquo; die passende Fahrt.</p></li>
						<li><span>3</span><p>&Ouml;ffne &bdquo;Entsch&auml;digung beantragen&ldquo; und pr&uuml;fe die Angaben.</p></li>
					</ol>
					<div className="claim-dialog-actions">
						<a className="book" href={DB_PAST_JOURNEYS_URL} target="_blank" rel="noreferrer">
							Vergangene Reisen &ouml;ffnen
						</a>
						<a className="text-action" href={DB_CLAIM_HELP_URL} target="_blank" rel="noreferrer">
							Weitere Antragswege ohne DB-Konto
						</a>
					</div>
				</div>
			</dialog>
		</>
	)
}
