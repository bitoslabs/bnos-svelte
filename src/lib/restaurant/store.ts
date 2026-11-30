/**
 * Restaurant floor store — the single entrypoint for tables, table sessions,
 * guest QR requests, and table-bill aggregation.
 *
 * Every read goes through `glo` (local-first, reactive) so a `$derived` that
 * calls these helpers re-runs when any terminal updates the floor. Mutations
 * use `glo.upsert` to sync across devices; guest requests arrive as signed
 * kind-30214 events and are mirrored into the local GLO collection.
 */
import { browser } from '$app/environment';
import { getPublicKey, finalizeEvent } from 'nostr-tools/pure';
import { bytesToHex, hexToBytes } from 'nostr-tools/utils';
import type { NostrEvent } from '@bitos/bnos-core';
import { glo } from '$nostr/store.svelte';
import { session } from '$nostr/session.svelte';
import { tenant } from '$nostr/tenant.svelte';
import { fetchEvents, sendEvent } from '$nostr/client';
import { objectFor } from '$lib/domain/helpers';
import { TYPE, type Order, type OrderLine } from '$lib/domain';
import { newRecordId, nextReadableNumber } from '$lib/utils/record-id';
import { t } from '$lib/i18n/i18n.svelte';
import { notifications } from '$lib/stores/notifications.svelte';
import {
	GUEST_REQUEST_KIND,
	RESTAURANT_TYPE,
	isTableActive,
	normalizeTableStatus,
	type GuestBillLine,
	type GuestBillSummary,
	type GuestOrderItem,
	type GuestOrderRequest,
	type GuestRequestStatus,
	type GuestRequestType,
	type RestaurantTable,
	type TableSession,
	type TableStatus
} from './types';
import {
	createTableSessionToken,
	sanitizeTableOrderItems,
	validateTableRequestSession,
	validateTableRequestToken
} from './table-qr';

const TABLE = RESTAURANT_TYPE.table;
const SESSION = RESTAURANT_TYPE.session;
const GUEST_REQUEST = RESTAURANT_TYPE.guestRequest;
const LEGACY_TABLES_KEY = 'bnos-os:tables';
const MIGRATION_KEY = 'bnos-os:restaurant:migrated';
const LIVE_EXCLUDED = new Set(['cancelled', 'refunded', 'partially_refunded', 'voided']);
const GUEST_KEY_STORAGE = 'bnos-os:guest-keypair';

// ─────────────────────────────────────────────────────────────────────────────
// Read helpers (call inside $derived / templates)
// ─────────────────────────────────────────────────────────────────────────────

function tableFromObject(object: { id: string; data: RestaurantTable }): RestaurantTable {
	const data = object.data;
	return {
		...data,
		id: object.id,
		name: String(data.name ?? '').trim() || object.id.slice(0, 6),
		seats: Math.max(1, Number(data.seats) || 1),
		area: String(data.area || 'Main').trim() || 'Main',
		status: normalizeTableStatus(data.status)
	};
}

