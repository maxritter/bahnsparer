// One icon set, authored at a single 1.8 stroke weight on a 24 grid.
//
// Emoji and unicode glyphs are not an icon system: they render differently on
// every platform and cannot inherit colour. Everything here is a plain SVG that
// takes `currentColor`, so an icon in the nav bar and the same icon in a card
// are visibly the same drawing.

// Explicit width/height attributes, not CSS: an SVG with only a viewBox
// stretches to fill its container, which turned a 20px seat icon into a
// 600px one inside a flow-layout paragraph. CSS rules still override these
// where a surface wants a different size.
const base = {
	viewBox: '0 0 24 24',
	width: 20,
	height: 20,
	fill: 'none',
	stroke: 'currentColor',
	strokeWidth: 1.8,
	strokeLinecap: 'round' as const,
	strokeLinejoin: 'round' as const,
	'aria-hidden': true,
}

/**
 * Direction of travel, for the two leg headings.
 *
 * A round trip's two halves are otherwise told apart only by the words
 * "Hinfahrt" and "Rueckfahrt", which sit at the same size in the same place and
 * are read as the same shape at a glance. The arrow is the difference somebody
 * actually notices while scrolling past.
 */
export const OutboundIcon = () => (
	<svg {...base}>
		<path d="M4 12h15" />
		<path d="m14 7 5 5-5 5" />
	</svg>
)

export const InboundIcon = () => (
	<svg {...base}>
		<path d="M20 12H5" />
		<path d="m10 7-5 5 5 5" />
	</svg>
)

export const BellIcon = () => (
	<svg {...base}>
		<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
		<path d="M13.7 21a2 2 0 0 1-3.4 0" />
	</svg>
)

export const GridIcon = () => (
	<svg {...base}>
		<rect x="3" y="4" width="18" height="17" rx="2" />
		<path d="M3 10h18M8 2v4M16 2v4" />
	</svg>
)

export const ListIcon = () => (
	<svg {...base}>
		<path d="M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1" />
	</svg>
)

export const SlidersIcon = () => (
	<svg {...base}>
		<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h10M18 18h2" />
		<circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="16" cy="18" r="2" />
	</svg>
)

export const SwapIcon = () => (
	<svg {...base}>
		<path d="M7 4v14M7 18l-3-3M7 18l3-3M17 20V6M17 6l-3 3M17 6l3 3" />
	</svg>
)

export const StarIcon = ({ filled = false }: { filled?: boolean }) => (
	<svg {...base} fill={filled ? 'currentColor' : 'none'}>
		<path d="M12 3.5l2.6 5.3 5.9.9-4.2 4.1 1 5.8-5.3-2.8-5.3 2.8 1-5.8L3.5 9.7l5.9-.9z" />
	</svg>
)

export const CloseIcon = () => (
	<svg {...base}><path d="M6 6l12 12M18 6L6 18" /></svg>
)

/** Opens or closes a disclosure without relying on a platform glyph. */
export const ChevronIcon = ({ up = false }: { up?: boolean }) => (
	<svg {...base}><path d={up ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} /></svg>
)

export const ShareIcon = () => (
	<svg {...base}>
		<path d="M12 16V4" />
		<path d="m7 9 5-5 5 5" />
		<path d="M5 13v6a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6" />
	</svg>
)

export const MapIcon = () => (
	<svg {...base}><path d="M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16M15 5v16" /></svg>
)

export const MinusIcon = () => (<svg {...base}><path d="M5 12h14" /></svg>)

export const PlusIcon = () => (
	<svg {...base}><path d="M12 5v14M5 12h14" /></svg>
)

export const TrashIcon = () => (
	<svg {...base}>
		<path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 7l1 13h10l1-13" />
	</svg>
)

/** Rename. Sits inside the watch heading, where the name it edits already is. */
export const PencilIcon = () => (
	<svg {...base}>
		<path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17v3z" /><path d="M14.5 6.5l3 3" />
	</svg>
)

export const PauseIcon = () => (
	<svg {...base}><path d="M9 5v14M15 5v14" /></svg>
)

export const PlayIcon = () => (
	<svg {...base}><path d="M7 4.5l12 7.5-12 7.5z" /></svg>
)

export const BikeIcon = () => (
	<svg {...base}>
		<circle cx="5.5" cy="17" r="3.5" /><circle cx="18.5" cy="17" r="3.5" />
		<path d="M5.5 17L10 7h4M9 7h5l3.5 10M14 7l1.5-3h2" />
	</svg>
)

/** Found: the line a tapped price alert lands on. */
export const CheckIcon = () => (
	<svg {...base}><path d="M4 13l5 5L20 7" /></svg>
)

