/**
 * The bottom of the tree, in device pixels.
 *
 * iOS carries an `application` node with the window bounds on it. Android does
 * not - its UiAutomator tree starts at the WebView - so the screen is taken
 * from the furthest bottom edge any node reaches. Measured on a Pixel 7a on
 * 2026-08-18 that is exactly 2400, the device's own height.
 */
const screenBottom = (nodes) => {
	const application = nodes.find(node => node.type?.toLowerCase() === 'application')
	const declared = application?.rect?.height
	if (declared) {
		return declared
	}
	return nodes.reduce(
		(lowest, node) => Math.max(lowest, (node.rect?.y ?? 0) + (node.rect?.height ?? 0)),
		0,
	)
}

/**
 * The navigation tab with this label, never a content action that shares it.
 *
 * Matched on the label and on sitting in the bottom fifth of the screen, NOT on
 * the node's type. The two platforms disagree about that and only one of them
 * was ever checked: agent-device reports iOS roles (`Button`) but hands back
 * Android's raw class names, and this app's tabs arrive as `android.view.View`.
 * The old type test therefore matched nothing on Android, and the synthetic
 * iOS-shaped fixture in the unit test hid it - `npm run device:smoke` failed on
 * its first tab press with "The device snapshot has no application bounds."
 */
export const bottomTabRef = (nodes, label) => {
	const screenHeight = screenBottom(nodes)
	if (!screenHeight) {
		throw new Error('The device snapshot has no bounds on any node.')
	}

	const matches = nodes.filter(node =>
		(node.label === label || node.label?.startsWith(`${label},`)) &&
		node.rect?.y >= screenHeight * 0.8 &&
		node.ref)
	if (matches.length !== 1) {
		throw new Error(`Expected one bottom navigation button for ${label}, found ${matches.length}.`)
	}
	return `@${matches[0].ref}`
}

/** Select a search-flow step above the content, never the same-named bottom tab. */
export const topFlowStepRef = (nodes, label) => {
	const screenHeight = screenBottom(nodes)
	if (!screenHeight) {
		throw new Error('The device snapshot has no bounds on any node.')
	}

	const matches = nodes.filter(node =>
		node.label === label &&
		(node.rect?.y ?? screenHeight) < screenHeight * 0.4 &&
		node.ref)
	if (matches.length !== 1) {
		throw new Error(`Expected one top flow step for ${label}, found ${matches.length}.`)
	}
	return `@${matches[0].ref}`
}

/** Resolve one exact label from the current snapshot instead of re-querying a flaky native tree. */
export const uniqueNodeRef = (nodes, label) => {
	const matches = nodes.filter(node => node.label === label && node.ref)
	if (matches.length !== 1) {
		throw new Error(`Expected one node labelled ${label}, found ${matches.length}.`)
	}
	return `@${matches[0].ref}`
}

/** Retry only the transient helper-retirement race agent-device names itself. */
export const isRetryableAndroidSnapshotFailure = detail =>
	detail.includes('android_snapshot_helper_retirement_unconfirmed') ||
	detail.includes('Android snapshot helper could not confirm release of device automation ownership')

export const versionAtLeast = (actual, required) => {
	const parts = value => value.split('.').map(part => Number.parseInt(part, 10) || 0)
	const left = parts(actual)
	const right = parts(required)
	for (let index = 0; index < Math.max(left.length, right.length); index++) {
		if ((left[index] || 0) > (right[index] || 0)) {
			return true
		}
		if ((left[index] || 0) < (right[index] || 0)) {
			return false
		}
	}
	return true
}

/** Pick the runner PNG created inside the bounded capture window. */
export const latestRunnerScreenshot = (names, startedAt, finishedAt) => names
	.map(name => ({ name, timestamp: Number(/^screenshot-(\d+)\.png$/.exec(name)?.[1]) }))
	.filter(entry => Number.isSafeInteger(entry.timestamp) &&
		entry.timestamp >= startedAt && entry.timestamp <= finishedAt)
	.sort((left, right) => right.timestamp - left.timestamp)[0]?.name ?? null
