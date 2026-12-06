/** One node of an agent-device accessibility snapshot. */
export type DeviceNode = {
	type?: string
	label?: string
	ref?: string
	rect?: { x?: number, y?: number, width?: number, height?: number }
}

export declare const bottomTabRef: (nodes: DeviceNode[], label: string) => string
export declare const topFlowStepRef: (nodes: DeviceNode[], label: string) => string
export declare const uniqueNodeRef: (nodes: DeviceNode[], label: string) => string
export declare const isRetryableAndroidSnapshotFailure: (detail: string) => boolean
export declare const versionAtLeast: (actual: string, required: string) => boolean
export declare const latestRunnerScreenshot: (
	names: string[],
	startedAt: number,
	finishedAt: number,
) => string | null
