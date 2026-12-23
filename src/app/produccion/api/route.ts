import {
	BlobNotFoundError,
	BlobPreconditionFailedError,
	get,
	head,
	put,
} from '@vercel/blob'
import { PRIVATE_HEADERS, rejectUnauthorized } from '../auth'

export const dynamic = 'force-dynamic'

const BLOB_PATH = 'produccion/paquirri-tablero.json'
const MAX_BODY = 512 * 1024

// The whole board is one document. `rev` goes up by one on every save, so
// a save based on an older version is refused instead of overwriting it.
type State = { rev: number; estado: string | null }

function isBoard(estado: unknown): estado is string {
	if (typeof estado !== 'string') return false
	try {
		const plan = JSON.parse(estado)
		return plan?.v === 2 && Array.isArray(plan.jornadas) && !!plan.gente
	} catch {
		return false
	}
}

async function readState(): Promise<{ state: State; etag?: string }> {
	// The ETag that put({ ifMatch }) checks is the one in the blob's
	// metadata. The HTTP ETag header of the content response is a
	// different value, so take it from head() before reading.
	let etag: string
	try {
		etag = (await head(BLOB_PATH, blobAuth() ?? undefined)).etag
	} catch (err) {
		if (err instanceof BlobNotFoundError) return { state: { rev: 0, estado: null } }
		throw err
	}
	const result = await get(BLOB_PATH, {
		access: 'private',
		useCache: false,
		...blobAuth(),
	})
	if (!result) return { state: { rev: 0, estado: null } }
	const text = await new Response(result.stream).text()
	return { state: JSON.parse(text) as State, etag }
}

function json(data: unknown, status = 200) {
	return Response.json(data, { status, headers: PRIVATE_HEADERS })
}

// Vercel connects a Blob store either with a read-write token or, on
// newer stores, with OIDC plus a store id. Custom env prefixes are
// supported by looking for the matching suffix.
function findEnv(suffix: string, valuePrefix: string): string | undefined {
	const exact = process.env[`BLOB${suffix}`]
	if (exact) return exact
	return Object.entries(process.env).find(
		([key, value]) => key.endsWith(suffix) && value?.startsWith(valuePrefix),
	)?.[1]
}

function blobAuth(): { token: string } | { storeId: string } | null {
	const token = findEnv('_READ_WRITE_TOKEN', 'vercel_blob_rw_')
	if (token) return { token }
	const storeId = findEnv('_STORE_ID', 'store_')
	if (storeId) return { storeId }
	return null
}

function storageMissing() {
	if (blobAuth()) return null
	// Names only, never values, to help diagnose the store connection.
	const seen = Object.keys(process.env).filter((key) => /BLOB|STORE/.test(key))
	return json({ error: 'Almacenamiento no configurado', variables: seen }, 503)
}

export async function GET(req: Request) {
	const rejection = rejectUnauthorized(req)
	if (rejection) return rejection
	const missing = storageMissing()
	if (missing) return missing

	const { state } = await readState()
	return json(state)
}

export async function POST(req: Request) {
	const rejection = rejectUnauthorized(req)
	if (rejection) return rejection
	const missing = storageMissing()
	if (missing) return missing

	const raw = await req.text()
	if (raw.length > MAX_BODY) return json({ error: 'Demasiado grande' }, 413)

	let rev: number
	let estado: string
	try {
		const body = JSON.parse(raw) as { rev?: unknown; estado?: unknown }
		if (!Number.isInteger(body.rev) || !isBoard(body.estado)) throw new Error()
		rev = body.rev as number
		estado = body.estado
	} catch {
		return json({ error: 'Datos inválidos' }, 400)
	}

	// Write back conditionally on the ETag we read, so two people saving at
	// the same time never overwrite each other.
	for (let attempt = 0; attempt < 5; attempt++) {
		const { state, etag } = await readState()
		if (state.rev !== rev) return json(state, 409)

		const next: State = { rev: rev + 1, estado }
		try {
			await put(BLOB_PATH, JSON.stringify(next), {
				access: 'private',
				contentType: 'application/json',
				addRandomSuffix: false,
				allowOverwrite: Boolean(etag),
				cacheControlMaxAge: 60,
				...blobAuth(),
				...(etag ? { ifMatch: etag } : {}),
			})
			return json({ rev: next.rev })
		} catch (err) {
			if (err instanceof BlobPreconditionFailedError) continue
			console.error('[PRODUCCION_SAVE_ERROR]', err)
			return json({ error: 'No se ha podido guardar' }, 500)
		}
	}

	return json({ error: 'Conflicto al guardar, inténtalo de nuevo' }, 503)
}
