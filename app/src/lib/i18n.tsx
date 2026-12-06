import {
	createContext, createElement, Fragment, useContext, useEffect, type ElementType, type ReactNode,
} from 'react'
import { jsx as reactJsx, jsxs as reactJsxs } from 'react/jsx-runtime'
import {
	translateAppText, type AppLocale,
} from './i18n-core.js'

const AppLanguageContext = createContext<AppLocale>('de')

/** Supply the selected app language and keep the document language accurate. */
export const AppLanguageProvider = ({ locale, children }: {
	locale: AppLocale
	children: ReactNode
}) => {
	useEffect(() => {
		document.documentElement.lang = locale
	}, [locale])
	return createElement(AppLanguageContext.Provider, { value: locale }, children)
}

export const useAppLocale = (): AppLocale => useContext(AppLanguageContext)

export { translateAppText, type AppLocale } from './i18n-core.js'

const TRANSLATABLE_PROPS = new Set(['alt', 'aria-description', 'aria-label', 'placeholder', 'title'])

const localizeNode = (locale: AppLocale, value: unknown): unknown => {
	if (typeof value === 'string') {
		return translateAppText(locale, value)
	}
	if (Array.isArray(value)) {
		return value.map(item => localizeNode(locale, item))
	}
	return value
}

export const needsIntrinsicLocalization = (props: Record<string, unknown>): boolean => {
	if (typeof props.children === 'string') {
		return /[A-Za-z\u00c0-\u024f]/.test(props.children)
	}
	if (Array.isArray(props.children) && props.children.some(child =>
		typeof child === 'string' && /[A-Za-z\u00c0-\u024f]/.test(child))) {
			return true
		}
	return [...TRANSLATABLE_PROPS].some(name => typeof props[name] === 'string')
}

/** Render one intrinsic element with translated text and accessibility attributes. */
export const LocalizedIntrinsic = ({ as, sourceProps }: {
	as: string
	sourceProps: Record<string, unknown>
}) => {
	const locale = useAppLocale()
	const props: Record<string, unknown> = { ...sourceProps }
	if ('children' in props) {
		props.children = localizeNode(locale, props.children)
	}
	for (const name of TRANSLATABLE_PROPS) {
		if (typeof props[name] === 'string') {
			props[name] = translateAppText(locale, props[name])
		}
	}
	const element = as as ElementType
	return Array.isArray(props.children) ? reactJsxs(element, props) : reactJsx(element, props)
}

/** Localize text inside JSX fragments used for composed sentences and labels. */
export const LocalizedFragment = ({ children }: { children: ReactNode }) => {
	const locale = useAppLocale()
	const localized = localizeNode(locale, children) as ReactNode
	return Array.isArray(localized)
		? reactJsxs(Fragment, { children: localized })
		: reactJsx(Fragment, { children: localized })
}
