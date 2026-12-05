import { type ElementType, type Key, type ReactElement } from 'react'
import type { JSX as ReactJSX } from 'react'
import { Fragment, jsx as reactJsx, jsxs as reactJsxs } from 'react/jsx-runtime'
import { LocalizedFragment, LocalizedIntrinsic, needsIntrinsicLocalization } from '../lib/i18n.js'

export { Fragment }

type RuntimeProps = Record<string, unknown> | null

const render = (
	runtime: typeof reactJsx,
	type: ElementType,
	sourceProps: RuntimeProps,
	key?: Key,
): ReactElement => {
	const props = sourceProps ?? {}
	if (type === Fragment && needsIntrinsicLocalization(props)) {
		return reactJsx(LocalizedFragment, { children: props.children }, key)
	}
	if (typeof type === 'string' && !['script', 'style'].includes(type) && needsIntrinsicLocalization(props)) {
		return reactJsx(LocalizedIntrinsic, { as: type, sourceProps: props }, key)
	}
	return runtime(type, props, key)
}

export const jsx = (type: ElementType, props: RuntimeProps, key?: Key): ReactElement => (
	render(reactJsx, type, props, key)
)
export const jsxs = (type: ElementType, props: RuntimeProps, key?: Key): ReactElement => (
	render(reactJsxs, type, props, key)
)

export const jsxDEV = (
	type: ElementType,
	props: RuntimeProps,
	key?: Key,
	_isStaticChildren = false,
): ReactElement => (_isStaticChildren ? jsxs : jsx)(type, props, key)

export namespace JSX {
	export type Element = ReactJSX.Element
	export type ElementType = ReactJSX.ElementType
	export interface ElementClass extends ReactJSX.ElementClass {}
	export interface ElementAttributesProperty extends ReactJSX.ElementAttributesProperty {}
	export interface ElementChildrenAttribute extends ReactJSX.ElementChildrenAttribute {}
	export type LibraryManagedAttributes<Component, Props> = ReactJSX.LibraryManagedAttributes<Component, Props>
	export interface IntrinsicAttributes extends ReactJSX.IntrinsicAttributes {}
	export interface IntrinsicClassAttributes<Type> extends ReactJSX.IntrinsicClassAttributes<Type> {}
	export interface IntrinsicElements extends ReactJSX.IntrinsicElements {}
}