export const AlertIcon = () => (
	<svg {...base}>
		<path d="M12 3.5L1.8 20.5h20.4z" /><path d="M12 10v4M12 17.5v.01" />
	</svg>
)

export const InfoIcon = () => (
	<svg {...base}><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8v.01" /></svg>
)

export const TrainIcon = () => (
	<svg {...base}>
		<rect x="5" y="3" width="14" height="13" rx="3" />
		<path d="M5 10h14M8.5 20l-2 2M15.5 20l2 2M9 13v.01M15 13v.01M9 16h6" />
	</svg>
)

/** A saved item. Used by recurring price alerts. */
export const BookmarkIcon = () => (
	<svg {...base}>
		<path d="M6 4h12a1 1 0 0 1 1 1v15l-7-4.2L5 20V5a1 1 0 0 1 1-1z" />
	</svg>
)

/** A rule that renews itself: the weekday repetition of a price alert. */
export const RepeatIcon = () => (
	<svg {...base}>
		<path d="m17 2 4 4-4 4" />
		<path d="M3 11V9a4 4 0 0 1 4-4h14" />
		<path d="m7 22-4-4 4-4" />
		<path d="M21 13v2a4 4 0 0 1-4 4H3" />
	</svg>
)

/** The traveller - the Profil tab (account, settings). */
export const UserIcon = () => (
	<svg {...base}>
		<circle cx="12" cy="8" r="4" />
		<path d="M4 20a8 8 0 0 1 16 0" />
	</svg>
)

export const ClockIcon = () => (
	<svg {...base}><circle cx="12" cy="12" r="9" /><path d="M12 7v5.2l3.2 2" /></svg>
)

export const TicketIcon = () => (
	<svg {...base}>
		<path d="M3 8.5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v1.7a2 2 0 0 0 0 3.6v1.7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1.7a2 2 0 0 0 0-3.6z" />
		<path d="M14 6.5v11" strokeDasharray="2 2.5" />
	</svg>
)

/** One line that forks into two: a journey sold as two tickets. */
export const SplitIcon = () => (
	<svg {...base}>
		<path d="M3 12h5l3.5-5H21M11.5 17H8M8 12l3.5 5" />
		<path d="M18 4.5 21 7l-3 2.5M18 14.5 21 17l-3 2.5" />
	</svg>
)

export const SeatIcon = () => (
	<svg {...base}>
		<path d="M6 4v8a3 3 0 0 0 3 3h6M6 19h13M18 8v11" />
	</svg>
)

/** The price line, for the control that opens it. */
export const ChartIcon = () => (
	<svg {...base}>
		<path d="M4 19V5M4 19h16" />
		<path d="m7 14 3.5-4 3 2.5L20 7" />
	</svg>
)

/** Two sheets: this watch, copied, so the original stays as it is. */
export const CopyIcon = () => (
	<svg {...base}>
		<rect x="9" y="9" width="11" height="11" rx="2" />
		<path d="M5 15V6a2 2 0 0 1 2-2h9" />
	</svg>
)

/** Leaving the app - every fare is bought on bahn.de, never here. */
export const ExternalIcon = () => (
	<svg {...base}>
		<path d="M14 4h6v6" />
		<path d="M20 4 11 13" />
		<path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
	</svg>
)

/** A fare that moved. `up` is the contingent selling out, which costs money. */
export const TrendIcon = ({ up = false }: { up?: boolean }) => (
	<svg {...base}>
		{up
			? <><path d="M4 17 10 11l3.5 3.5L20 8" /><path d="M15 8h5v5" /></>
			: <><path d="M4 7 10 13l3.5-3.5L20 16" /><path d="M15 16h5v-5" /></>}
	</svg>
)

export const GiftIcon = () => (
	<svg {...base}>
		<rect x="3" y="8" width="18" height="4" rx="1" />
		<path d="M5 12v8h14v-8M12 8v12M12 8H8.5A2.5 2.5 0 1 1 11 5.5L12 8Zm0 0h3.5A2.5 2.5 0 1 0 13 5.5L12 8Z" />
	</svg>
)

export const ExternalLinkIcon = () => (
	<svg {...base}>
		<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
	</svg>
)

export const HeartIcon = () => (
	<svg {...base} fill="currentColor" stroke="none">
		<path d="M12 21s-1.3-.8-2.9-2.1C5.8 16.2 2 12.5 2 8.4 2 5.4 4.3 3 7.3 3c1.9 0 3.6 1 4.7 2.5C13.1 4 14.8 3 16.7 3 19.7 3 22 5.4 22 8.4c0 4.1-3.8 7.8-7.1 10.5C13.3 20.2 12 21 12 21Z" />
	</svg>
)
