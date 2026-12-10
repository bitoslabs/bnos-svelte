/**
 * Local tools exposed to the AI service (tool-calling mode).
 *
 * Read tools run immediately against the local-first GLO store. Mutation tools
 * only PROPOSE an action; nothing is written until the user approves the card.
 */
import { glo } from '$nostr/store.svelte';
import { tenant } from '$nostr/tenant.svelte';
import { aiSettings, type AiPrivacyScopes } from './settings.svelte';
import { TYPE, type Category } from '$lib/domain';
import type { BdgoToolDefinition } from './bdgo-client.svelte';
import {
	ACTION_ENTITIES,
	previewProposal,
	type AiActionProposal,
	type AiActionKind
} from './actions';

const object = (properties: Record<string, unknown>, required: string[] = []) => ({
	type: 'object',
	properties,
	required,
	additionalProperties: false
});
const string = (description?: string) => ({
	type: 'string',
	...(description ? { description } : {})
});
const number = (description?: string) => ({
	type: 'number',
	...(description ? { description } : {})
});
const boolean = () => ({ type: 'boolean' });

const ACTION_KINDS = ACTION_ENTITIES.flatMap((entity) =>
	(['create', 'update', 'delete'] as const).map((op) => `${entity}.${op}`)
);

const productItemSchema = object(
	{
		name: string('Product name'),
		price: number('Price in store currency'),
		category: string('Category name (created if missing)'),
		sku: string(),
		description: string(),
		image: string('Public image URL'),
		unitName: string(),
		status: string('active | inactive | archived | draft'),
		available: boolean()
	},
	['name']
);

export const AI_TOOLS: BdgoToolDefinition[] = [
	{
		name: 'products_list',
		description:
			'List products with price, category, status. Use before updating/deleting products.',
		parameters: object({
			query: string('Name or SKU filter'),
			categoryName: string('Filter by category name'),
			limit: number('Max rows (default 20)')
		})
	},
	{
		name: 'categories_list',
		description: 'List catalog categories with product counts.',
		parameters: object({})
	},
	{
		name: 'units_list',
		description: 'List measurement units.',
		parameters: object({})
	},
	{
		name: 'customers_list',
		description: 'List customers with contact and segment.',
		parameters: object({ query: string('Name filter'), limit: number('Max rows') })
	},
	{
		name: 'suppliers_list',
		description: 'List suppliers with contact info.',
		parameters: object({ query: string('Name filter'), limit: number('Max rows') })
	},
	{
		name: 'orders_list',
		description: 'List recent orders (most recent first) with totals and status.',
		parameters: object({ status: string('Filter by order status'), limit: number('Max rows') })
	},
	{
		name: 'sales_summary',
		description: 'Today and this month revenue totals and order count.',
		parameters: object({})
	},
	{
		name: 'low_stock_list',
		description: 'Products at or below their low-stock threshold.',
		parameters: object({ limit: number('Max rows') })
	},
	{
		name: 'expenses_list',
		description: 'Recent expenses (number, amount, category, status).',
		parameters: object({ limit: number('Max rows') })
	},
	{
		name: 'income_list',
		description: 'Recent non-sales income entries.',
		parameters: object({ limit: number('Max rows') })
	},
	{
		name: 'promotions_list',
		description: 'List promotions with type, value and status.',
		parameters: object({ limit: number('Max rows') })
	},
	{
		name: 'memberships_list',
		description: 'List membership plans with price and period.',
		parameters: object({ limit: number('Max rows') })
	},
	{
		name: 'staff_list',
		description: 'List staff members with role and status.',
		parameters: object({ limit: number('Max rows') })
	},
	{
		name: 'locations_list',
		description: 'List branches/locations.',
		parameters: object({ limit: number('Max rows') })
	},
	{
		name: 'purchase_orders_list',
		description: 'List purchase orders with supplier, status and total.',
		parameters: object({ limit: number('Max rows') })
	},
	{
		name: 'marketplace_listings_list',
		description: 'List marketplace product listings.',
		parameters: object({ limit: number('Max rows') })
	},
	{
		name: 'propose_categories_create',
		description:
			'Propose creating one or more categories. Does NOT write; the user must approve. Use for "create a cafe category".',
		parameters: object({ names: { type: 'array', items: { type: 'string' } } }, ['names'])
	},
	{
		name: 'propose_products_create',
		description:
			'Propose creating one or many products in a single approval (max 100). Missing categories are auto-created. Does NOT write.',
		parameters: object({ items: { type: 'array', items: productItemSchema } }, ['items'])
	},
	{
		name: 'propose_action',
		description:
			'Propose updating or deleting an existing record, or creating other entities. Does NOT write; the user must approve. "entity.op" kinds; for update include target + changed payload; for delete include target.',
		parameters: object(
			{
				kind: { type: 'string', enum: ACTION_KINDS },
				target: string('Record name or number (update/delete)'),
				payload: {
					type: 'object',
					additionalProperties: true,
					description: 'Record fields to create/update'
				}
			},
			['kind']
		)
	}
];

