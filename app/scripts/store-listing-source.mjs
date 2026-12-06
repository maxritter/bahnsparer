/** Read a field's fenced value without treating explanatory Markdown as syntax. */
export function readStoreListingField(doc, localeHeading, field) {
	const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	const locale = new RegExp(`^${escape(localeHeading)}[^\\n]*$`, 'm').exec(doc)
	if (!locale) {
		throw new Error(`Listing source has no ${localeHeading} section`)
	}
	const remaining = doc.slice(locale.index + locale[0].length)
	const nextLocale = /^## /m.exec(remaining)
	const section = remaining.slice(0, nextLocale?.index ?? remaining.length)
	const heading = new RegExp(`^### ${escape(field)}(?:[ \\t][^\\n]*)?$`, 'm').exec(section)
	if (!heading) {
		return null
	}
	const after = section.slice(heading.index + heading[0].length)
	const nextField = /^### /m.exec(after)
	const content = after.slice(0, nextField?.index ?? after.length)
	const fence = /^```[^\n]*\n([\s\S]*?)\n```[ \t]*$/m.exec(content)
	return fence?.[1] ?? null
}
