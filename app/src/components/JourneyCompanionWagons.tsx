import type { CoachSequence, Wagon, WagonAmenity } from '../lib/wagenreihung.js'

/** Short marks for the amenities worth showing on a carriage. */
const AMENITY_TEXT: Record<WagonAmenity, string> = {
	bike: 'Fahrrad',
	quiet: 'Ruhe',
	family: 'Familie',
	wheelchair: 'Rollstuhl',
	wheelchairToilet: 'Rollstuhl-WC',
	comfort: 'Comfort',
	infant: 'Kleinkind',
	info: 'Info',
}

const WAGON_KIND_TEXT: Record<Wagon['kind'], string> = {
	controlcar: 'Steuerwagen',
	dining: 'Bordrestaurant',
	locomotive: 'Lok',
	carriage: 'Wagen',
}

const naturalList = (values: string[]): string => {
	if (values.length < 2) {
		return values[0] ?? ''
	}
	return `${values.slice(0, -1).join(', ')} und ${values.at(-1)}`
}

// A dining car or a locomotive carries NEITHER class, so a bare
// `firstClass ? '1.' : '2.'` labelled it second class - a seat
// that does not exist. Absent stays absent.
const wagonClass = (wagon: Wagon): string | null => {
	if (wagon.firstClass && wagon.economyClass) {
		return '1./2.'
	}
	if (wagon.firstClass) {
		return '1.'
	}
	return wagon.economyClass ? '2.' : null
}

const servesClass = (wagon: Wagon, firstClass: boolean): boolean =>
	firstClass ? wagon.firstClass : wagon.economyClass

const isOpenFor = (wagon: Wagon, firstClass: boolean): boolean =>
	!wagon.closed && servesClass(wagon, firstClass)

const isText = (part: string | false | null | undefined): part is string => Boolean(part)

const bikeSlotsText = (slots: number): string =>
	`${slots} ${slots === 1 ? 'Stellplatz' : 'Stellpl\u00e4tze'}`

const describeAmenity = (wagon: Wagon, amenity: WagonAmenity): string =>
	amenity === 'bike' && wagon.bikeSlots
		? `${AMENITY_TEXT[amenity]} (${bikeSlotsText(wagon.bikeSlots)})`
		: AMENITY_TEXT[amenity]

const describeWagon = (wagon: Wagon, klass: string | null): string => [
	`Wagen ${wagon.number ?? 'ohne Nummer'}`,
	WAGON_KIND_TEXT[wagon.kind],
	klass && `${klass} Klasse`,
	wagon.sector && `Abschnitt ${wagon.sector}`,
	wagon.closed && 'gesperrt',
	...wagon.amenities.map(one => describeAmenity(wagon, one)),
].filter(isText).join(' \u00b7 ')

const wagonLength = (wagon: Wagon): number => Math.max(1, wagon.end - wagon.start)

const boardingSectors = (wagons: Wagon[], firstClass: boolean): string[] => [...new Set(wagons
	.filter(wagon => isOpenFor(wagon, firstClass))
	.map(wagon => wagon.sector)
	.filter((sector): sector is string => sector !== null))]

const bikeWagonsInfo = (wagons: Wagon[]): { numbers: string[], totalSlots: number } => {
	const openBikeWagons = wagons.filter(wagon => !wagon.closed && wagon.amenities.includes('bike'))
	const numbers = openBikeWagons
		.map(wagon => wagon.number)
		.filter((num): num is number => num !== null)
		.map(String)
	const totalSlots = openBikeWagons.reduce((sum, wagon) => sum + (wagon.bikeSlots ?? 0), 0)
	return { numbers, totalSlots }
}

