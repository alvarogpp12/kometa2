import { TABLERO_HTML } from './tablero-html'
import { PRIVATE_HEADERS, rejectUnauthorized } from './auth'

export const dynamic = 'force-dynamic'

export function GET(req: Request) {
	const rejection = rejectUnauthorized(req)
	if (rejection) return rejection

	return new Response(TABLERO_HTML, {
		headers: {
			...PRIVATE_HEADERS,
			'Content-Type': 'text/html; charset=utf-8',
		},
	})
}
