/**
 * Restaurant domain types for the bnos-svelte client.
 *
 * The tables / sessions / kitchen tickets mirror the bdgo-os restaurant model,
 * stored as GLO extension objects (`restaurant.table`,
 * `restaurant.table-session`, `restaurant.guest-request`,
 * `restaurant.kitchen-ticket`) so every terminal sees the same floor state.
 * Orders remain canonical `commerce.order` records; table bills aggregate the
 * live orders linked to the table's active session.
 */

export const RESTAURANT_TYPE = {
	table: 'restaurant.table',
	session: 'restaurant.table-session',
	guestRequest: 'restaurant.guest-request',
	kitchenTicket: 'restaurant.kitchen-ticket'
} as const;

export const GUEST_REQUEST_KIND = 30214;

/** Rich table lifecycle (bdgo-os parity) plus the two legacy bnos values. */
export type TableStatus =
	| 'available'
	| 'seated'
	| 'ordering'
	| 'waiting_food'
	| 'eating'
	| 'needs_bill'
	| 'dirty'
	| 'reserved'
	| 'blocked';

export type LegacyTableStatus = 'occupied' | 'cleaning';

export const TABLE_STATUSES: TableStatus[] = [
	'available',
	'seated',
	'ordering',
	'waiting_food',
	'eating',
	'needs_bill',
	'dirty',
	'reserved',
	'blocked'
];

/** Statuses that mean a guest is currently seated at the table. */
export const ACTIVE_TABLE_STATUSES: TableStatus[] = [
	'seated',
	'ordering',
	'waiting_food',
	'eating',
	'needs_bill'
];

export function normalizeTableStatus(value: unknown): TableStatus {
	const status = String(value ?? '')
		.trim()
		.toLowerCase();
	if (status === 'occupied') return 'seated';
	if (status === 'cleaning') return 'dirty';
	return (TABLE_STATUSES as string[]).includes(status) ? (status as TableStatus) : 'available';
}

export function isTableActive(status: unknown): boolean {
	return ACTIVE_TABLE_STATUSES.includes(normalizeTableStatus(status));
}

export interface RestaurantTable {
	/** GLO object id (stable d-tag equivalent). */
	id: string;
	name: string;
	seats: number;
	/** Human-readable area/zone label (Main, Patio, VIP…). */
	area: string;
	status: TableStatus;
	branchId?: string;
	/** Active TableSession id, when the table is in use. */
	activeSessionId?: string;
	/** Optional QR token required by guest self-ordering. */
	qrToken?: string;
	/** Legacy/simple summary used by the floor card. */
	orderInfo?: { number: string; total: number } | null;
	sortOrder?: number;
	notes?: string;
	updatedAt?: string;
}

export type TableSessionStatus = 'open' | 'merged' | 'billing' | 'closed' | 'cancelled';

export interface TableSession {
	id: string;
	tableIds: string[];
	orderIds: string[];
	guestCount: number;
	status: TableSessionStatus;
	openedAt: string;
	closedAt?: string;
	waiterName?: string;
	notes?: string;
	branchId?: string;
	updatedAt?: string;
}

export type GuestRequestType = 'order' | 'call_waiter' | 'request_bill';
export type GuestRequestStatus = 'pending' | 'accepted' | 'rejected';

export interface GuestOrderModifier {
	groupId?: string;
	groupName?: string;
	optionId?: string;
	name: string;
	priceDelta: number;
}

export interface GuestOrderItem {
	productId: string;
	productName: string;
	quantity: number;
	unitPrice: number;
	variantId?: string;
	variantName?: string;
	modifiers?: GuestOrderModifier[];
	notes?: string;
}

export interface GuestOrderRequest {
	/** Stable request id shared with the guest. */
	id: string;
	requestType: GuestRequestType;
	branchId: string;
	tableId: string;
	tableName: string;
	sessionId?: string;
	sessionToken?: string;
	guestPubkey: string;
	guestName?: string;
	items: GuestOrderItem[];
	notes?: string;
	status: GuestRequestStatus;
	createdAt: string;
	resolvedAt?: string;
	resolvedBy?: string;
	rejectReason?: string;
	/** Linked order id once accepted. */
	orderId?: string;
	/** Relay transport metadata (set when the request arrived over Nostr). */
	eventId?: string;
	updatedAt?: string;
}

export interface GuestBillLine {
	name: string;
	quantity: number;
	lineTotal: number;
}

export interface GuestBillSummary {
	sessionId?: string;
	orderCount: number;
	subtotal: number;
	discount: number;
	tax: number;
	total: number;
	currency: string;
	items: GuestBillLine[];
}

export type KitchenTicketStatus =
	'queued' | 'accepted' | 'preparing' | 'ready' | 'served' | 'voided' | 'delayed';

export type KitchenPriority = 'normal' | 'rush' | 'vip';
export type KitchenItemStatus = 'queued' | 'preparing' | 'ready' | 'served' | 'voided';

export interface KitchenTicketItem {
	name: string;
	quantity: number;
	notes?: string;
	status: KitchenItemStatus;
}

export interface KitchenTicket {
	id: string;
	orderId: string;
	orderNumber: string;
	tableId?: string;
	stationId?: string;
	status: KitchenTicketStatus;
	priority: KitchenPriority;
	items: KitchenTicketItem[];
	createdAt: string;
	orderType?: string;
}

export type KitchenViewStatus = 'new' | 'preparing' | 'ready' | 'served';