function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/** Read tools respect the user's AI privacy scopes (local reads must be on). */
function guard(domain: string, scope: keyof AiPrivacyScopes, run: () => unknown): unknown {
	if (!aiSettings.state.safety.allowLocalReadTools || !aiSettings.state.privacy[scope]) {
		return {
			ok: false,
			blocked: true,
			message: `${domain} data is disabled in AI privacy settings.`
		};
	}
	return run();
}

function clampLimit(value: unknown, fallback = 20): number {
	const parsed = Number(value);
	if (!Number.isFinite(parsed)) return fallback;
	return Math.min(Math.max(Math.floor(parsed), 1), 50);
}

interface Row {
	id: string;
	createdAt?: unknown;
	data: Record<string, unknown>;
}

function rowsOf(type: string): Row[] {
	return glo.all<Record<string, unknown>>(type) as unknown as Row[];
}

function text(row: Row, key: string): string {
	const value = row.data[key];
	return typeof value === 'string' ? value : value === undefined ? '' : String(value);
}

function amount(row: Row, key: string): number {
	const value = Number(row.data[key]);
	return Number.isFinite(value) ? value : 0;
}

function timestamp(row: Row): number {
	const value = row.data.occurredAt ?? row.data.createdAt ?? row.createdAt;
	const parsed = new Date(value as string).getTime();
	return Number.isFinite(parsed) ? parsed : 0;
}

function sortByTimeDesc(rows: Row[]): Row[] {
	return [...rows].sort((a, b) => timestamp(b) - timestamp(a));
}

function productsList(args: Record<string, unknown>) {
	const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
	const categoryName =
		typeof args.categoryName === 'string' ? args.categoryName.trim().toLowerCase() : '';
	const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50);
	const categoryNames = new Map(
		glo
			.all<Category, typeof TYPE.category>(TYPE.category)
			.map((category) => [category.id, String(category.data.name ?? '')])
	);
	const products = glo
		.all<Record<string, unknown>>(TYPE.product)
		.filter((product) => {
			const name = String(product.data.name ?? '');
			const sku = String(product.data.sku ?? '');
			if (query && !name.toLowerCase().includes(query) && !sku.toLowerCase().includes(query)) {
				return false;
			}
			if (categoryName) {
				const category = categoryNames.get(String(product.data.categoryId ?? ''))?.toLowerCase();
				if (!category || !category.includes(categoryName)) return false;
			}
			return true;
		})
		.slice(0, limit)
		.map((product) => ({
			productId: product.id,
			name: product.data.name,
			sku: product.data.sku,
			price: product.data.price,
			currency: product.data.currency,
			categoryName: categoryNames.get(String(product.data.categoryId ?? '')) ?? '',
			status: product.data.status,
			available: product.data.available
		}));
	return { ok: true, count: products.length, products };
}

function categoriesList() {
	const products = glo.all<Record<string, unknown>>(TYPE.product);
	const counts = new Map<string, number>();
	for (const product of products) {
		const id = String(product.data.categoryId ?? '');
		if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
	}
	const categories = glo.all<Record<string, unknown>>(TYPE.category).map((category) => ({
		categoryId: category.id,
		name: category.data.name,
		productCount: counts.get(category.id) ?? 0,
		status: category.data.status
	}));
	return { ok: true, categories };
}

function unitsList() {
	const units = glo.all<Record<string, unknown>>(TYPE.unit).map((unit) => ({
		unitId: unit.id,
		name: unit.data.name,
		symbol: unit.data.symbol,
		type: unit.data.type
	}));
	return { ok: true, units };
}

function customersList(args: Record<string, unknown>) {
	const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
	const limit = clampLimit(args.limit);
	const customers = rowsOf(TYPE.customer)
		.filter((row) => !query || text(row, 'name').toLowerCase().includes(query))
		.slice(0, limit)
		.map((row) => ({
			customerId: row.id,
			name: text(row, 'name'),
			email: text(row, 'email'),
			phone: text(row, 'phone'),
			segment: text(row, 'segment'),
			status: text(row, 'status'),
			totalSpend: amount(row, 'totalSpend')
		}));
	return { ok: true, count: customers.length, customers };
}

