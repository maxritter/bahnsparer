// Line-level reading of an electron-builder latest*.yml feed for
// verify-desktop-update-metadata.mjs. Deliberately strict: every field is
// matched by its exact indentation, and anything unexpected is an error.

const fieldValue = line => line.slice(line.indexOf(':') + 1).trim()

const ENTRY_PREFIX = /^ {2}- /

const uniqueLineIndex = (lines, pattern, description, channelName) => {
	const matches = lines.flatMap((line, index) => pattern.test(line) ? [index] : [])
	if (matches.length !== 1) {
		throw new Error(`${channelName} must contain exactly one ${description}`)
	}
	return matches[0]
}

const entryField = property => new RegExp(String.raw`^ {4}${property}:\s+\S+\s*$`)

export const topLevelValue = (lines, property, channelName) => {
	const index = uniqueLineIndex(
		lines,
		new RegExp(String.raw`^${property}:\s+\S+\s*$`),
		`top-level ${property} field`,
		channelName,
	)
	return fieldValue(lines[index])
}

const filesSection = (lines, channelName) => {
	const start = uniqueLineIndex(lines, /^files:\s*$/, 'files section', channelName)
	const next = lines.findIndex((line, index) => index > start && /^\S/.test(line))
	return { start, end: next === -1 ? lines.length : next }
}

const entryEnd = (lines, index, sectionEnd) => {
	for (let candidate = index + 1; candidate < sectionEnd; candidate += 1) {
		if (ENTRY_PREFIX.test(lines[candidate])) {
			return candidate
		}
	}
	return sectionEnd
}

export const filesEntries = (lines, channelName) => {
	const section = filesSection(lines, channelName)
	const entries = []
	for (let index = section.start + 1; index < section.end; index += 1) {
		const match = lines[index].match(/^ {2}- url:\s+(\S+)\s*$/)
		if (match) {
			entries.push({ file: match[1], start: index, end: entryEnd(lines, index, section.end) })
		}
	}
	const listItems = lines.slice(section.start + 1, section.end).filter(line => ENTRY_PREFIX.test(line))
	if (entries.length !== listItems.length) {
		throw new Error(`${channelName} contains an unsupported files entry`)
	}
	return entries
}

export const entryValue = (lines, entry, property, channelName) => {
	const relativeIndex = uniqueLineIndex(
		lines.slice(entry.start + 1, entry.end),
		entryField(property),
		`${property} field for ${entry.file}`,
		channelName,
	)
	return fieldValue(lines[entry.start + 1 + relativeIndex])
}

export const optionalEntryValue = (lines, entry, property, channelName) => {
	const pattern = entryField(property)
	const matches = lines.slice(entry.start + 1, entry.end)
		.flatMap((line, index) => pattern.test(line) ? [index] : [])
	if (matches.length > 1) {
		throw new Error(`${channelName} must contain at most one ${property} field for ${entry.file}`)
	}
	if (matches.length === 0) {
		return null
	}
	return fieldValue(lines[entry.start + 1 + matches[0]])
}
