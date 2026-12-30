import { useEffect, useRef, useState, type RefObject } from 'react'
import {
	BAHNCARD_LABELS, BAHNCARD_ORDER, CAN_HOLD_BAHNCARD, INTERNATIONAL_CARD_ORDER, SELECTABLE_TRAVELLERS, travellerName,
} from '../lib/labels.js'
import { canHoldDeutschlandTicket, type BahnCard, type Traveller, type TravellerType } from '../lib/types.js'
import { BikeIcon, ChevronIcon, CloseIcon, TrashIcon } from './Icons.js'

/** The age band under each type in the menu; the name is the option itself. */
export const AGE_BANDS: Partial<Record<TravellerType, string>> = {
	ERWACHSENER: '27 bis 64 Jahre',
	SENIOR: 'ab 65 Jahren',
	JUGENDLICHER: '15 bis 26 Jahre',
	KIND: '6 bis 14 Jahre',
	KLEINKIND: '0 bis 5 Jahre',
}

const AGE_LIMITS: Partial<Record<TravellerType, { min: number, max: number }>> = {
	KLEINKIND: { min: 0, max: 5 },
	KIND: { min: 6, max: 14 },
	JUGENDLICHER: { min: 15, max: 26 },
}

const ageLimitsOf = (type: TravellerType): { min: number, max: number } | undefined => AGE_LIMITS[type]

/** True only for an entered age outside the traveller type's allowed band. */
const ageOutOfRange = (age: number | undefined, type: TravellerType = 'JUGENDLICHER'): boolean => {
	const limits = ageLimitsOf(type)
	return age !== undefined && limits !== undefined && (age < limits.min || age > limits.max)
}

/** `aria-invalid` for the age field: present only when the age is out of range. */
export const ageInvalid = (age: number | undefined, type: TravellerType = 'JUGENDLICHER'): true | undefined =>
	ageOutOfRange(age, type) || undefined

/** The number field's value as an age, or no age for an empty field. */
export const ageFromInput = (value: string): number | undefined => (value === '' ? undefined : Number(value))

/** Dogs and under-sixes return no DB offer on their own. */
const isNonPaying = (type: TravellerType): boolean => type === 'HUND' || type === 'KLEINKIND'

/** A non-paying traveller (dog or under-6 child) may not replace the last paying traveller. */
export const nonPayingBlocked = (current: TravellerType, next: TravellerType, paying: number): boolean =>
	isNonPaying(next) && !isNonPaying(current) && paying <= 1

export const payingCount = (travellers: Traveller[]): number =>
	travellers.filter(traveller => !isNonPaying(traveller.type)).length

/**
 * One paying traveller has to remain, or DB returns no offer at all and
 * the whole calendar renders empty.
 */
export const canRemove = (travellers: Traveller[], paying: number, traveller: Traveller): boolean =>
	travellers.length > 1 && (paying > 1 || isNonPaying(traveller.type))

/** The patch for a new traveller type: drops what that type cannot hold. */
export const retyped = (traveller: Traveller, type: TravellerType): Partial<Traveller> => {
	const limits = ageLimitsOf(type)
	const keepAge = limits !== undefined && traveller.age !== undefined &&
		traveller.age >= limits.min && traveller.age <= limits.max
	return {
		type,
		bahncard: CAN_HOLD_BAHNCARD(type) ? traveller.bahncard : null,
		age: keepAge ? traveller.age : undefined,
		deutschlandTicket: canHoldDeutschlandTicket({ ...traveller, type })
			? traveller.deutschlandTicket
			: false,
	}
}

/**
 * "17 Jahre" for a youth or child with an explicit age - the age is what
 * DB and European Sleeper price, so the chip shows it instead of a fourth
 * control; otherwise the person's name.
 */
const typeChip = (traveller: Traveller): string =>
	ageLimitsOf(traveller.type) !== undefined && traveller.age !== undefined
		? `${traveller.age} Jahre`
		: travellerName(traveller.type)

/**
 * "BahnCard 50" - the class only when it is the unusual one, so three chips
 * stay on one 390 px line (Max, 2026-09-08: "everything within one line").
 */
const bahncardChip = (card: BahnCard): string => BAHNCARD_LABELS[card].replace(', 2. Kl.', '')

const onOff = (on: boolean): string => (on ? ' is-on' : ' is-unset')

export type MenuKind = 'type' | 'card'
type Menu = { index: number, kind: MenuKind }

/** Closes the open menu on a tap outside its slot or on Escape. */
const useDismissMenu = (menu: Menu | null, openSlot: RefObject<HTMLSpanElement | null>, dismiss: () => void) => {
	useEffect(() => {
		if (!menu) {
			return
		}
		const onPointerDown = (event: PointerEvent): void => {
			const inside = event.target instanceof Node && openSlot.current?.contains(event.target)
			if (!inside) {
				dismiss()
			}
		}
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key === 'Escape') {
				event.stopPropagation()
				openSlot.current?.querySelector('button')?.focus()
				dismiss()
			}
		}
		document.addEventListener('pointerdown', onPointerDown)
		document.addEventListener('keydown', onKeyDown, true)
		return () => {
			document.removeEventListener('pointerdown', onPointerDown)
			document.removeEventListener('keydown', onKeyDown, true)
		}
	}, [menu])
}

