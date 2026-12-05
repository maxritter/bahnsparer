/**
 * The step rail over the whole search.
 *
 * One rail for the entire journey from the form to the booking, so the
 * traveller always sees where they are and how many questions are left. The
 * search itself is step one - collapsing the form used to leave the flow's own
 * rail starting at "Hinfahrt" with the search floating above it, two
 * navigations pretending to be one.
 *
 * A flexible search asks four questions: Suche, Tag, Zug, Buchen. A fixed-date
 * search already answered Tag in the form, so its rail has three: Suche, Zug,
 * Buchen. For a round trip the repeated direction is named under the rail
 * rather than duplicated inside it.
 */

/** Which of the four rail items describes the screen. */
export type TripStage = 0 | 1 | 2 | 3

const TITLES: Array<{ stage: TripStage, label: string }> = [
	{ stage: 0, label: 'Suche' },
	{ stage: 1, label: 'Tag' },
	{ stage: 2, label: 'Zug' },
	{ stage: 3, label: 'Buchen' },
]

export const TripSteps = ({ stage, reachable, showDay, onStage }: {
	/** The rail item describing what is on screen. */
	stage: TripStage
	/** The highest stage the traveller may jump to, usually the current one. */
	reachable: TripStage
	/** Whether choosing a day is still an unanswered question in this search. */
	showDay: boolean
	onStage: (stage: TripStage) => void
}) => {
	const visible = showDay ? TITLES : TITLES.filter(item => item.stage !== 1)
	return (
		<ol className="trip-steps" aria-label="Schritte">
			{visible.map((item, index) => (
				<li key={item.stage} aria-current={item.stage === stage ? 'step' : undefined}>
					<button
						type="button"
						// Steps already taken stay reachable, so a traveller can correct
						// an earlier answer without starting the search again.
						disabled={item.stage > reachable}
						aria-pressed={item.stage === stage}
						onClick={() => onStage(item.stage)}
					>
						<span className="trip-step-number" aria-hidden="true">{index + 1}</span>
						{item.label}
					</button>
				</li>
			))}
		</ol>
	)
}
