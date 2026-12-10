/**
 * Builds the compact, privacy-scoped business context sent with every AI chat
 * request. Only aggregate counts and totals leave the device — never raw
 * customer records, receipts, or payment credentials.
 *
 * Every scope is AND-ed with the user's privacy toggle, the active role's RBAC
 * permission, and the module feature flag. A privacy switch can never widen a
 * role: a cashier with sales access still gets nothing from finance/staff.
 */
import type { GloOrder } from '@bitos/bnos-core/glo';
import { glo } from '$nostr/store.svelte';
import { dataSync } from '$nostr/sync.svelte';
import { tenant } from '$nostr/tenant.svelte';
import { i18n } from '$lib/i18n/i18n.svelte';
import {
	TYPE,
	type Coupon,
	type Expense,
	type Income,
	type LoyaltyPoints,
	type MarketplaceConnection,
	type MarketplaceProduct,
	type MarketplaceReview,
	type Product,
	type Promotion,
	type PurchaseOrder,
	type Staff
} from '$lib/domain';
import type { PermissionResource } from '$lib/domain/permissions';
import { features, type FeatureKey } from '$lib/features.svelte';
import { permissions } from '$lib/permissions.svelte';
import { lowStockSummary, startOfMonth, startOfToday, startOfWeek } from '$lib/dashboard/metrics';
import { aiSettings, type AiPrivacyScopeKey } from './settings.svelte';

export interface AiContextTrace {
	tool: string;
	summary: string;
}

export interface AiContextCounts {
	orders: number;
	todaysRevenue: number;
	monthRevenue: number;
	products: number;
	lowStock: number;
	outOfStock: number;
	customers: number;
	monthExpenses: number;
	monthIncome: number;
	staff: number;
	marketplaceListings: number;
	restaurantTables: number;
	promotions: number;
	purchaseOrders: number;
}

export interface ScopedBusinessContext {
	contextText: string;
	traces: AiContextTrace[];
	counts: AiContextCounts;
}

interface ScopeGate {
	resources: PermissionResource[];
	feature?: FeatureKey;
}

const SCOPE_GATES: Record<AiPrivacyScopeKey, ScopeGate> = {
	shareSales: { resources: ['orders', 'payments'] },
	shareCatalog: { resources: ['products'] },
	shareInventory: { resources: ['inventory', 'products'] },
	shareCustomers: { resources: ['customers'] },
	shareFinance: { resources: ['accounting', 'reports'] },
	shareStaff: { resources: ['staff'] },
	shareMarketplace: { resources: ['marketplace'], feature: 'marketplace' },
	shareRestaurant: { resources: ['orders'], feature: 'restaurant' },
	sharePromotions: { resources: ['discounts'] },
	shareObp: { resources: ['purchase_orders'], feature: 'obp' }
};

type BlockReason = 'privacy' | 'module' | 'permission';

function blockReason(key: AiPrivacyScopeKey): BlockReason | null {
	if (!aiSettings.state.privacy[key]) return 'privacy';
	const gate = SCOPE_GATES[key];
	if (gate.feature && !features.state[gate.feature]) return 'module';
	if (!gate.resources.some((resource) => permissions.can(resource, 'read'))) return 'permission';
	return null;
}

function blockedLine(label: string, reason: BlockReason): string {
	if (reason === 'privacy') return `${label}: hidden by privacy scope.`;
	if (reason === 'module') return `${label}: module is disabled.`;
	return `${label}: hidden — your role cannot read this data.`;
}

function statusOf(row: { data: unknown }): string {
	const data = row.data as Record<string, unknown> | null;
	return typeof data?.status === 'string' ? data.status.toLowerCase() : '';
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return true;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	return predicate();
}

/**
 * Hydration is asynchronous (IndexedDB → reactive store). Without waiting, the
 * very first AI request would summarize empty arrays and report a false “no
 * sales” answer. If nothing is cached after hydration, pull operational data
 * from relays once so the model sees current records.
 */
async function ensureContextData(types: string[]): Promise<void> {
	for (const type of types) glo.hydrate(type);
	const ready = () => types.every((type) => glo.isHydrated(type));
	await waitFor(ready, 1200);

	if (ready() && types.some((type) => glo.all<unknown>(type).length > 0)) return;

	try {
		await dataSync.syncTypes(types, {
			scope: 'ai-context',
			cooldownMs: 15_000,
			silent: false
		});
	} catch {
		/* offline or no relay access — fall back to whatever is cached */
	}
	await waitFor(ready, 600);
}

