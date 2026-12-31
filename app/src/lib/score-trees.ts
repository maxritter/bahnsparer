// Shared arithmetic for the shipped score artifacts (`score.ts`): tree
// evaluation, feature-name checks and feature vectors.

/** A leaf value, or `[feature index, threshold, left, right]` (optional `1` when NaN goes left). */
export type TreeNode =
	| number
	| [number, number, TreeNode, TreeNode]
	| [number, number, TreeNode, TreeNode, 1]

export interface ArrivalQuantileSubModel {
	baseline: number
	trees: TreeNode[]
}

export const logistic = (value: number): number => 1 / (1 + Math.exp(-value))

export const treeValue = (root: TreeNode, features: number[]): number => {
	let node = root
	while (Array.isArray(node)) {
		const [feature, threshold, left, right, missingLeft] = node
		const value = features[feature]
		const goLeft = Number.isNaN(value) ? missingLeft === 1 : (value ?? 0) <= threshold
		node = goLeft ? left : right
	}
	return node
}

export const treeSum = (trees: TreeNode[], features: number[]): number =>
	trees.reduce<number>((sum, tree) => sum + treeValue(tree, features), 0)

export const quantileValue = (
	model: ArrivalQuantileSubModel, features: number[],
): number => model.baseline + treeSum(model.trees, features)

export const assertKnownFeatures = (
	features: string[], supported: Set<string>, artifact: string,
): void => {
	const unknown = features.filter(feature => !supported.has(feature))
	if (unknown.length > 0) {
		throw new Error(`${artifact} uses unknown features: ${unknown.join(', ')}`)
	}
}

/**
 * The model's feature vector, in its own order. A feature without a usable
 * runtime value is an artifact the app cannot evaluate, so it throws.
 */
export const runtimeFeatures = (
	features: string[],
	values: Record<string, number | undefined>,
	artifact: string,
	usable: (value: number, feature: string) => boolean = () => true,
): number[] => {
	const known = new Map(Object.entries(values))
	return features.map(feature => {
		const value = known.get(feature)
		if (value === undefined || !usable(value, feature)) {
			throw new Error(`${artifact} feature has no runtime value: ${feature}`)
		}
		return value
	})
}

/** 1 on Saturday and Sunday in the device's zone, as the models were fitted. */
export const weekendFlag = (date: Date): number => (date.getDay() === 0 || date.getDay() === 6 ? 1 : 0)

/** The quantile pair, p90 raised to at least p50 after its fitted offset. */
export const quantilePair = (
	p50Model: ArrivalQuantileSubModel,
	p90Model: ArrivalQuantileSubModel,
	p90OffsetMinutes: number,
	features: number[],
): { p50: number, p90: number } => {
	const p50 = quantileValue(p50Model, features)
	const p90 = Math.max(p50, quantileValue(p90Model, features) + p90OffsetMinutes)
	return { p50, p90 }
}
