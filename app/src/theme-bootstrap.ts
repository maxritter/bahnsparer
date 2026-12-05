try {
	const preference = localStorage.getItem('bahnsparer.theme') || 'system'
	const dark = preference === 'dark' ||
		(preference === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
	document.documentElement.dataset.theme = dark ? 'dark' : 'light'
} catch {
	document.documentElement.dataset.theme = 'light'
}

export {}