function suppliersList(args: Record<string, unknown>) {
	const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
	const limit = clampLimit(args.limit);
	const suppliers = rowsOf(TYPE.supplier)
		.filter((row) => !query || text(row, 'name').toLowerCase().includes(query))
		.slice(0, limit)
		.map((row) => ({
			supplierId: row.id,
			name: text(row, 'name'),
			contactName: text(row, 'contactName'),
			email: text(row, 'email'),
			phone: text(row, 'phone'),
			status: text(row, 'status')
		}));
	return { ok: true, count: suppliers.length, suppliers };
}

function ordersList(args: Record<string, unknown>) {
	const status = typeof args.status === 'string' ? args.status.trim().toLowerCase() : '';
	const limit = clampLimit(args.limit);
	const orders = sortByTimeDesc(rowsOf(TYPE.order))
		.filter((row) => !status || text(row, 'status').toLowerCase() === status)
		.slice(0, limit)
		.map((row) => ({
			orderId: row.id,
			number: text(row, 'number'),
			status: text(row, 'status'),
			total: amount(row, 'total'),
			currency: text(row, 'currency') || tenant.state.currency,
			customerId: text(row, 'customerId'),
			occurredAt: row.data.occurredAt ?? row.createdAt
		}));
	return { ok: true, count: orders.length, orders };
}

function salesSummary() {
	const startToday = new Date();
	startToday.setHours(0, 0, 0, 0);
	const todayMs = startToday.getTime();
	const monthMs = new Date(startToday.getFullYear(), startToday.getMonth(), 1).getTime();
	let todayRevenue = 0;
	let monthRevenue = 0;
	let orders = 0;
	for (const row of rowsOf(TYPE.order)) {
		orders += 1;
		const at = timestamp(row);
		const total = amount(row, 'total');
		if (at >= todayMs) todayRevenue += total;
		if (at >= monthMs) monthRevenue += total;
	}
	return {
		ok: true,
		currency: tenant.state.currency,
		orders,
		todayRevenue,
		monthRevenue
	};
}

function lowStockList(args: Record<string, unknown>) {
	const limit = clampLimit(args.limit);
	const items = rowsOf(TYPE.product)
		.filter((row) => row.data.trackInventory !== false)
		.map((row) => {
			const inventory = asRecord(row.data.inventory);
			const stock = amount(row, 'stockLevel');
			const threshold = Number(inventory.lowStockThreshold);
			return {
				productId: row.id,
				name: text(row, 'name'),
				stock,
				lowStockThreshold: Number.isFinite(threshold) ? threshold : 0
			};
		})
		.filter((item) => item.stock <= item.lowStockThreshold)
		.sort((a, b) => a.stock - b.stock)
		.slice(0, limit);
	return { ok: true, count: items.length, items };
}

function financeList(type: string, args: Record<string, unknown>) {
	const limit = clampLimit(args.limit);
	const rows = sortByTimeDesc(rowsOf(type))
		.slice(0, limit)
		.map((row) => ({
			id: row.id,
			number: text(row, 'number'),
			description: text(row, 'description'),
			category: text(row, 'category'),
			amount: amount(row, 'amount'),
			currency: text(row, 'currency') || tenant.state.currency,
			status: text(row, 'status'),
			occurredAt: row.data.occurredAt ?? row.createdAt
		}));
	return { ok: true, count: rows.length, entries: rows };
}

function promotionsList(args: Record<string, unknown>) {
	const limit = clampLimit(args.limit);
	const promotions = rowsOf(TYPE.promotion)
		.slice(0, limit)
		.map((row) => ({
			promotionId: row.id,
			name: text(row, 'name'),
			type: text(row, 'type'),
			value: amount(row, 'value'),
			status: text(row, 'status')
		}));
	return { ok: true, count: promotions.length, promotions };
}

function membershipsList(args: Record<string, unknown>) {
	const limit = clampLimit(args.limit);
	const memberships = rowsOf(TYPE.membership)
		.slice(0, limit)
		.map((row) => ({
			membershipId: row.id,
			name: text(row, 'name'),
			price: amount(row, 'price'),
			currency: text(row, 'currency') || tenant.state.currency,
			period: text(row, 'period'),
			status: text(row, 'status')
		}));
	return { ok: true, count: memberships.length, memberships };
}

function staffList(args: Record<string, unknown>) {
	const limit = clampLimit(args.limit);
	const staff = rowsOf(TYPE.staff)
		.slice(0, limit)
		.map((row) => ({
			staffId: row.id,
			name: text(row, 'name'),
			role: text(row, 'role'),
			status: text(row, 'status'),
			email: text(row, 'email')
		}));
	return { ok: true, count: staff.length, staff };
}