export async function buildScopedBusinessContext(): Promise<ScopedBusinessContext> {
	const traces: AiContextTrace[] = [];
	const lines: string[] = [];
	const counts: AiContextCounts = {
		orders: 0,
		todaysRevenue: 0,
		monthRevenue: 0,
		products: 0,
		lowStock: 0,
		outOfStock: 0,
		customers: 0,
		monthExpenses: 0,
		monthIncome: 0,
		staff: 0,
		marketplaceListings: 0,
		restaurantTables: 0,
		promotions: 0,
		purchaseOrders: 0
	};

	const currency = tenant.state.currency || 'USD';
	const business = tenant.state.organizationName || 'This business';
	lines.push(
		`Business: ${business} (${tenant.state.businessType}, currency=${currency}, locale=${i18n.locale}, date=${new Date().toISOString().slice(0, 10)})`
	);

	if (!aiSettings.state.safety.allowLocalReadTools) {
		lines.push('Live business summaries are disabled in AI safety settings.');
		traces.push({ tool: 'local_read_guard', summary: 'Local reads skipped by safety settings' });
		return { contextText: lines.join('\n'), traces, counts };
	}

	const access = {
		sales: blockReason('shareSales'),
		catalog: blockReason('shareCatalog'),
		inventory: blockReason('shareInventory'),
		customers: blockReason('shareCustomers'),
		finance: blockReason('shareFinance'),
		staff: blockReason('shareStaff'),
		marketplace: blockReason('shareMarketplace'),
		restaurant: blockReason('shareRestaurant'),
		promotions: blockReason('sharePromotions'),
		obp: blockReason('shareObp')
	} satisfies Record<string, BlockReason | null>;

	const wantedTypes = new Set<string>();
	if (!access.sales) wantedTypes.add(TYPE.order);
	if (!access.catalog || !access.inventory) {
		wantedTypes.add(TYPE.product);
		wantedTypes.add(TYPE.category);
		wantedTypes.add(TYPE.unit);
	}
	if (!access.inventory) wantedTypes.add(TYPE.supplier);
	if (!access.customers) {
		wantedTypes.add(TYPE.customer);
		wantedTypes.add(TYPE.membership);
	}
	if (!access.finance) {
		wantedTypes.add(TYPE.expense);
		wantedTypes.add(TYPE.income);
	}
	if (!access.staff) wantedTypes.add(TYPE.staff);
	if (!access.marketplace) {
		wantedTypes.add(TYPE.marketplaceConnection);
		wantedTypes.add(TYPE.marketplaceProduct);
		wantedTypes.add(TYPE.marketplaceReview);
	}
	if (!access.restaurant) {
		wantedTypes.add(TYPE.restaurantTable);
		wantedTypes.add(TYPE.restaurantKitchenTicket);
		wantedTypes.add(TYPE.restaurantGuestRequest);
	}
	if (!access.promotions) {
		wantedTypes.add(TYPE.promotion);
		wantedTypes.add(TYPE.coupon);
		wantedTypes.add(TYPE.loyaltyPoints);
	}
	if (!access.obp) wantedTypes.add(TYPE.purchaseOrder);
	await ensureContextData([...wantedTypes]);

	if (access.sales) {
		lines.push(blockedLine('Sales', access.sales));
	} else {
		const orders = glo.all<GloOrder, typeof TYPE.order>(TYPE.order);
		const todayStart = startOfToday();
		const weekStart = startOfWeek(new Date());
		const monthStart = startOfMonth(new Date());
		const productTotals = new Map<string, { qty: number; revenue: number }>();
		let todayRevenue = 0;
		let weekRevenue = 0;
		let monthRevenue = 0;

		for (const order of orders) {
			const data = order.data;
			const total = Number(data.total ?? 0);
			const at = new Date(data.occurredAt ?? 0).getTime();
			if (at >= todayStart) todayRevenue += total;
			if (at >= weekStart) weekRevenue += total;
			if (at >= monthStart) monthRevenue += total;
			for (const line of data.lines ?? []) {
				const name = line.name || 'Item';
				const entry = productTotals.get(name) ?? { qty: 0, revenue: 0 };
				entry.qty += line.quantity ?? 0;
				entry.revenue += line.total ?? 0;
				productTotals.set(name, entry);
			}
		}

		const top = [...productTotals.entries()]
			.sort((a, b) => b[1].qty - a[1].qty)
			.slice(0, 5)
			.map(([name, v]) => `${name} (${v.qty} sold)`)
			.join(', ');

		counts.orders = orders.length;
		counts.todaysRevenue = todayRevenue;
		counts.monthRevenue = monthRevenue;

		lines.push(
			`Sales: ${orders.length} orders total, ${todayRevenue.toFixed(2)} ${currency} today, ${weekRevenue.toFixed(2)} ${currency} this week, ${monthRevenue.toFixed(2)} ${currency} this month.` +
				(top ? ` Top sellers: ${top}.` : '')
		);
		traces.push({
			tool: 'read_sales',
			summary: `${orders.length} orders · ${todayRevenue.toFixed(2)} today · ${monthRevenue.toFixed(2)} this month`
		});
	}

	if (access.catalog) {
		lines.push(blockedLine('Catalog', access.catalog));
	} else {
		const products = glo.all<Product, typeof TYPE.product>(TYPE.product);
		const categoryRows = glo.all(TYPE.category);
		const categories = categoryRows.length;
		const units = glo.all(TYPE.unit).length;
		const active = products.filter((product) => product.data.available !== false).length;
		counts.products = products.length;
		lines.push(
			`Catalog: ${products.length} products (${active} available), ${categories} categories, ${units} units.`
		);
		const productNames = products
			.map((product) => String(product.data.name ?? '').trim())
			.filter(Boolean)
			.slice(0, 40);
		if (productNames.length) {
			lines.push(
				`Product names: ${productNames.join(', ')}${products.length > productNames.length ? ', …' : ''}.`
			);
		}
		const categoryNames = categoryRows
			.map((category) => String((category.data as { name?: string }).name ?? '').trim())
			.filter(Boolean)
			.slice(0, 30);
		if (categoryNames.length) lines.push(`Category names: ${categoryNames.join(', ')}.`);
		const unitNames = glo
			.all(TYPE.unit)
			.map((unit) => String((unit.data as { name?: string }).name ?? '').trim())
			.filter(Boolean)
			.slice(0, 20);
		if (unitNames.length) lines.push(`Unit names: ${unitNames.join(', ')}.`);
		const modifierNames = glo
			.all(TYPE.modifierGroup)
			.map((group) => String((group.data as { name?: string }).name ?? '').trim())
			.filter(Boolean)
			.slice(0, 20);
		if (modifierNames.length) lines.push(`Modifier group names: ${modifierNames.join(', ')}.`);
		traces.push({
			tool: 'read_catalog',
			summary: `${products.length} products · ${categories} categories · ${units} units`
		});
	}

	if (access.inventory) {
		lines.push(blockedLine('Inventory', access.inventory));
	} else {
		const products = glo.all<Product, typeof TYPE.product>(TYPE.product);
		const low = lowStockSummary(products, 8);
		const supplierRows = glo.all(TYPE.supplier);
		const suppliers = supplierRows.length;
		const lowNames = low.items
			.slice(0, 6)
			.map((p) => `${p.name} (${p.stock})`)
			.join(', ');
		counts.products = Math.max(counts.products, products.length);
		counts.lowStock = low.low;
		counts.outOfStock = low.out;
		lines.push(
			`Inventory: ${products.length} tracked products, ${low.low} low-stock, ${low.out} out-of-stock, ${suppliers} suppliers.` +
				(lowNames ? ` Attention: ${lowNames}.` : '')
		);
		const supplierNames = supplierRows
			.map((supplier) => String((supplier.data as { name?: string }).name ?? '').trim())
			.filter(Boolean)
			.slice(0, 20);
		if (supplierNames.length) lines.push(`Supplier names: ${supplierNames.join(', ')}.`);
		traces.push({
			tool: 'read_inventory',
			summary: `${low.low} low · ${low.out} out · ${suppliers} suppliers`
		});
	}

	if (access.customers) {
		lines.push(blockedLine('Customers', access.customers));
	} else {
		const customers = glo.all(TYPE.customer);
		const memberships = glo.all(TYPE.membership).length;
		counts.customers = customers.length;
		lines.push(
			`Customers: ${customers.length} customer records${memberships ? `, ${memberships} memberships` : ''}.`
		);
		const customerNames = customers
			.map((customer) => String((customer.data as { name?: string }).name ?? '').trim())
			.filter(Boolean)
			.slice(0, 30);
		if (customerNames.length) lines.push(`Customer names: ${customerNames.join(', ')}.`);
		traces.push({
			tool: 'read_customers',
			summary: `${customers.length} customers · ${memberships} memberships`
		});
	}

	if (access.finance) {
		lines.push(blockedLine('Finance', access.finance));
	} else {
		const monthStart = startOfMonth(new Date());
		const expenses = glo.all<Expense, typeof TYPE.expense>(TYPE.expense);
		const incomes = glo.all<Income, typeof TYPE.income>(TYPE.income);
		const sumSince = (
			rows: { data: { occurredAt?: string; amount?: number; status?: string } }[]
		) =>
			rows.reduce((sum, row) => {
				if (row.data.status === 'cancelled' || row.data.status === 'draft') return sum;
				const at = new Date(row.data.occurredAt ?? 0).getTime();
				if (at < monthStart) return sum;
				return sum + Number(row.data.amount ?? 0);
			}, 0);

		counts.monthExpenses = sumSince(expenses);
		counts.monthIncome = sumSince(incomes);
		const net = counts.monthIncome - counts.monthExpenses;
		lines.push(
			`Finance: ${counts.monthExpenses.toFixed(2)} ${currency} expenses and ${counts.monthIncome.toFixed(2)} ${currency} other income this month (net ${net.toFixed(2)} ${currency}).`
		);
		traces.push({
			tool: 'read_finance',
			summary: `Expenses ${counts.monthExpenses.toFixed(2)} · Income ${counts.monthIncome.toFixed(2)}`
		});
	}

	if (access.staff) {
		lines.push(blockedLine('Staff', access.staff));
	} else {
		const staff = glo.all<Staff, typeof TYPE.staff>(TYPE.staff);
		const active = staff.filter((member) => member.data.status === 'active').length;
		counts.staff = staff.length;
		lines.push(`Staff: ${staff.length} team members (${active} active). Aggregate counts only.`);
		traces.push({ tool: 'read_staff', summary: `${staff.length} staff · ${active} active` });
	}

	if (access.marketplace) {
		lines.push(blockedLine('Marketplace', access.marketplace));
	} else {
		const connections = glo.all<MarketplaceConnection, typeof TYPE.marketplaceConnection>(
			TYPE.marketplaceConnection
		);
		const listings = glo.all<MarketplaceProduct, typeof TYPE.marketplaceProduct>(
			TYPE.marketplaceProduct
		);
		const reviews = glo.all<MarketplaceReview, typeof TYPE.marketplaceReview>(
			TYPE.marketplaceReview
		);
		const connected = connections.filter((c) => c.data.status === 'connected').length;
		const liveListings = listings.filter((l) => l.data.status === 'active').length;
		const pendingReviews = reviews.filter((r) => r.data.status === 'pending').length;
		counts.marketplaceListings = liveListings;
		lines.push(
			`Marketplace: ${connected} connected channels, ${listings.length} listings (${liveListings} active), ${pendingReviews} reviews awaiting reply.`
		);
		traces.push({
			tool: 'read_marketplace',
			summary: `${connected} channels · ${liveListings} active listings · ${pendingReviews} pending reviews`
		});
	}

	if (access.restaurant) {
		lines.push(blockedLine('Restaurant', access.restaurant));
	} else {
		const tables = glo.all(TYPE.restaurantTable);
		const tickets = glo.all(TYPE.restaurantKitchenTicket);
		const requests = glo.all(TYPE.restaurantGuestRequest);
		const openTickets = tickets.filter(
			(ticket) => !['done', 'served', 'closed', 'cancelled'].includes(statusOf(ticket))
		).length;
		const openRequests = requests.filter(
			(request) => !['done', 'resolved', 'cancelled'].includes(statusOf(request))
		).length;
		counts.restaurantTables = tables.length;
		lines.push(
			`Restaurant: ${tables.length} tables, ${openTickets} open kitchen tickets, ${openRequests} open guest requests.`
		);
		traces.push({
			tool: 'read_restaurant',
			summary: `${tables.length} tables · ${openTickets} kitchen · ${openRequests} requests`
		});
	}

	if (access.promotions) {
		lines.push(blockedLine('Promotions', access.promotions));
	} else {
		const promotions = glo.all<Promotion, typeof TYPE.promotion>(TYPE.promotion);
		const coupons = glo.all<Coupon, typeof TYPE.coupon>(TYPE.coupon);
		const loyalty = glo.all<LoyaltyPoints, typeof TYPE.loyaltyPoints>(TYPE.loyaltyPoints);
		const activePromotions = promotions.filter(
			(promotion) => promotion.data.status === 'active'
		).length;
		const activeCoupons = coupons.filter((coupon) => coupon.data.status === 'active').length;
		counts.promotions = activePromotions;
		lines.push(
			`Promotions: ${promotions.length} promotions (${activePromotions} active), ${coupons.length} coupons (${activeCoupons} active), ${loyalty.length} loyalty entries.`
		);
		traces.push({
			tool: 'read_promotions',
			summary: `${activePromotions} active promos · ${activeCoupons} active coupons`
		});
	}

	if (access.obp) {
		lines.push(blockedLine('Purchase orders (OBP)', access.obp));
	} else {
		const orders = glo.all<PurchaseOrder, typeof TYPE.purchaseOrder>(TYPE.purchaseOrder);
		const pending = orders.filter(
			(order) => !['received', 'completed', 'cancelled', 'closed'].includes(statusOf(order))
		).length;
		const total = orders.reduce((sum, order) => sum + Number(order.data.total ?? 0), 0);
		counts.purchaseOrders = orders.length;
		lines.push(
			`Purchase orders (OBP): ${orders.length} orders (${pending} open), total value ${total.toFixed(2)} ${currency}.`
		);
		traces.push({
			tool: 'read_purchase_orders',
			summary: `${orders.length} orders · ${pending} open`
		});
	}

	return { contextText: lines.join('\n'), traces, counts };
}
