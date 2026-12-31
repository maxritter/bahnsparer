import { useState } from 'react'
import { InfoIcon } from './Icons.js'
import { Sheet } from './Sheet.js'

export const ReliabilityInfo = ({ reliability, partial, good, period, uncovered }: {
	reliability: number | null
	partial: boolean
	good: boolean
	period: string | null
	uncovered: string[]
}) => {
	const [open, setOpen] = useState(false)
	const label = (
		<>
			<span className={'reliability-dot' + (good ? ' is-good' : '')} aria-hidden="true" />
			<span>{reliability === null
				? 'Zuverl\u00e4ssigkeit nicht bewertbar'
				: <>{reliability}&nbsp;% zuverl&auml;ssig{partial && <> {'\u00b7'} teilweise bewertet</>}</>}</span>
		</>
	)
	return (
		<>
			{reliability === null
				? <span className="connection-reliability caption">{label}</span>
				: (
					<button
						type="button"
						className="connection-reliability reliability-trigger caption"
						aria-haspopup="dialog"
						aria-expanded={open}
						onClick={() => setOpen(true)}
					>
						{label}<InfoIcon />
					</button>
				)}
			<Sheet
				open={open}
				className="reliability-sheet"
				title={'Zuverl\u00e4ssigkeit'}
				onClose={() => setOpen(false)}
				footer={<button type="button" className="is-primary is-block" onClick={() => setOpen(false)}>Verstanden</button>}
			>
				<div className="reliability-explanation">
					<p>Wie wahrscheinlich ist es, dass du alle Anschl&uuml;sse erreichst und p&uuml;nktlich ankommst?</p>
					<p>Ausf&auml;lle z&auml;hlen mit. Unter 6 min Versp&auml;tung gilt als p&uuml;nktlich.</p>
					{partial && <p>Teilweise bewertet: Der Wert gilt nur f&uuml;r die Abschnitte mit Daten.</p>}
					<details>
						<summary>Berechnung und Datenbasis</summary>
						<p>Das Modell sch&auml;tzt die Chancen f&uuml;r die bewertbaren Umstiege und die p&uuml;nktliche Ankunft. Die anhand zur&uuml;ckgehaltener Fahrten kalibrierten Chancen werden multipliziert.</p>
						<p>Ein Anschluss gilt im Modell als erreicht, wenn am Reisetag mindestens 5 Minuten zum Umsteigen bleiben.</p>
						{period && <p>Datenzeitraum: {period}.</p>}
						{uncovered.length > 0 && <p>Ohne Daten: {uncovered.join(', ')}.</p>}
						<p>Je nach Datenlage nutzt die App den einzelnen Zug, vergleichbare Z&uuml;ge oder den Nahverkehr am Halt. Abschnitte ohne Daten bleiben unbewertet.</p>
					</details>
				</div>
			</Sheet>
		</>
	)
}