function locationsList(args: Record<string, unknown>) {
	const limit = clampLimit(args.limit);
	const locations = rowsOf(TYPE.location)
		.slice(0, limit)
		.map((row) => ({
			locationId: row.id,
			name: text(row, 'name'),
			code: text(row, 'code'),
			address: text(row, 'address'),
			status: text(row, 'status')
		}));
	return { ok: true, count: locations.length, locations };
}

function purchaseOrdersList(args: Record<string, unknown>) {
	const limit = clampLimit(args.limit);
	const orders = sortByTimeDesc(rowsOf(TYPE.purchaseOrder))
		.slice(0, limit)
		.map((row) => ({
			purchaseOrderId: row.id,
			number: text(row, 'number'),
			supplierName: text(row, 'supplierName'),
			status: text(row, 'status'),
			total: amount(row, 'total'),
			currency: text(row, 'currency') || tenant.state.currency,
			orderedAt: row.data.orderedAt ?? row.createdAt
		}));
	return { ok: true, count: orders.length, orders };
}

function marketplaceListingsList(args: Record<string, unknown>) {
	const limit = clampLimit(args.limit);
	const listings = rowsOf(TYPE.marketplaceProduct)
		.slice(0, limit)
		.map((row) => ({
			listingId: row.id,
			name: text(row, 'name'),
			status: text(row, 'status'),
			price: amount(row, 'price'),
			currency: text(row, 'currency') || tenant.state.currency
		}));
	return { ok: true, count: listings.length, listings };
}

function propose(kind: AiActionKind, payload: Record<string, unknown>, target?: string) {
	const proposal: AiActionProposal = {
		id: `tool_${Date.now().toString(36)}`,
		kind,
		target,
		payload,
		status: 'pending'
	};
	const result = previewProposal(proposal);
	if (!result.ok) return { ok: false, proposed: false, message: result.message };
	return { ok: true, proposed: true, action: proposal };
}

export async function executeAiTool(name: string, args: Record<string, unknown>): Promise<unknown> {
	switch (name) {
		case 'products_list':
			return guard('Catalog', 'shareCatalog', () => productsList(args));
		case 'categories_list':
			return guard('Catalog', 'shareCatalog', () => categoriesList());
		case 'units_list':
			return guard('Catalog', 'shareCatalog', () => unitsList());
		case 'customers_list':
			return guard('Customer', 'shareCustomers', () => customersList(args));
		case 'suppliers_list':
			return guard('Supplier', 'shareInventory', () => suppliersList(args));
		case 'orders_list':
			return guard('Sales', 'shareSales', () => ordersList(args));
		case 'sales_summary':
			return guard('Sales', 'shareSales', () => salesSummary());
		case 'low_stock_list':
			return guard('Inventory', 'shareInventory', () => lowStockList(args));
		case 'expenses_list':
			return guard('Finance', 'shareFinance', () => financeList(TYPE.expense, args));
		case 'income_list':
			return guard('Finance', 'shareFinance', () => financeList(TYPE.income, args));
		case 'promotions_list':
			return guard('Promotions', 'sharePromotions', () => promotionsList(args));
		case 'memberships_list':
			return guard('Membership', 'shareCustomers', () => membershipsList(args));
		case 'staff_list':
			return guard('Staff', 'shareStaff', () => staffList(args));
		case 'locations_list':
			return guard('Location', 'shareCatalog', () => locationsList(args));
		case 'purchase_orders_list':
			return guard('Purchase order', 'shareObp', () => purchaseOrdersList(args));
		case 'marketplace_listings_list':
			return guard('Marketplace', 'shareMarketplace', () => marketplaceListingsList(args));
		case 'propose_categories_create': {
			const names = Array.isArray(args.names) ? args.names : [];
			return propose('category.create', { names });
		}
		case 'propose_products_create': {
			const items = Array.isArray(args.items) ? args.items : [];
			return propose('product.create', { items });
		}
		case 'propose_action': {
			const kind = String(args.kind ?? '');
			if (!kind) return { ok: false, proposed: false, message: 'kind is required' };
			return propose(
				kind as AiActionKind,
				asRecord(args.payload),
				typeof args.target === 'string' ? args.target : undefined
			);
		}
		default:
			return { ok: false, message: `Unknown tool: ${name}` };
	}
}

/** Collect proposed actions from tool results. */
export function actionsFromToolResults(
	results: { name: string; result: unknown }[]
): AiActionProposal[] {
	const actions: AiActionProposal[] = [];
	for (const entry of results) {
		const result = asRecord(entry.result);
		if (result.proposed && result.action) {
			const action = result.action as AiActionProposal;
			actions.push({
				...action,
				id: `${action.kind}::${actions.length}::${Date.now().toString(36)}`
			});
		}
	}
	return actions;
}