export function getTables(): RestaurantTable[] {
	const tables = glo
		.all<RestaurantTable, typeof TABLE>(TABLE)
		.map((object) => tableFromObject(object));
	return tables.sort(
		(a, b) =>
			(a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
			a.area.localeCompare(b.area) ||
			a.name.localeCompare(b.name)
	);
}

export function getTable(idOrName?: string | null): RestaurantTable | undefined {
	const key = String(idOrName ?? '')
		.trim()
		.toLowerCase();
	if (!key) return undefined;
	return getTables().find(
		(table) => table.id.toLowerCase() === key || table.name.trim().toLowerCase() === key
	);
}

export function getSessions(): TableSession[] {
	return glo
		.all<TableSession, typeof SESSION>(SESSION)
		.map((object) => ({ ...object.data, id: object.id }))
		.sort((a, b) => new Date(b.openedAt).getTime() - new Date(a.openedAt).getTime());
}

export function activeSessionForTable(table: RestaurantTable | string): TableSession | undefined {
	const id = typeof table === 'string' ? table : table.id;
	const name = typeof table === 'string' ? table : table.name;
	return getSessions().find((entry) => {
		if (entry.status !== 'open' && entry.status !== 'merged' && entry.status !== 'billing')
			return false;
		return entry.tableIds.some((tableId) => {
			const key = String(tableId ?? '')
				.trim()
				.toLowerCase();
			return key === id.toLowerCase() || key === name.trim().toLowerCase();
		});
	});
}

export function getGuestRequests(): GuestOrderRequest[] {
	const rank: Record<GuestRequestStatus, number> = { pending: 0, accepted: 1, rejected: 2 };
	return glo
		.all<GuestOrderRequest, typeof GUEST_REQUEST>(GUEST_REQUEST)
		.map((object) => ({ ...object.data, id: object.id }))
		.sort(
			(a, b) =>
				rank[a.status] - rank[b.status] ||
				new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
		);
}

export function getPendingGuestRequests(): GuestOrderRequest[] {
	return getGuestRequests().filter((request) => request.status === 'pending');
}

export function pendingRequestCountForTable(tableId: string, tableName?: string): number {
	const keys = new Set(
		[tableId, tableName]
			.map((value) =>
				String(value ?? '')
					.trim()
					.toLowerCase()
			)
			.filter(Boolean)
	);
	return getPendingGuestRequests().filter(
		(request) =>
			keys.has(request.tableId.trim().toLowerCase()) ||
			(tableName ? request.tableName === tableName : false)
	).length;
}

function orderStatus(order: Order): string {
	return String(order.status ?? '').toLowerCase();
}

/** Live orders attached to a table's current seating (or by table id when no session). */
export function ordersForTable(table: RestaurantTable): Order[] {
	const session = activeSessionForTable(table);
	// A closed/clean table keeps its historical orders; they must not reappear as
	// the next seating's bill.
	if (!session && !isTableActive(table.status)) return [];

	const orderIds = new Set(session?.orderIds ?? []);
	const keys = new Set([table.id, table.name].map((value) => value.trim().toLowerCase()));

	return glo
		.all<Order, typeof TYPE.order>(TYPE.order)
		.map((object) => ({ ...object.data, id: object.id }))
		.filter((order) => {
			if (LIVE_EXCLUDED.has(orderStatus(order))) return false;
			if (session) return orderIds.size > 0 && orderIds.has(order.id);
			const tableId = String((order as { tableId?: string }).tableId ?? '')
				.trim()
				.toLowerCase();
			return keys.has(tableId);
		});
}

/** Aggregate a table's live orders into one bill (guest + waiter view). */
export function tableBillSummary(table: RestaurantTable): GuestBillSummary {
	const orders = ordersForTable(table);
	const lineMap = new Map<string, GuestBillLine>();
	let subtotal = 0;
	let discount = 0;
	let tax = 0;
	let total = 0;
	let currency = tenant.state.currency;

	for (const order of orders) {
		subtotal += Number(order.subtotal ?? 0);
		discount += Number(order.discount ?? 0);
		tax += Number(order.tax ?? 0);
		total += Number(order.total ?? 0);
		if (order.currency) currency = order.currency;
		for (const line of order.lines ?? []) {
			const name = String(line.name || line.productName || 'Item');
			const quantity = Number(line.quantity) || 0;
			const lineTotal = Number(line.total ?? line.unitPrice * quantity) || 0;
			const existing = lineMap.get(name);
			if (existing) {
				existing.quantity += quantity;
				existing.lineTotal += lineTotal;
			} else {
				lineMap.set(name, { name, quantity, lineTotal });
			}
		}
	}

	return {
		sessionId: activeSessionForTable(table)?.id,
		orderCount: orders.length,
		subtotal,
		discount,
		tax,
		total,
		currency,
		items: [...lineMap.values()]
	};
}

// ─────────────────────────────────────────────────────────────────────────────
// Table mutations
// ─────────────────────────────────────────────────────────────────────────────

async function updateTableRecord(
	tableId: string,
	changes: Partial<RestaurantTable>
): Promise<RestaurantTable | undefined> {
	const current = getTable(tableId);
	const id = current?.id ?? tableId;
	const existing = current ?? {
		id,
		name: '',
		seats: 1,
		area: 'Main',
		status: 'available' as TableStatus
	};
	const next: RestaurantTable = {
		...existing,
		...changes,
		id,
		updatedAt: new Date().toISOString()
	};
	await glo.upsert<RestaurantTable>(TABLE, next, { id });
	return next;
}

export async function saveTable(input: {
	id?: string;
	name: string;
	seats: number;
	area: string;
	status?: TableStatus;
	qrToken?: string;
	notes?: string;
}): Promise<RestaurantTable> {
	const id = input.id || newRecordId('table');
	const existing = getTable(id);
	const data: RestaurantTable = {
		...(existing ?? {}),
		id,
		name: input.name.trim(),
		seats: Math.max(1, Math.round(input.seats) || 1),
		area: input.area.trim() || 'Main',
		status: normalizeTableStatus(input.status ?? existing?.status ?? 'available'),
		branchId: existing?.branchId ?? tenant.state.locationId ?? undefined,
		qrToken: input.qrToken ?? existing?.qrToken,
		notes: input.notes ?? existing?.notes,
		updatedAt: new Date().toISOString()
	};
	await glo.upsert<RestaurantTable>(TABLE, data, { id });
	return data;
}

export function deleteTable(id: string) {
	glo.remove(TABLE, id);
}

export async function setTableStatus(
	tableId: string,
	status: TableStatus
): Promise<RestaurantTable | undefined> {
	return updateTableRecord(tableId, { status, updatedAt: new Date().toISOString() });
}

export async function rotateTableQrToken(tableId: string): Promise<string> {
	const token = createTableSessionToken();
	await updateTableRecord(tableId, { qrToken: token });
	return token;
}

/** Ensure a table has a QR token for guest self-ordering. */
export async function ensureTableQrToken(tableId: string): Promise<string> {
	const table = getTable(tableId);
	if (table?.qrToken) return table.qrToken;
	return rotateTableQrToken(tableId);
}

// ─────────────────────────────────────────────────────────────────────────────
// Table sessions
// ─────────────────────────────────────────────────────────────────────────────

export async function openTableSession(input: {
	tableId: string;
	guestCount?: number;
	status?: TableSession['status'];
	waiterName?: string;
	notes?: string;
}): Promise<string | undefined> {
	const table = getTable(input.tableId);
	if (!table) return undefined;

	const now = new Date().toISOString();
	const existing = activeSessionForTable(table);
	if (existing) {
		const guestCount = Math.max(existing.guestCount || 0, Math.round(input.guestCount ?? 0));
		await glo.upsert<TableSession>(
			SESSION,
			{
				...existing,
				guestCount: guestCount || existing.guestCount,
				status: input.status ?? existing.status,
				waiterName: input.waiterName ?? existing.waiterName,
				notes: input.notes ?? existing.notes,
				updatedAt: now
			},
			{ id: existing.id }
		);
		return existing.id;
	}

	const id = newRecordId('session');
	const data: TableSession = {
		id,
		tableIds: [table.id],
		orderIds: [],
		guestCount: Math.max(1, Math.round(input.guestCount ?? table.seats ?? 1)),
		status: input.status ?? 'open',
		openedAt: now,
		waiterName: input.waiterName,
		notes: input.notes,
		branchId: table.branchId ?? tenant.state.locationId ?? undefined,
		updatedAt: now
	};
	await glo.upsert<TableSession>(SESSION, data, { id });
	await updateTableRecord(table.id, {
		activeSessionId: id,
		status: input.status === 'billing' ? 'needs_bill' : 'seated'
	});
	return id;
}

export async function appendOrderToSession(sessionId: string, orderIds: string[]): Promise<void> {
	const current = getSessions().find((entry) => entry.id === sessionId);
	if (!current || !orderIds.length) return;
	const merged = [...new Set([...current.orderIds, ...orderIds])];
	await glo.upsert<TableSession>(
		SESSION,
		{ ...current, orderIds: merged, updatedAt: new Date().toISOString() },
		{ id: sessionId }
	);
}

export async function closeTableSession(
	sessionId: string,
	options: { tableStatus?: TableStatus; rotateToken?: boolean } = {}
): Promise<void> {
	const current = getSessions().find((entry) => entry.id === sessionId);
	if (!current) return;
	const closedAt = new Date().toISOString();
	await glo.upsert<TableSession>(
		SESSION,
		{ ...current, status: 'closed', closedAt, updatedAt: closedAt },
		{ id: sessionId }
	);

	for (const tableId of current.tableIds) {
		const table = getTable(tableId);
		if (!table) continue;
		await updateTableRecord(table.id, {
			activeSessionId: undefined,
			status: options.tableStatus ?? 'dirty',
			...(options.rotateToken !== false && table.qrToken
				? { qrToken: createTableSessionToken() }
				: {})
		});
	}
}

/** Settle a table bill: close the seating and mark the table dirty. */
export async function settleTable(
	tableId: string,
	options: { tableStatus?: TableStatus } = {}
): Promise<void> {
	const table = getTable(tableId);
	if (!table) return;
	const active = activeSessionForTable(table);
	if (active) await closeTableSession(active.id, options);
	else await setTableStatus(table.id, options.tableStatus ?? 'dirty');

	await publishTableSettled(table);
}

// ─────────────────────────────────────────────────────────────────────────────
// Guest requests
// ─────────────────────────────────────────────────────────────────────────────

const NOTIFIED_KEY = 'bnos-os:restaurant:notified';
const NOTIFY_PREFS_KEY = 'bnos-os:settings-notifications';
const MAX_NOTIFIED = 200;

function readNotified(): string[] {
	if (!browser) return [];
	try {
		const raw = localStorage.getItem(NOTIFIED_KEY);
		const parsed = raw ? (JSON.parse(raw) as unknown) : [];
		return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
	} catch {
		return [];
	}
}

function markNotified(id: string): void {
	if (!browser) return;
	try {
		const next = [id, ...readNotified().filter((entry) => entry !== id)].slice(0, MAX_NOTIFIED);
		localStorage.setItem(NOTIFIED_KEY, JSON.stringify(next));
	} catch {
		/* ignore storage errors */
	}
}

/** Honour Settings → Notifications (`order_new`) for restaurant alerts. */
function restaurantNotificationsEnabled(): boolean {
	if (!browser) return false;
	try {
		const raw = JSON.parse(localStorage.getItem(NOTIFY_PREFS_KEY) ?? '{}');
		const prefs = raw?.prefs;
		if (prefs && typeof prefs === 'object' && 'order_new' in prefs) {
			return prefs.order_new !== false;
		}
	} catch {
		/* default to enabled */
	}
	return true;
}

/**
 * Push a device-level notification for a new guest request. Runs on the guest
 * device too (localStorage is shared), so a merchant tab on the same browser
 * sees the alert before the relay round-trip completes.
 */
function notifyGuestRequest(request: GuestOrderRequest): void {
	if (!request || request.status !== 'pending') return;
	const notified = readNotified();
	if (notified.includes(request.id)) return;
	// Mark even when the preference is off, so enabling it later does not replay
	// the whole pending backlog.
	markNotified(request.id);
	if (!restaurantNotificationsEnabled()) return;

	const table = request.tableName || request.tableId;
	const itemCount = request.items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
	const isOrder = request.requestType === 'order';
	const isBill = request.requestType === 'request_bill';
	const title = isOrder
		? t('restaurant.notificationOrderTitle')
		: isBill
			? t('restaurant.notificationBillTitle')
			: t('restaurant.notificationWaiterTitle');
	const description = isOrder
		? t('restaurant.notificationOrderDesc', { table, count: itemCount })
		: isBill
			? t('restaurant.notificationBillDesc', { table })
			: t('restaurant.notificationWaiterDesc', { table });

	notifications.push({
		title,
		description,
		icon: isOrder ? 'lucide:qr-code' : isBill ? 'lucide:receipt' : 'lucide:bell-ring',
		tone: isOrder ? 'info' : 'warning',
		href: isOrder ? '/restaurant/tables' : '/restaurant/waiter',
		sourceId: `guest-request:${request.id}`
	});
}

function storeGuestRequest(request: GuestOrderRequest): void {
	const object = objectFor<GuestOrderRequest>(
		GUEST_REQUEST,
		{ ...request, updatedAt: request.updatedAt ?? new Date().toISOString() },
		{
			id: request.id,
			visibility: 'public',
			scope: { locationId: request.branchId || undefined }
		}
	);
	glo.batchUpsert(GUEST_REQUEST, [object]);
}

function updateGuestRequest(
	request: GuestOrderRequest,
	changes: Partial<GuestOrderRequest>
): GuestOrderRequest {
	const next: GuestOrderRequest = {
		...request,
		...changes,
		updatedAt: new Date().toISOString()
	};
	storeGuestRequest(next);
	return next;
}

interface GuestSigner {
	secretKeyHex: string;
	pubkey: string;
}

/** Ephemeral guest identity, persisted per tab so rounds survive a refresh. */
export function guestSigner(): GuestSigner {
	if (!browser) {
		const sk = crypto.getRandomValues(new Uint8Array(32));
		const hex = bytesToHex(sk);
		return { secretKeyHex: hex, pubkey: getPublicKey(sk) };
	}
	try {
		const stored = sessionStorage.getItem(GUEST_KEY_STORAGE);
		if (stored && /^[0-9a-f]{64}$/i.test(stored)) {
			const sk = hexToBytes(stored);
			return { secretKeyHex: stored, pubkey: getPublicKey(sk) };
		}
	} catch {
		/* storage unavailable */
	}
	const sk = crypto.getRandomValues(new Uint8Array(32));
	const hex = bytesToHex(sk);
	try {
		sessionStorage.setItem(GUEST_KEY_STORAGE, hex);
	} catch {
		/* storage unavailable */
	}
	return { secretKeyHex: hex, pubkey: getPublicKey(sk) };
}

/** Build, sign, publish, and locally mirror a guest table request. */
export async function submitGuestRequest(input: {
	merchantPubkey: string;
	tableId: string;
	tableName: string;
	branchId: string;
	sessionId?: string;
	sessionToken?: string;
	guestName?: string;
	requestType?: GuestRequestType;
	items?: GuestOrderItem[];
	notes?: string;
}): Promise<GuestOrderRequest> {
	const signer = guestSigner();
	const createdAt = new Date().toISOString();
	const request: GuestOrderRequest = {
		id: `qr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
		requestType: input.requestType ?? 'order',
		branchId: input.branchId,
		tableId: input.tableId,
		tableName: input.tableName,
		...(input.sessionId ? { sessionId: input.sessionId } : {}),
		...(input.sessionToken ? { sessionToken: input.sessionToken } : {}),
		guestPubkey: signer.pubkey,
		guestName: input.guestName?.trim() || undefined,
		items: sanitizeTableOrderItems(input.items ?? []),
		notes: input.notes?.trim() || undefined,
		status: 'pending',
		createdAt,
		updatedAt: createdAt
	};

	storeGuestRequest(request);
	notifyGuestRequest(request);

	if (input.merchantPubkey) {
		try {
			const tags: string[][] = [
				['d', request.id],
				['p', input.merchantPubkey],
				['t', request.tableId],
				['status', 'pending']
			];
			if (request.branchId) tags.push(['b', request.branchId]);
			const event = finalizeEvent(
				{
					kind: GUEST_REQUEST_KIND,
					created_at: Math.floor(Date.now() / 1000),
					tags,
					content: JSON.stringify({ ...request, guestPubkey: signer.pubkey })
				},
				hexToBytes(signer.secretKeyHex)
			);
			await sendEvent(event as unknown as NostrEvent);
		} catch {
			/* offline: the local mirror still reaches a same-device terminal */
		}
	}

	return request;
}

/** Fetch signed guest requests addressed to this merchant and mirror them locally. */
export async function syncGuestRequests(): Promise<number> {
	const pubkey = session.pubkey;
	if (!pubkey) return 0;
	const since = Math.floor(Date.now() / 1000) - 60 * 60 * 12;
	const events = await fetchEvents({
		kinds: [GUEST_REQUEST_KIND],
		'#p': [pubkey],
		since,
		limit: 100
	});

	let imported = 0;
	for (const event of events) {
		let parsed: GuestOrderRequest | null = null;
		try {
			parsed = JSON.parse(event.content) as GuestOrderRequest;
		} catch {
			continue;
		}
		if (!parsed?.id || !parsed.tableId || !Array.isArray(parsed.items)) continue;

		const existing = getGuestRequests().find((request) => request.id === parsed!.id);
		const eventAt = new Date(event.created_at * 1000).getTime();
		if (existing && new Date(existing.updatedAt ?? existing.createdAt).getTime() >= eventAt)
			continue;

		const table = getTable(parsed.tableId) ?? getTable(parsed.tableName);
		const tokenValid =
			validateTableRequestToken(table?.qrToken, parsed.sessionToken) &&
			validateTableRequestSession(table?.activeSessionId, parsed.sessionId);

		const status: GuestRequestStatus = tokenValid
			? parsed.status === 'accepted' || parsed.status === 'rejected'
				? parsed.status
				: 'pending'
			: 'rejected';

		const importedRequest: GuestOrderRequest = {
			...parsed,
			status,
			eventId: event.id,
			rejectReason: tokenValid
				? parsed.rejectReason
				: (parsed.rejectReason ?? 'Invalid or expired table QR token or session'),
			guestPubkey: event.pubkey,
			createdAt: parsed.createdAt ?? new Date(event.created_at * 1000).toISOString(),
			updatedAt: new Date(event.created_at * 1000).toISOString()
		};
		storeGuestRequest(importedRequest);
		notifyGuestRequest(importedRequest);
		imported++;
	}
	return imported;
}

async function publishGuestStatus(
	request: GuestOrderRequest,
	status: GuestRequestStatus,
	extra: Record<string, unknown> = {}
): Promise<void> {
	if (!session.snapshot || !request.guestPubkey) return;
	try {
		const tags: string[][] = [
			['d', request.id],
			['p', request.guestPubkey],
			['t', request.tableId],
			['status', status]
		];
		if (request.branchId) tags.push(['b', request.branchId]);
		const event = await session.signEvent({
			kind: GUEST_REQUEST_KIND,
			created_at: Math.floor(Date.now() / 1000),
			tags,
			content: JSON.stringify({
				id: request.id,
				status,
				tableId: request.tableId,
				tableName: request.tableName,
				branchId: request.branchId,
				requestType: request.requestType,
				...(extra as object)
			})
		});
		await sendEvent(event as unknown as NostrEvent);
	} catch {
		/* best effort */
	}
}

async function publishTableSettled(table: RestaurantTable): Promise<void> {
	if (!session.snapshot) return;
	try {
		const settledId = `settled:${table.id}:${Math.floor(Date.now() / 1000)}`;
		const event = await session.signEvent({
			kind: GUEST_REQUEST_KIND,
			created_at: Math.floor(Date.now() / 1000),
			tags: [
				['d', settledId],
				['t', table.id],
				['status', 'paid'],
				...(table.branchId ? [['b', table.branchId]] : [])
			],
			content: JSON.stringify({
				id: settledId,
				tableId: table.id,
				tableName: table.name,
				status: 'paid',
				paidAt: Math.floor(Date.now() / 1000)
			})
		});
		await sendEvent(event as unknown as NostrEvent);
	} catch {
		/* best effort */
	}
}

function combinedLineNotes(item: GuestOrderItem): string | undefined {
	const modifiers = (item.modifiers ?? []).map((modifier) => modifier.name).filter(Boolean);
	const parts = [modifiers.join(', '), item.notes?.trim()].filter(Boolean);
	return parts.length ? parts.join(' · ') : undefined;
}

async function createOrderFromRequest(
	request: GuestOrderRequest,
	table: RestaurantTable,
	sessionId: string
): Promise<string | undefined> {
	const items = request.items;
	if (!items.length) return undefined;
	const subtotal = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
	const currency = tenant.state.currency;
	const occurredAt = new Date().toISOString();
	const orderId = newRecordId('order');
	const number = nextReadableNumber({ prefix: 'ORD', scope: tenant.state.locationId });
	const tableSession = getSessions().find((entry) => entry.id === sessionId);

	const lines: OrderLine[] = items.map((item, index) => ({
		id: `${item.productId}-${index + 1}`,
		productId: item.productId,
		name: item.variantName ? `${item.productName} (${item.variantName})` : item.productName,
		productName: item.productName,
		quantity: item.quantity,
		unitPrice: item.unitPrice,
		total: item.unitPrice * item.quantity,
		notes: combinedLineNotes(item)
	}));

	const order: Order = {
		number,
		status: 'preparing',
		currency,
		lines,
		subtotal,
		total: subtotal,
		paymentStatus: 'unpaid',
		fulfillmentType: 'dine_in',
		notes: request.notes || (request.guestName ? `QR: ${request.guestName}` : 'QR self-order'),
		occurredAt,
		type: 'dine_in',
		source: 'pos',
		channel: 'table',
		tableId: table.name,
		covers: tableSession?.guestCount,
		branchId: table.branchId ?? tenant.state.locationId ?? undefined,
		customerName: request.guestName,
		restaurant: {
			tableSessionId: sessionId,
			guestOrder: true,
			guestPubkey: request.guestPubkey,
			addedBy: request.guestPubkey,
			contribution: false,
			priority: 'normal'
		}
	};

	await glo.upsert<Order>(TYPE.order, order, { id: orderId });
	await appendOrderToSession(sessionId, [orderId]);
	return orderId;
}

export async function acceptGuestRequest(requestId: string): Promise<{
	ok: boolean;
	reason?: string;
	orderId?: string;
}> {
	const request = getGuestRequests().find((entry) => entry.id === requestId);
	if (!request) return { ok: false, reason: 'Request not found' };
	if (request.status !== 'pending') return { ok: false, reason: 'Already resolved' };

	const table = getTable(request.tableId) ?? getTable(request.tableName);
	if (!table) return { ok: false, reason: 'Table not found' };

	if (
		!validateTableRequestToken(table.qrToken, request.sessionToken) ||
		!validateTableRequestSession(table.activeSessionId, request.sessionId)
	) {
		rejectGuestRequest(request.id, 'Invalid or expired table QR token or session');
		return { ok: false, reason: 'Invalid or expired table QR token or session' };
	}

	let orderId: string | undefined;
	let sessionId = request.sessionId;
	const resolvedAt = new Date().toISOString();
	const resolvedBy = session.pubkey ?? undefined;

	if (request.requestType === 'request_bill') {
		await setTableStatus(table.id, 'needs_bill');
	} else if (request.requestType === 'order') {
		sessionId = await openTableSession({
			tableId: table.id,
			guestCount: table.seats,
			status: 'open'
		});
		if (sessionId) {
			orderId = await createOrderFromRequest(request, table, sessionId);
			if (orderId) await setTableStatus(table.id, 'ordering');
		}
	}

	updateGuestRequest(request, {
		status: 'accepted',
		orderId,
		sessionId,
		resolvedAt,
		resolvedBy,
		rejectReason: undefined
	});

	const bill = tableBillSummary(table);
	await publishGuestStatus(request, 'accepted', {
		orderId,
		sessionId,
		resolvedAt,
		billSummary: bill
	});

	return { ok: true, orderId };
}

export function rejectGuestRequest(requestId: string, reason = 'Rejected by staff'): void {
	const request = getGuestRequests().find((entry) => entry.id === requestId);
	if (!request || request.status !== 'pending') return;
	updateGuestRequest(request, {
		status: 'rejected',
		rejectReason: reason,
		resolvedAt: new Date().toISOString(),
		resolvedBy: session.pubkey ?? undefined
	});
	void publishGuestStatus(request, 'rejected', { rejectReason: reason });
}

/** Poll the guest's own request status updates from relays. */
export async function fetchGuestRequestStatuses(
	requestIds: string[],
	guestPubkey: string
): Promise<
	Record<
		string,
		{
			status: GuestRequestStatus | 'paid';
			orderId?: string;
			rejectReason?: string;
			billSummary?: GuestBillSummary;
		}
	>
> {
	if (!requestIds.length || !guestPubkey) return {};
	const events = await fetchEvents({
		kinds: [GUEST_REQUEST_KIND],
		'#p': [guestPubkey],
		since: Math.floor(Date.now() / 1000) - 60 * 60 * 12,
		limit: 200
	});
	const ids = new Set(requestIds);
	const out: Record<
		string,
		{
			status: GuestRequestStatus | 'paid';
			orderId?: string;
			rejectReason?: string;
			billSummary?: GuestBillSummary;
		}
	> = {};
	for (const event of events) {
		let payload: {
			id?: string;
			status?: string;
			orderId?: string;
			rejectReason?: string;
			billSummary?: GuestBillSummary;
		};
		try {
			payload = JSON.parse(event.content);
		} catch {
			continue;
		}
		if (!payload?.id || !ids.has(payload.id) || !payload.status) continue;
		out[payload.id] = {
			status: payload.status as GuestRequestStatus | 'paid',
			orderId: payload.orderId,
			rejectReason: payload.rejectReason,
			billSummary: payload.billSummary
		};
	}
	return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Migration
// ─────────────────────────────────────────────────────────────────────────────

/** Import tables from the pre-store localStorage format once. */
export function migrateLegacyTables(): void {
	if (!browser) return;
	if (localStorage.getItem(MIGRATION_KEY)) return;
	if (getTables().length > 0) {
		localStorage.setItem(MIGRATION_KEY, '1');
		return;
	}
	try {
		const raw = localStorage.getItem(LEGACY_TABLES_KEY);
		if (raw) {
			const parsed = JSON.parse(raw) as Array<{
				id?: string;
				name?: string;
				seats?: number;
				status?: string;
				area?: string;
			}>;
			if (Array.isArray(parsed)) {
				const tables = parsed
					.filter((entry) => String(entry.name ?? '').trim())
					.map((entry, index) => ({
						id: entry.id || newRecordId('table'),
						name: String(entry.name).trim(),
						seats: Math.max(1, Number(entry.seats) || 1),
						area: String(entry.area || 'Main').trim() || 'Main',
						status: normalizeTableStatus(entry.status),
						sortOrder: index,
						updatedAt: new Date().toISOString()
					}));
				for (const table of tables) {
					const object = objectFor<RestaurantTable>(TABLE, table, { id: table.id });
					glo.batchUpsert(TABLE, [object]);
				}
			}
		}
	} catch {
		/* ignore malformed legacy data */
	}
	localStorage.setItem(MIGRATION_KEY, '1');
}

/** Active table count used by the POS picker. */
export function occupiedTableCount(): number {
	return getTables().filter((table) => isTableActive(table.status)).length;
}
