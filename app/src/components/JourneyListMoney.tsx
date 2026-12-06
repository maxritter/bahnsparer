import { useState } from 'react'
import { DELAY_25_MIN } from '../lib/fahrgastrechte.js'
import { formatEuro } from '../lib/filters.js'
import { arrivalDelayMinutes, effectiveJourneyPrice, parseFareDraft, type TrackedJourney } from '../lib/journeys.js'
import { journeySaving } from '../lib/journey-stats.js'
import type { Watch } from '../lib/types.js'
import { FACT_SEPARATOR, sourceLabel } from './JourneyListFormat.js'
import { EuroAmount, MoneyField } from './JourneyListParts.js'

const amountDraft = (amount: number | null): string => (amount === null ? '' : String(amount))

const isPositiveAmount = (amount: number): boolean => Number.isFinite(amount) && amount > 0

/** The balance only matters once a claim is in reach or money already arrived. */
const balanceRelevant = (journey: TrackedJourney, received: number | null): boolean => {
	if (received !== null) {
		return true
	}
	const delay = arrivalDelayMinutes(journey)
	if (delay !== null && delay >= DELAY_25_MIN) {
		return true
	}
	const claim = journey.booking?.claim
	return claim?.possible === true || (claim?.filedCount ?? 0) > 0
}

const BalanceSummary = ({ journey, received }: { journey: TrackedJourney, received: number }) => (
	<section className="journey-balance" aria-label="Deine Reisebilanz">
		<h3>Deine Reisebilanz</h3>
		<dl>
			<div>
				<dt>Ticket</dt>
				<dd className="num">
					<EuroAmount amount={journey.farePaidEur} missing="nicht eingetragen" />
				</dd>
			</div>
			<div>
				<dt>Erhaltene Erstattung</dt>
				<dd className="num journey-balance-minus">
					{'\u2212'}{formatEuro(received)}&nbsp;&euro;
				</dd>
			</div>
			<div className="journey-balance-total">
				<dt>Effektiver Reisepreis</dt>
				<dd className="num">
					<EuroAmount amount={effectiveJourneyPrice(journey)} missing="Fahrpreis fehlt" />
				</dd>
			</div>
		</dl>
		<p className="caption">BahnBonus-Punkte werden nicht als Geldwert verrechnet.</p>
	</section>
)

const CompensationEditor = ({ received, onCompensation, onClose }: {
	received: number | null
	onCompensation: (amount: number | null) => void
	onClose: () => void
}) => {
	const [draft, setDraft] = useState(amountDraft(received))
	const [error, setError] = useState<string | null>(null)
	const submit = (event: React.SubmitEvent<HTMLFormElement>): void => {
		event.preventDefault()
		const parsed = parseFareDraft(draft)
		if (parsed === null || !isPositiveAmount(parsed)) {
			setError('Gib den tats\u00e4chlich erhaltenen Betrag gr\u00f6\u00dfer als 0 Euro ein.')
			return
		}
		setError(null)
		onCompensation(parsed)
		onClose()
	}
	const remove = (): void => {
		onCompensation(null)
		onClose()
	}
	return (
		<form className="journey-compensation-editor" onSubmit={submit}>
			<MoneyField
				label={'Tats\u00e4chlich erhaltene Erstattung'}
				inputProps={{
					'aria-label': 'Tats\u00e4chlich erhaltene Erstattung',
					value: draft,
					placeholder: 'z. B. 44,95',
					onChange: event => {
						setDraft(event.target.value)
						setError(null)
					},
				}}
			/>
			<p className="caption">Trage nur Geld ein, das du bereits erhalten hast.</p>
			{error && <p className="error" role="alert">{error}</p>}
			<div className="journey-fare-actions">
				<button type="submit" className="is-primary">Erstattung speichern</button>
				<button type="button" className="text-action" onClick={onClose}>
					Abbrechen
				</button>
				{received !== null && (
					<button type="button" className="text-action" onClick={remove}>
						Erstattung entfernen
					</button>
				)}
			</div>
		</form>
	)
}

/**
 * Money that actually arrived stays separate from the statutory estimate.
 * Only this traveller-entered amount may reduce the ticket price in the
 * journey balance; a possible or filed claim never does.
 */