/** At most one menu is open; a tap anywhere else or Escape closes it. */
export const useChoiceMenu = () => {
	const [menu, setMenu] = useState<Menu | null>(null)
	const openSlot = useRef<HTMLSpanElement | null>(null)
	const isOpen = (index: number, kind: MenuKind): boolean =>
		menu?.index === index && menu.kind === kind
	const close = (refocus = false): void => {
		if (refocus) {
			openSlot.current?.querySelector('button')?.focus()
		}
		setMenu(null)
	}
	const toggle = (index: number, kind: MenuKind): void => {
		setMenu(isOpen(index, kind) ? null : { index, kind })
	}
	useDismissMenu(menu, openSlot, () => setMenu(null))

	const slotRef = (index: number, kind: MenuKind) =>
		(node: HTMLSpanElement | null): void => {
			if (isOpen(index, kind)) {
				openSlot.current = node
			}
		}

	return { menu, isOpen, close, toggle, slotRef }
}

export type ChoiceMenu = ReturnType<typeof useChoiceMenu>

type PersonProps = {
	traveller: Traveller
	index: number
	onPatch: (part: Partial<Traveller>) => void
}

/** The "fields" layout's row: one labelled control per choice. */
export const PersonFieldsRow = ({ traveller, index, paying, removable, onPatch, onChangeType, onRemove }: PersonProps & {
	paying: number
	removable: boolean
	onChangeType: (type: TravellerType) => void
	onRemove: () => void
}) => {
	const person = index + 1
	const ageLimits = ageLimitsOf(traveller.type)
	return (
		<fieldset className="person-fields-row" aria-label={`Person ${person}`}>
			<div className="traveller-fields-head">
				<strong>Person {person}</strong>
				{removable && <button type="button" className="is-quiet" aria-label={`Person ${person} entfernen`} onClick={onRemove}>Entfernen</button>}
			</div>
			<div className="person-fields-grid">
				<label className="option-inline"><span className="caption">Alter / Reisender</span>
					<select aria-label={`Alter / Reisender f\u00fcr Person ${person}`} value={traveller.type} onChange={event => onChangeType(event.target.value as TravellerType)}>
						{!SELECTABLE_TRAVELLERS.includes(traveller.type) && <option value={traveller.type} disabled>{travellerName(traveller.type)} (gespeichert)</option>}
						{SELECTABLE_TRAVELLERS.map(type => <option key={type} value={type} disabled={nonPayingBlocked(traveller.type, type, paying)}>{AGE_BANDS[type] ?? travellerName(type)}</option>)}
					</select>
				</label>
				{ageLimits && <label className="option-inline"><span className="caption">Genaues Alter</span>
					<input type="number" min={ageLimits.min} max={ageLimits.max} inputMode="numeric" aria-label={`Alter f\u00fcr Person ${person}`} aria-invalid={ageInvalid(traveller.age, traveller.type)} value={traveller.age ?? ''} onChange={event => onPatch({ age: ageFromInput(event.target.value) })} />
				</label>}
				{CAN_HOLD_BAHNCARD(traveller.type) && <label className="option-inline"><span className="caption">BahnCard</span>
					<select aria-label={`BahnCard f\u00fcr Person ${person}`} value={traveller.bahncard ?? ''} onChange={event => onPatch({ bahncard: event.target.value === '' ? null : event.target.value as BahnCard })}>
						<option value="">Keine</option>
						{BAHNCARD_ORDER.map(card => <option key={card} value={card}>{BAHNCARD_LABELS[card].replace('BahnCard ', '').replace('BC Business ', 'Business ')}</option>)}
						<optgroup label="Weitere Bahnkarten (AT / CH / NL)">
							{INTERNATIONAL_CARD_ORDER.map(card => <option key={card} value={card}>{BAHNCARD_LABELS[card]}</option>)}
						</optgroup>
					</select>
				</label>}
			</div>
			{canHoldDeutschlandTicket(traveller) && <label className="switch option-switch"><input type="checkbox" aria-label={`D-Ticket vorhanden f\u00fcr Person ${person}`} checked={traveller.deutschlandTicket === true} onChange={event => onPatch({ deutschlandTicket: event.target.checked })} /><span>D-Ticket vorhanden</span></label>}
		</fieldset>
	)
}

const TYPE: MenuKind = 'type'
const CARD: MenuKind = 'card'

