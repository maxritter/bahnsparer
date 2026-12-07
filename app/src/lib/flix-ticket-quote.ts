export interface FlixTicketQuote {
	price: number
	partial: boolean
	mixedClass: boolean
	bookable: boolean
	parts: Array<{
		issuer: string
		name: string
		price: number
		firstClass: boolean
		from: string
		to: string
		conditions: string[]
	}>
}
