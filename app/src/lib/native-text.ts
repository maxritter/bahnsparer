let textScaleObserver: ResizeObserver | null = null

/**
 * Publish the platform body text style as an absolute length. Keeping the
 * value absolute prevents nested small-text controls from multiplying the
 * native scale, while the probe's system font tracks live accessibility
 * changes made while the app is open.
 */
export function installNativeTextScale(): void {
	let probe = document.querySelector<HTMLElement>('.native-text-probe')
	if (!probe) {
		probe = document.createElement('span')
		probe.className = 'native-text-probe'
		probe.setAttribute('aria-hidden', 'true')
		document.body.append(probe)
	}

	const sync = () => {
		const size = probe.getBoundingClientRect().width
		if (Number.isFinite(size) && size > 0) {
			document.documentElement.style.setProperty('--native-text-size', `${size}px`)
		}
	}

	sync()
	textScaleObserver?.disconnect()
	if (typeof ResizeObserver !== 'undefined') {
		textScaleObserver = new ResizeObserver(sync)
		textScaleObserver.observe(probe)
	}
}
