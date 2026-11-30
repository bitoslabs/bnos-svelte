/**
 * Table QR ordering helpers — build/parse the guest-facing table URL, generate
 * per-seating tokens, and validate/sanitize incoming guest requests.
 */

export interface TableQrParams {
	merchantPubkey: string;
	branchId: string;
	tableId: string;
	tableName?: string;
	sessionToken?: string;
	/** Active TableSession id for a dynamic (per-seating) QR. */
	sessionId?: string;
	/** Relay hints so a guest can discover the menu without local settings. */
	relays?: string[];
	/** Relay hints for publishing guest requests. */
	writeRelays?: string[];
}

/** Build a shareable / scannable customer table ordering URL. */
export function buildTableOrderUrl(origin: string, params: TableQrParams): string {
	const cleanOrigin = origin.replace(/\/+$/, '');
	const encodedTable = encodeURIComponent(params.tableId.trim());
	const url = new URL(`${cleanOrigin}/t/${encodedTable}`);

	if (params.merchantPubkey.trim()) url.searchParams.set('m', params.merchantPubkey.trim());
	if (params.branchId.trim()) url.searchParams.set('b', params.branchId.trim());
	if (params.tableName?.trim()) url.searchParams.set('n', params.tableName.trim());
	if (params.sessionToken?.trim()) url.searchParams.set('st', params.sessionToken.trim());
	if (params.sessionId?.trim()) url.searchParams.set('sid', params.sessionId.trim());
	for (const relay of params.relays ?? []) {
		if (relay.trim()) url.searchParams.append('r', relay.trim());
	}
	for (const relay of params.writeRelays ?? []) {
		if (relay.trim()) url.searchParams.append('w', relay.trim());
	}

	return url.toString();
}

/** Parse table QR parameters from a route param + search params. */
export function parseTableOrderParams(
	tableIdParam: string | string[] | undefined,
	query: URLSearchParams
): TableQrParams | null {
	const rawTableId = Array.isArray(tableIdParam) ? tableIdParam[0] : tableIdParam;
	const tableId = decodeURIComponent(String(rawTableId ?? '')).trim();

	const pick = (key: string): string => String(query.get(key) ?? '').trim();
	const pickAll = (key: string): string[] =>
		query
			.getAll(key)
			.map((value) => String(value ?? '').trim())
			.filter(Boolean);

	const merchantPubkey = pick('m');
	const branchId = pick('b');
	const tableName = pick('n') || undefined;
	const sessionToken = pick('st') || undefined;
	const sessionId = pick('sid') || undefined;

	if (!tableId || !merchantPubkey) return null;

	const relays = pickAll('r');
	const writeRelays = pickAll('w');

	return {
		merchantPubkey,
		branchId,
		tableId,
		tableName,
		sessionToken,
		...(sessionId ? { sessionId } : {}),
		...(relays.length > 0 ? { relays } : {}),
		...(writeRelays.length > 0 ? { writeRelays } : {})
	};
}

/** Generate a compact random token for dynamic table session QRs. */
export function createTableSessionToken(): string {
	if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
		const bytes = new Uint8Array(6);
		crypto.getRandomValues(bytes);
		return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
	}
	return Math.random().toString(36).slice(2, 10);
}

/**
 * Validate a guest request's session token against the table's active QR token.
 * When the table has no token configured, all requests are allowed.
 */
export function validateTableRequestToken(
	expectedToken: string | undefined,
	providedToken: string | undefined
): boolean {
	const expected = expectedToken?.trim();
	if (!expected) return true;
	return expected === (providedToken?.trim() || '');
}

/**
 * Validate a request's table-session id against the table's current session.
 * Static QR requests have no sid and remain allowed; a QR that carries a
 * session id expires as soon as the table session is closed/cleared.
 */
export function validateTableRequestSession(
	activeSessionId: string | undefined,
	providedSessionId: string | undefined
): boolean {
	const provided = providedSessionId?.trim();
	if (!provided) return true;
	const active = activeSessionId?.trim();
	return Boolean(active) && active === provided;
}

/** Enforce anti-spam rate limiting for a single guest pubkey. */
export function isGuestRateLimited(
	recentTimestampsMs: number[],
	nowMs: number,
	maxInWindow = 5,
	windowMs = 60_000,
	minGapMs = 4_000
): boolean {
	const inWindow = recentTimestampsMs.filter((ts) => nowMs - ts <= windowMs);
	if (inWindow.length >= maxInWindow) return true;
	const last = inWindow[inWindow.length - 1];
	if (last !== undefined && nowMs - last < minGapMs) return true;
	return false;
}

/** Sanitize incoming guest order items (clamp quantities and trim notes). */
export function sanitizeTableOrderItems<
	T extends { productId: string; quantity: number; notes?: string }
>(items: T[]): T[] {
	return items
		.filter(
			(item) => Boolean(item?.productId) && Number.isFinite(item.quantity) && item.quantity > 0
		)
		.slice(0, 50)
		.map((item) => ({
			...item,
			quantity: Math.min(99, Math.max(1, Math.round(item.quantity))),
			notes: item.notes ? String(item.notes).trim().slice(0, 200) : undefined
		}));
}
