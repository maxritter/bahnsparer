import type { ReactElement } from 'react'
import { BellIcon, GridIcon, TrainIcon } from './Icons.js'

export interface ProductEmptyStateProps {
	kind: 'prices' | 'journeys'
	/** Android or iOS: the only platforms where the app can report a price by itself. */
	native?: boolean
	onSearch: () => void
}

const SearchAction = ({ onSearch }: { onSearch: () => void }): ReactElement => (
	<button type="button" className="is-primary product-empty-search" onClick={onSearch}>
		<GridIcon />
		Verbindung suchen
	</button>
)

/**
 * What an alert will look like (P1): dashed and labelled, so it can never be
 * mistaken for a price the app measured. It counts nowhere.
 */
const PriceExample = (): ReactElement => (
	<section className="product-empty-support is-example" aria-label="Beispiel f&uuml;r einen Preisalarm">
		<div className="product-empty-support-heading">
			<h4>So sieht ein Alarm aus</h4>
			<span className="product-empty-example-label">Beispiel</span>
		</div>
		<strong className="product-empty-example-route">Berlin Hbf &rarr; M&uuml;nchen Hbf</strong>
		<div className="product-empty-example-price">
			<span className="caption">Aktuell g&uuml;nstigste Fahrt</span>
			<strong className="num">44,99&nbsp;&euro;</strong>
		</div>
		<span className="caption product-empty-example-trend">&#9660; 12,00&nbsp;&euro; seit letzter Woche</span>
	</section>
)

const JourneyStatistics = (): ReactElement => (
	<div className="product-empty-support" aria-labelledby="journey-statistics-title">
		<div className="product-empty-support-heading">
			<h4 id="journey-statistics-title">Deine sp&auml;tere Bilanz</h4>
		</div>
		<p className="caption product-empty-support-note">
			F&uuml;llt sich mit deiner ersten Fahrt.
		</p>
	</div>
)

const EmptyIntro = ({ prices, native }: { prices: boolean, native: boolean }): ReactElement => {
	if (!prices) {
		return <>Live-Zeiten, Gleise und Anschl&uuml;sse; m&ouml;gliche Entsch&auml;digung ab 60 Minuten.</>
	}
	return native
		? <>Reisetag oder Zeitraum beobachten; neue Tiefstpreise kommen als Mitteilung.</>
		: <>Reisetag oder Zeitraum beobachten; hier aktualisierst du mit &bdquo;Jetzt pr&uuml;fen&ldquo;.</>
}

/** Explain the value and first action before a price alert or journey exists. */
export const ProductEmptyState = ({ kind, native = true, onSearch }: ProductEmptyStateProps): ReactElement => {
	const prices = kind === 'prices'
	const titleId = prices ? 'prices-empty-title' : 'journeys-empty-title'
	return (
		<section className={`product-empty is-${kind}`} aria-labelledby={titleId}>
			<div className="product-empty-main">
				<span className="product-empty-icon" aria-hidden="true">
					{prices ? <BellIcon /> : <TrainIcon />}
				</span>
				<h3 id={titleId}>
					{prices
						? <>Preise automatisch im Blick.</>
						: <>Begleitet bis zur Ankunft.</>}
				</h3>
				<p className="caption product-empty-intro">
					<EmptyIntro prices={prices} native={native} />
				</p>
				<ol className="product-empty-steps">
					{prices ? (
						<>
							<li><span>Verbindung suchen und Reisetag &ouml;ffnen.</span></li>
							<li><span>Auf <strong>&bdquo;Preis beobachten&ldquo;</strong> tippen &ndash; das Limit ist vorbef&uuml;llt.</span></li>
						</>
					) : (
						<>
							<li><span>Verbindung suchen und ausw&auml;hlen.</span></li>
							<li><span>Nach dem Buchen auf <strong>&bdquo;Fahrt verfolgen&ldquo;</strong> tippen.</span></li>
						</>
					)}
				</ol>
				<SearchAction onSearch={onSearch} />
				<p className="caption product-empty-direct">
					{prices
						? <>Oder &uuml;ber <b>+ Neu</b> einen bahn.de-Link &uuml;bernehmen.</>
						: <>Oder &uuml;ber <b>+ Neu</b> einen DB-Navigator- oder bahn.de-Link &uuml;bernehmen.</>}
				</p>
			</div>
			{prices ? <PriceExample /> : <JourneyStatistics />}
		</section>
	)
}
