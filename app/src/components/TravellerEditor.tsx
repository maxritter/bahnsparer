import { useEffect, useRef, useState } from 'react'
import {
	BAHNCARD_LABELS, BAHNCARD_ORDER, CAN_HOLD_BAHNCARD, SELECTABLE_TRAVELLERS, travellerName,
} from '../lib/labels.js'
import { canHoldDeutschlandTicket, type BahnCard, type Traveller, type TravellerType } from '../lib/types.js'
import { BikeIcon, ChevronIcon, CloseIcon, PlusIcon, TrashIcon } from './Icons.js'

const MAX_TRAVELLERS = 6

/** The age band under each type in the menu; the name is the option itself. */
const AGE_BANDS: Partial<Record<TravellerType, string>> = {
	ERWACHSENER: '27 bis 64 Jahre',
	SENIOR: 'ab 65 Jahren',
	JUGENDLICHER: '15 bis 26 Jahre',
	KIND: '6 bis 14 Jahre',
}

/**
 * "17 Jahre" for a youth with an age - the age is what DB prices, so the chip
 * shows it instead of a fourth control; otherwise the person's name.
 */
const typeChip = (traveller: Traveller): string =>
	traveller.type === 'JUGENDLICHER' && traveller.age !== undefined
		? `${traveller.age} Jahre`
		: travellerName(traveller.type)

/**
 * "BahnCard 50" - the class only when it is the unusual one, so three chips
 * stay on one 390 px line (Max, 2026-09-08: "everything within one line").
 */
const bahncardChip = (card: BahnCard): string => BAHNCARD_LABELS[card].replace(', 2. Kl.', '')

type Menu = { index: number, kind: 'type' | 'card' }
const TYPE: Menu['kind'] = 'type'
const CARD: Menu['kind'] = 'card'

/**
 * One row per person, each choice a chip in that row - type, BahnCard,
 * D-Ticket - which is how DB prices a group, and the only way two people with
 * different BahnCards get the right total. A tap on a chip opens exactly that
 * one choice; nothing hides behind a second level (2026-09 redesign, after
 * Max found the BahnCard three taps deep behind "Aendern").
 *
 * The card's class matters independently of the journey's: measured in 1st
 * class, a BahnCard 50 bought for 1st class prices 25 EUR below the same card
 * bought for 2nd, so both variants are offered rather than inferred.
 */
