import { useEffect, useState } from 'react'

const matchesMedia = (query: string): boolean =>
	typeof matchMedia === 'function' && matchMedia(query).matches

/** Whether a media query currently matches, following every change. */
export const useMediaQuery = (query: string): boolean => {
	const [matches, setMatches] = useState(() => matchesMedia(query))
	useEffect(() => {
		if (typeof matchMedia !== 'function') {
			return
		}
		const list = matchMedia(query)
		const follow = (): void => setMatches(list.matches)
		follow()
		list.addEventListener('change', follow)
		return () => list.removeEventListener('change', follow)
	}, [query])
	return matches
}
