import type { Traveller, TravellerType } from '../lib/types.js'
import { BikeIcon, PlusIcon } from './Icons.js'
import {
	BikeRow, canRemove, nonPayingBlocked, payingCount, PersonChips, PersonFieldsRow, retyped, useChoiceMenu, type ChoiceMenu,
} from './TravellerEditorParts.js'

const MAX_TRAVELLERS = 6

type PersonEditing = {
	travellers: Traveller[]
	paying: number
	removable: (traveller: Traveller) => boolean
	patch: (index: number, part: Partial<Traveller>) => void
	remove: (index: number) => void
	changeType: (index: number, traveller: Traveller, type: TravellerType) => void
	addPerson: () => void
}

const FieldsLayout = ({ travellers, paying, removable, patch, remove, changeType, addPerson }: PersonEditing) => {
	return (
		<div className="travellers traveller-fields">
			<div className="traveller-fields-head">
				<span className="caption">Bis zu {MAX_TRAVELLERS} Reisende</span>
				<button type="button" className="chip-button" aria-label="Person hinzuf&uuml;gen" disabled={travellers.length >= MAX_TRAVELLERS} onClick={addPerson}>
					<PlusIcon /> Person hinzuf&uuml;gen
				</button>
			</div>
			<div className="persons">
				{travellers.map((traveller, index) => (
					<PersonFieldsRow
						// Deliberate index key (Sonar S6479): rows are positional and fully
						// controlled, and after removing a row keyboard focus stays on the
						// remove button of the row that moves up into its place.
						key={index}
						traveller={traveller}
						index={index}
						paying={paying}
						removable={removable(traveller)}
						onPatch={part => patch(index, part)}
						onChangeType={type => changeType(index, traveller, type)}
						onRemove={() => remove(index)}
					/>
				))}
			</div>
		</div>
	)
}

const ChipsLayout = ({ travellers, paying, removable, patch, remove, changeType, addPerson, menu, bikeCarriage, onBikeCarriage }: PersonEditing & {
	menu: ChoiceMenu
	bikeCarriage?: boolean
	onBikeCarriage?: (next: boolean) => void
}) => {
	return (
		<div className="travellers">
			<div className="persons">
				{travellers.map((traveller, index) => (
					<PersonChips
						// Deliberate index key (Sonar S6479), as in FieldsLayout: positional,
						// fully controlled rows keep focus on the next row's remove button.
						key={index}
						traveller={traveller}
						index={index}
						paying={paying}
						menu={menu}
						removable={removable(traveller)}
						onPatch={part => patch(index, part)}
						onChangeType={type => changeType(index, traveller, type)}
						onRemove={() => {
							if (menu.menu?.index === index) {
								menu.close()
							}
							remove(index)
						}}
					/>
				))}
			</div>

			{bikeCarriage && onBikeCarriage && <BikeRow onRemove={() => onBikeCarriage(false)} />}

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
	const remove = (index: number): void => onChange(travellers.filter((_, i) => i !== index))

	const paying = payingCount(travellers)
	const removable = (traveller: Traveller): boolean => canRemove(travellers, paying, traveller)

	const menu = useChoiceMenu()

	const changeType = (index: number, traveller: Traveller, type: TravellerType): void => {
		if (nonPayingBlocked(traveller.type, type, paying)) {
			return
		}
		patch(index, retyped(traveller, type))
		// A youth is priced by age: the menu stays open on the age field.
		if (type !== 'JUGENDLICHER') {
			menu.close(true)
		}
	}
	const addPerson = (): void => {
		if (travellers.length >= MAX_TRAVELLERS) {
			return
		}
		onChange([...travellers, { type: 'ERWACHSENER', bahncard: null, deutschlandTicket: false }])
	}

	const editing: PersonEditing = { travellers, paying, removable, patch, remove, changeType, addPerson }
	if (layout === 'fields') {
		return <FieldsLayout {...editing} />
	}
	return <ChipsLayout {...editing} menu={menu} bikeCarriage={bikeCarriage} onBikeCarriage={onBikeCarriage} />
}