export const TravellerEditor = ({ travellers, bikeCarriage, onChange, onBikeCarriage, layout = 'compact' }: {
	travellers: Traveller[]
	bikeCarriage?: boolean
	onChange: (next: Traveller[]) => void
	onBikeCarriage?: (next: boolean) => void
	layout?: 'compact' | 'fields'
}) => {
	const patch = (index: number, part: Partial<Traveller>): void =>
		onChange(travellers.map((traveller, i) => (i === index ? { ...traveller, ...part } : traveller)))

	const paying = travellers.filter(traveller => traveller.type !== 'HUND').length
	// One paying traveller has to remain, or DB returns no offer at all and
	// the whole calendar renders empty.
	const removable = (traveller: Traveller): boolean =>
		travellers.length > 1 && (paying > 1 || traveller.type === 'HUND')

	// At most one menu is open; a tap anywhere else or Escape closes it.
	const [menu, setMenu] = useState<Menu | null>(null)
	const openSlot = useRef<HTMLSpanElement | null>(null)
	const isOpen = (index: number, kind: Menu['kind']): boolean =>
		menu !== null && menu.index === index && menu.kind === kind
	const close = (refocus = false): void => {
		if (refocus) openSlot.current?.querySelector('button')?.focus()
		setMenu(null)
	}
	useEffect(() => {
		if (!menu) return
		const onPointerDown = (event: PointerEvent): void => {
			if (event.target instanceof Node && openSlot.current?.contains(event.target)) return
			setMenu(null)
		}
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key !== 'Escape') return
			event.stopPropagation()
			openSlot.current?.querySelector('button')?.focus()
			setMenu(null)
		}
		document.addEventListener('pointerdown', onPointerDown)
		document.addEventListener('keydown', onKeyDown, true)
		return () => {
			document.removeEventListener('pointerdown', onPointerDown)
			document.removeEventListener('keydown', onKeyDown, true)
		}
	}, [menu])

	const slotRef = (index: number, kind: Menu['kind']) =>
		(node: HTMLSpanElement | null): void => {
			if (isOpen(index, kind)) openSlot.current = node
		}

	const changeType = (index: number, traveller: Traveller, type: TravellerType): void => {
		if (type === 'HUND' && traveller.type !== 'HUND' && paying <= 1) return
		patch(index, {
			type,
			bahncard: CAN_HOLD_BAHNCARD(type) ? traveller.bahncard : null,
			age: type === 'JUGENDLICHER' ? traveller.age : undefined,
			deutschlandTicket: canHoldDeutschlandTicket({ ...traveller, type })
				? traveller.deutschlandTicket
				: false,
		})
		// A youth is priced by age: the menu stays open on the age field.
		if (type !== 'JUGENDLICHER') close(true)
	}
	const addPerson = (): void => {
		if (travellers.length >= MAX_TRAVELLERS) return
		onChange([...travellers, { type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false }])
	}

	if (layout === 'fields') return (
		<div className="travellers traveller-fields">
			<div className="traveller-fields-head">
				<span className="caption">Bis zu {MAX_TRAVELLERS} Reisende</span>
				<button type="button" className="chip-button" aria-label="Person hinzuf&uuml;gen" disabled={travellers.length >= MAX_TRAVELLERS} onClick={addPerson}>
					<PlusIcon /> Person hinzuf&uuml;gen
				</button>
			</div>
			<div className="persons">
				{travellers.map((traveller, index) => (
					<div className="person-fields-row" role="group" aria-label={`Person ${index + 1}`} key={index}>
						<div className="traveller-fields-head">
							<strong>Person {index + 1}</strong>
							{removable(traveller) && <button type="button" className="is-quiet" aria-label={`Person ${index + 1} entfernen`} onClick={() => onChange(travellers.filter((_, i) => i !== index))}>Entfernen</button>}
						</div>
						<div className="person-fields-grid">
							<label className="option-inline"><span className="caption">Alter / Reisender</span>
								<select aria-label={`Alter / Reisender f\u00fcr Person ${index + 1}`} value={traveller.type} onChange={event => changeType(index, traveller, event.target.value as TravellerType)}>
									{!SELECTABLE_TRAVELLERS.includes(traveller.type) && <option value={traveller.type} disabled>{travellerName(traveller.type)} (gespeichert)</option>}
									{SELECTABLE_TRAVELLERS.map(type => <option key={type} value={type} disabled={type === 'HUND' && traveller.type !== 'HUND' && paying <= 1}>{AGE_BANDS[type] ?? travellerName(type)}</option>)}
								</select>
							</label>
							{traveller.type === 'JUGENDLICHER' && <label className="option-inline"><span className="caption">Genaues Alter</span>
								<input type="number" min={15} max={26} inputMode="numeric" aria-label={`Alter f\u00fcr Person ${index + 1}`} aria-invalid={traveller.age !== undefined && (traveller.age < 15 || traveller.age > 26) || undefined} value={traveller.age ?? ''} onChange={event => patch(index, { age: event.target.value === '' ? undefined : Number(event.target.value) })} />
							</label>}
							{CAN_HOLD_BAHNCARD(traveller.type) && <label className="option-inline"><span className="caption">BahnCard</span>
								<select aria-label={`BahnCard f\u00fcr Person ${index + 1}`} value={traveller.bahncard ?? ''} onChange={event => patch(index, { bahncard: event.target.value === '' ? null : event.target.value as BahnCard })}>
									<option value="">Keine</option>
									{BAHNCARD_ORDER.map(card => <option key={card} value={card}>{BAHNCARD_LABELS[card].replace('BahnCard ', '').replace('BC Business ', 'Business ')}</option>)}
								</select>
							</label>}
						</div>
						{canHoldDeutschlandTicket(traveller) && <label className="switch option-switch"><input type="checkbox" aria-label={`D-Ticket vorhanden f\u00fcr Person ${index + 1}`} checked={traveller.deutschlandTicket === true} onChange={event => patch(index, { deutschlandTicket: event.target.checked })} /><span>D-Ticket vorhanden</span></label>}
					</div>
				))}
			</div>
		</div>
	)

	return (
		<div className="travellers">
			<div className="persons">
				{travellers.map((traveller, index) => (
					<div className="person" role="group" aria-label={`Person ${index + 1}`} key={index}>
						<span className="choice-slot" ref={slotRef(index, TYPE)}>
							<button
								type="button"
								className={`choice${traveller.type === 'JUGENDLICHER' && traveller.age !== undefined ? ' is-on' : ''}`}
								aria-haspopup="listbox"
								aria-expanded={isOpen(index, TYPE)}
								onClick={() => (isOpen(index, TYPE) ? close() : setMenu({ index, kind: TYPE }))}
							>
								{typeChip(traveller)} <ChevronIcon />
							</button>
							{isOpen(index, TYPE) && (
								<div className="choice-menu" role="listbox" aria-label={`Person ${index + 1}`}>
									{traveller.type === 'JUGENDLICHER' && (
										<label className="choice-menu-age">
											Alter
											<input
												type="number"
												min={15}
												max={26}
												inputMode="numeric"
												autoFocus
												value={traveller.age ?? ''}
												aria-label={`Alter f\u00fcr Person ${index + 1}`}
												aria-invalid={traveller.age !== undefined &&
													(traveller.age < 15 || traveller.age > 26) || undefined}
												onChange={event => {
													patch(index, {
														age: event.target.value === '' ? undefined : Number(event.target.value),
													})
												}}
											/>
										</label>
									)}
									{SELECTABLE_TRAVELLERS.map(type => (
										<button
											type="button"
											role="option"
											key={type}
											aria-selected={traveller.type === type}
											onClick={() => changeType(index, traveller, type)}
										>
											{travellerName(type)}
											{AGE_BANDS[type] && <span className="caption">{AGE_BANDS[type]}</span>}
										</button>
									))}
								</div>
							)}
						</span>

						{CAN_HOLD_BAHNCARD(traveller.type) && (
							<span className="choice-slot" ref={slotRef(index, CARD)}>
								<button
									type="button"
									className={`choice${traveller.bahncard ? ' is-on' : ' is-unset'}`}
									aria-haspopup="listbox"
									aria-expanded={isOpen(index, CARD)}
									onClick={() => (isOpen(index, CARD) ? close() : setMenu({ index, kind: CARD }))}
								>
									{traveller.bahncard ? bahncardChip(traveller.bahncard) : 'ohne BahnCard'} <ChevronIcon />
								</button>
								{isOpen(index, CARD) && (
									<div className="choice-menu" role="listbox" aria-label={`Erm\u00e4\u00dfigung f\u00fcr Person ${index + 1}`}>
										{[null, ...BAHNCARD_ORDER].map(card => (
											<button
												type="button"
												role="option"
												key={card ?? 'none'}
												aria-selected={traveller.bahncard === card}
												onClick={() => {
													patch(index, { bahncard: card })
													close(true)
												}}
											>
												{card ? BAHNCARD_LABELS[card] : 'ohne BahnCard'}
											</button>
										))}
									</div>
								)}
							</span>
						)}

						{/* The visible label is just the ticket; the accessible name
						    keeps saying whose it is. */}
						{canHoldDeutschlandTicket(traveller) && (
							<label className={`choice${traveller.deutschlandTicket === true ? ' is-on' : ' is-unset'}`}>
								{/* The box fills the chip so a tap or an automated click lands on
								    the control itself, not on a label in front of a hidden input. */}
								<input
									type="checkbox"
									aria-label={`D-Ticket vorhanden f\u00fcr Person ${index + 1}`}
									checked={traveller.deutschlandTicket === true}
									onChange={event => patch(index, { deutschlandTicket: event.target.checked })}
								/>
								D-Ticket
							</label>
						)}

						{/* Visible on the row, not inside a menu: Max added four people on
						    the device and found no way to take one away again (2026-09-08). */}
						{removable(traveller) && (
							<button
								type="button"
								className="icon-button choice-remove"
								aria-label={`Person ${index + 1} entfernen`}
								onClick={() => {
									if (menu?.index === index) close()
									onChange(travellers.filter((_, i) => i !== index))
								}}
							>
								<CloseIcon />
							</button>
						)}
					</div>
				))}
			</div>

			{bikeCarriage && onBikeCarriage && (
				<div className="bike-row">
					<BikeIcon />
					<span className="bike-row-copy">
						<strong>Fahrrad mitnehmen</strong>
						<span className="caption">
							Nur Verbindungen mit Fahrradmitnahme. Die Fahrradkarte kaufst du beim Anbieter dazu.
						</span>
					</span>
					<button
						type="button"
						className="icon-button is-danger"
						aria-label="Fahrrad entfernen"
						onClick={() => onBikeCarriage(false)}
					>
						<TrashIcon />
					</button>
				</div>
			)}

			<div className="traveller-actions">
				<button
					type="button"
					className="chip-button"
					aria-label="Person hinzuf&uuml;gen"
					disabled={travellers.length >= MAX_TRAVELLERS}
					onClick={addPerson}
				>
					<PlusIcon /> Person
				</button>
				{onBikeCarriage && !bikeCarriage && (
					<button type="button" className="is-quiet" onClick={() => onBikeCarriage(true)}>
						<BikeIcon /> Fahrrad hinzuf&uuml;gen
					</button>
				)}
			</div>
		</div>
	)
}