export const JourneyBalance = ({ journey, onCompensation }: {
	journey: TrackedJourney
	onCompensation?: (amount: number | null) => void
}) => {
	const received = typeof journey.compensationReceivedEur === 'number'
		? journey.compensationReceivedEur
		: null
	const [editing, setEditing] = useState(false)
	if (!balanceRelevant(journey, received)) {
		return null
	}
	return (
		<div className="journey-balance-block">
			{received !== null && <BalanceSummary journey={journey} received={received} />}
			{onCompensation && !editing && (
				<button type="button" className="book is-quiet" onClick={() => setEditing(true)}>
					{received === null ? 'Erstattung eintragen' : 'Erstattung \u00e4ndern'}
				</button>
			)}
			{onCompensation && editing && (
				<CompensationEditor received={received} onCompensation={onCompensation} onClose={() => setEditing(false)} />
			)}
		</div>
	)
}

const FareLine = ({ journey, editing, onEdit }: { journey: TrackedJourney, editing: boolean, onEdit: () => void }) => {
	const fareLabel = sourceLabel(journey)
	return (
		<p className="caption journey-fare-line">
			{journey.farePaidEur === null
				? <>Fahrpreis nicht bekannt</>
				: (
					<>
						<strong className="num journey-fare-value">{formatEuro(journey.farePaidEur)}&nbsp;&euro;</strong>
						{fareLabel && <> {'\u00b7'} {fareLabel}</>}
					</>
				)}
			{!editing && (
				<>
					{FACT_SEPARATOR}
					<button type="button" className="link-button caption" onClick={onEdit}>
						{journey.farePaidEur === null ? 'Fahrpreis erg\u00e4nzen' : '\u00e4ndern'}
					</button>
				</>
			)}
		</p>
	)
}

const FareEditor = ({ fare, onFare, onClose }: {
	fare: number | null
	onFare: (fare: number | null) => void
	onClose: () => void
}) => {
	const [draft, setDraft] = useState(amountDraft(fare))
	const [error, setError] = useState<string | null>(null)
	const submit = (event: React.SubmitEvent<HTMLFormElement>): void => {
		event.preventDefault()
		const parsed = parseFareDraft(draft)
		if (parsed !== null && !isPositiveAmount(parsed)) {
			setError('Gib einen Fahrpreis gr\u00f6\u00dfer als 0 Euro ein.')
			return
		}
		setError(null)
		onFare(parsed)
		onClose()
	}
	return (
		<form className="journey-fare-editor" onSubmit={submit}>
			<MoneyField
				label={'Fahrpreis f\u00fcr diese Fahrt'}
				inputProps={{
					value: draft,
					'aria-invalid': error !== null,
					placeholder: 'z. B. 89,90',
					onChange: event => setDraft(event.target.value),
				}}
			/>
			<p className="caption claim-hint">
				Hin- und R&uuml;ckfahrt auf einer Fahrkarte? Trage die H&auml;lfte des Gesamtpreises ein.
			</p>
			{error && <p className="error" role="alert">{error}</p>}
			<div className="journey-fare-actions">
				<button type="submit" className="is-primary">Speichern</button>
				<button type="button" className="text-action" onClick={onClose}>
					Abbrechen
				</button>
			</div>
		</form>
	)
}

/**
 * The fare as one caption line with its source and the edit link (F2/F7);
 * the editor, the round-trip hint and the validation open in place.
 */
export const JourneyFare = ({ journey, watches, onFare }: {
	journey: TrackedJourney
	watches: Watch[]
	onFare: (fare: number | null) => void
}) => {
	const [editing, setEditing] = useState(false)
	const saving = journeySaving(journey, watches)
	return (
		<div className="journey-fare">
			<FareLine journey={journey} editing={editing} onEdit={() => setEditing(true)} />
			{editing && <FareEditor fare={journey.farePaidEur} onFare={onFare} onClose={() => setEditing(false)} />}
			{saving && (
				<div className="journey-saving" aria-live="polite">
					<strong>{formatEuro(saving.savedEur)}&nbsp;&euro; gemessene Ersparnis</strong>
					<span className="caption">
						{formatEuro(saving.baselineEur)}&nbsp;&euro; h&ouml;chste passende
						{' '}Preisbeobachtung vor der Buchung
					</span>
				</div>
			)}
		</div>
	)
}
