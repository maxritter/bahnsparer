import type { ReactNode } from 'react'

/** One consistent title/price/facts layout inside a savings check. */
export const SparcheckOffer = ({ title, price, children, className = '' }: {
	title: ReactNode
	price: ReactNode
	children?: ReactNode
	className?: string
}) => (
	<div className={`sparcheck-offer ${className}`}>
		<div className="sparcheck-offer-head">
			<h3 className="sparcheck-offer-title">{title}</h3>
			<strong className="num sparcheck-offer-price">{price}</strong>
		</div>
		{children}
	</div>
)
