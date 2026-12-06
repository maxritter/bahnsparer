/**
 * The native progress value behind a drawn bar. The bar animates with a
 * transform, which a styled `<progress>` cannot do, so this element carries
 * the value for assistive technology and stays visually hidden.
 */
export const ProgressValue = ({ label, done, total, text }: {
	label: string
	done: number
	total: number
	text: string
}) => (
	<progress className="sr-only" aria-label={label} aria-valuetext={text} value={done} max={total} />
)