const WagonCell = ({ wagon, firstClass, share }: {
	wagon: Wagon
	firstClass: boolean
	share: number
}) => {
	// `title` is a hover affordance, and this app ships on phones - so
	// the same sentence also goes in as text. Without it the amenity
	// marks DB returns (Rollstuhl, Fahrrad, Ruhe) are parsed and then
	// reachable by nobody on a touch screen or a screen reader.
	const klass = wagonClass(wagon)
	const described = describeWagon(wagon, klass)
	const className = [
		'jc-wagon',
		isOpenFor(wagon, firstClass) && 'is-mine',
		wagon.closed && 'is-closed',
	].filter(isText).join(' ')
	return (
		<li
			className={className}
			style={{ flexGrow: share }}
			title={described}
		>
			<span className="sr-only">{described}</span>
			<span className="jc-wagon-class" aria-hidden="true">
				{wagon.kind === 'dining' ? 'Rest.' : klass ?? ''}
			</span>
		</li>
	)
}

const BoardingCaption = ({ sectors, bikeWagons, bikeSlots, firstClass }: {
	sectors: string[]
	bikeWagons: string[]
	bikeSlots: number
	firstClass: boolean
}) => (
	<p className="caption jc-boarding-sector">
		<strong>{firstClass ? '1.' : '2.'} Klasse:</strong>{' '}
		{sectors.length === 1 ? 'Abschnitt' : 'Abschnitte'} {naturalList(sectors)}
		{bikeWagons.length > 0 && (
			<>
				{' \u00b7 '}Fahrrad in {bikeWagons.length === 1 ? 'Wagen' : 'den Wagen'} {naturalList(bikeWagons)}
				{bikeSlots > 0 && <> ({bikeSlotsText(bikeSlots)})</>}
			</>
		)}
	</p>
)

/**
 * Where each carriage stops on the platform (F3): a card with the class
 * blocks drawn to scale along the platform and the sector letters under them,
 * so "stand at D" is one glance. Only facts the data has reach the caption.
 */
export const WagonCard = ({ sequence, line, firstClass }: {
	sequence: CoachSequence
	line: string
	firstClass: boolean
}) => {
	const total = sequence.wagons.reduce((sum, wagon) => sum + wagonLength(wagon), 0)
	const shareOf = (wagon: Wagon): number => (wagonLength(wagon) / Math.max(1, total)) * 100
	const sectors = boardingSectors(sequence.wagons, firstClass)
	const bikes = bikeWagonsInfo(sequence.wagons)
	return (
		<section className="card jc-wagons" aria-label={`Wagenreihung ${line}`}>
			<div className="jc-wagons-head">
				<strong>Wagenreihung {line}</strong>
				{(sequence.platform || sequence.trainSeries) && (
					<span className="caption">
						{sequence.trainSeries && (
							<span className="jc-wagons-series">{sequence.trainSeries}</span>
						)}
						{sequence.trainSeries && sequence.platform && ' \u00b7 '}
						{sequence.platform && (
							<>
								Gleis {sequence.platform}
								{sequence.platformChanged && (
									<span className="jc-wagons-changed"> (statt {sequence.plannedPlatform})</span>
								)}
							</>
						)}
					</span>
				)}
			</div>
			{sequence.differsFromSchedule && (
				<p className="caption jc-wagons-deviated">Ge&auml;nderte Wagenreihung</p>
			)}
			<ol className="jc-wagon-row">
				{sequence.wagons.map((wagon, index) => (
					<WagonCell
						key={`${wagon.number ?? 'x'}-${index}`}
						wagon={wagon}
						firstClass={firstClass}
						share={shareOf(wagon)}
					/>
				))}
			</ol>
			{/* Purely the visual alignment aid - each carriage already names its
			    own sector in the row above, so reading it out twice is noise. */}
			<ol className="jc-wagon-sectors" aria-hidden="true">
				{sequence.wagons.map((wagon, index) => (
					<li
						key={`s${wagon.number ?? 'x'}-${index}`}
						style={{ flexGrow: shareOf(wagon) }}
					>
						{wagon.sector ?? ''}
					</li>
				))}
			</ol>
			{sectors.length > 0 && (
				<BoardingCaption
					sectors={sectors}
					bikeWagons={bikes.numbers}
					bikeSlots={bikes.totalSlots}
					firstClass={firstClass}
				/>
			)}
		</section>
	)
}