/** The type chip and its menu, with the age field for a youth. */
const TypeChoice = ({ traveller, index, paying, menu, onPatch, onChangeType }: PersonProps & {
	paying: number
	menu: ChoiceMenu
	onChangeType: (type: TravellerType) => void
}) => {
	const open = menu.isOpen(index, TYPE)
	const ageLimits = ageLimitsOf(traveller.type)
	return (
		<span className="choice-slot" ref={menu.slotRef(index, TYPE)}>
			<button
				type="button"
				className={`choice${ageLimits !== undefined && traveller.age !== undefined ? ' is-on' : ''}`}
				aria-haspopup="listbox"
				aria-expanded={open}
				onClick={() => menu.toggle(index, TYPE)}
			>
				{typeChip(traveller)} <ChevronIcon />
			</button>
			{open && (
				<div className="choice-menu" role="listbox" aria-label={`Person ${index + 1}`}>
					{ageLimits && (
						<label className="choice-menu-age">
							{'Alter'}
							<input
								type="number"
								min={ageLimits.min}
								max={ageLimits.max}
								inputMode="numeric"
								autoFocus
								value={traveller.age ?? ''}
								aria-label={`Alter f\u00fcr Person ${index + 1}`}
								aria-invalid={ageInvalid(traveller.age, traveller.type)}
								onChange={event => {
									onPatch({ age: ageFromInput(event.target.value) })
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
							disabled={nonPayingBlocked(traveller.type, type, paying)}
							onClick={() => onChangeType(type)}
						>
							{travellerName(type)}
							{AGE_BANDS[type] && <span className="caption">{AGE_BANDS[type]}</span>}
						</button>
					))}
				</div>
			)}
		</span>
	)
}

/** The BahnCard chip and its menu. */
const CardChoice = ({ traveller, index, menu, onPatch }: PersonProps & { menu: ChoiceMenu }) => {
	const open = menu.isOpen(index, CARD)
	return (
		<span className="choice-slot" ref={menu.slotRef(index, CARD)}>
			<button
				type="button"
				className={`choice${onOff(Boolean(traveller.bahncard))}`}
				aria-haspopup="listbox"
				aria-expanded={open}
				onClick={() => menu.toggle(index, CARD)}
			>
				{traveller.bahncard ? bahncardChip(traveller.bahncard) : 'ohne BahnCard'} <ChevronIcon />
			</button>
			{open && (
				<div className="choice-menu" role="listbox" aria-label={`Erm\u00e4\u00dfigung f\u00fcr Person ${index + 1}`}>
					{[null, ...BAHNCARD_ORDER].map(card => (
						<button
							type="button"
							role="option"
							key={card ?? 'none'}
							aria-selected={traveller.bahncard === card}
							onClick={() => {
								onPatch({ bahncard: card })
								menu.close(true)
							}}
						>
							{card ? BAHNCARD_LABELS[card] : 'ohne BahnCard'}
						</button>
					))}
					<div className="choice-menu-section" role="group" aria-label="Weitere Bahnkarten (AT, CH, NL)">
						<span className="choice-menu-heading" aria-hidden="true">AT / CH / NL</span>
						{INTERNATIONAL_CARD_ORDER.map(card => (
							<button
								type="button"
								role="option"
								key={card}
								aria-selected={traveller.bahncard === card}
								onClick={() => {
									onPatch({ bahncard: card })
									menu.close(true)
								}}
							>
								{BAHNCARD_LABELS[card]}
							</button>
						))}
					</div>
				</div>
			)}
		</span>
	)
}

/** The "compact" layout's row: one chip per choice. */
export const PersonChips = ({ traveller, index, paying, menu, removable, onPatch, onChangeType, onRemove }: PersonProps & {
	paying: number
	menu: ChoiceMenu
	removable: boolean
	onChangeType: (type: TravellerType) => void
	onRemove: () => void
}) => (
	<fieldset className="person" aria-label={`Person ${index + 1}`}>
		<TypeChoice traveller={traveller} index={index} paying={paying} menu={menu} onPatch={onPatch} onChangeType={onChangeType} />

		{CAN_HOLD_BAHNCARD(traveller.type) && (
			<CardChoice traveller={traveller} index={index} menu={menu} onPatch={onPatch} />
		)}

		{/* The visible label is just the ticket; the accessible name
		    keeps saying whose it is. */}
		{canHoldDeutschlandTicket(traveller) && (
			<label className={`choice${onOff(traveller.deutschlandTicket === true)}`}>
				{/* The box fills the chip so a tap or an automated click lands on
				    the control itself, not on a label in front of a hidden input. */}
				<input
					type="checkbox"
					aria-label={`D-Ticket vorhanden f\u00fcr Person ${index + 1}`}
					checked={traveller.deutschlandTicket === true}
					onChange={event => onPatch({ deutschlandTicket: event.target.checked })}
				/>
				{'D-Ticket'}
			</label>
		)}

		{/* Visible on the row, not inside a menu: Max added four people on
		    the device and found no way to take one away again (2026-09-08). */}
		{removable && (
			<button
				type="button"
				className="icon-button choice-remove"
				aria-label={`Person ${index + 1} entfernen`}
				onClick={onRemove}
			>
				<CloseIcon />
			</button>
		)}
	</fieldset>
)

export const BikeRow = ({ onRemove }: { onRemove: () => void }) => (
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
			onClick={onRemove}
		>
			<TrashIcon />
		</button>
	</div>
)
