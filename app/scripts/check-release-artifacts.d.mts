/** Counts of a release tree that leaks no development or source material. */
export type ReleaseTreeSummary = { files: number, scripts: number }

/** Rejects when the tree holds source files, source maps or development-only markers. */
export declare const inspectReleaseTree: (value: string) => Promise<ReleaseTreeSummary>
