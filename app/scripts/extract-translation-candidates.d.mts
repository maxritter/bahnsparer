/** One visitor-facing source string and where it first appears. */
export type TranslationCandidate = {
	file: string
	line: number
	message: string
}

/** Extract deduplicated visitor-facing source strings from TypeScript and TSX files. */
export function extractTranslationCandidates (files: string[]): Promise<TranslationCandidate[]>
