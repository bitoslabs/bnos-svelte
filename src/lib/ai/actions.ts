/**
 * Human-in-the-loop write actions proposed by the copilot.
 *
 * The model never writes directly: it appends a fenced ```action JSON block.
 * We parse that into a proposal, strip it from the visible answer, and only
 * write to the local GLO store after the user explicitly approves the card.
 *
 * Supported operations: create, update, delete (per entity).
 */
import { glo } from '$nostr/store.svelte';
import { tenant } from '$nostr/tenant.svelte';
import {
	TYPE,
	type Category,
	type Customer,
	type Expense,
	type ExpenseCategory,
	type Income,
	type IncomeCategory,
	type Membership,
	type MembershipPeriod,
	type Promotion,
	type PromotionType,
	type Staff,
	type Supplier,
	type Unit,
	type UserRole
} from '$lib/domain';
import { newRecordId } from '$lib/utils/record-id';

export const ACTION_ENTITIES = [
	'product',
	'category',
	'unit',
	'modifierGroup',
	'customer',
	'supplier',
	'expense',
	'income',
	'promotion',
	'membership',
	'staff'
] as const;
export type AiActionEntity = (typeof ACTION_ENTITIES)[number];

export type AiActionOp = 'create' | 'update' | 'delete';
export type AiActionKind = `${AiActionEntity}.${AiActionOp}`;
export type AiActionStatus = 'pending' | 'approved' | 'rejected' | 'error';

export interface AiActionProposal {
	id: string;
	kind: AiActionKind;
	/** Name/number of the existing record for update/delete. */
	target?: string;
	payload: Record<string, unknown>;
	status: AiActionStatus;
	error?: string;
}

const ACTION_FENCE = /```action[ \t]*\n([\s\S]*?)```/gi;

const ENTITY_TYPE: Record<AiActionEntity, keyof typeof TYPE> = {
	product: 'product',
	category: 'category',
	unit: 'unit',
	modifierGroup: 'modifierGroup',
	customer: 'customer',
	supplier: 'supplier',
	expense: 'expense',
	income: 'income',
	promotion: 'promotion',
	membership: 'membership',
	staff: 'staff'
};

const EXPENSE_CATEGORIES: ExpenseCategory[] = [
	'rent',
	'utilities',
	'supplies',
	'salaries',
	'marketing',
	'maintenance',
	'transport',
	'taxes',
	'insurance',
	'depreciation',
	'professional_services',
	'technology',
	'food_cost',
	'other'
];
const INCOME_CATEGORIES: IncomeCategory[] = [
	'interest',
	'rent_received',
	'grants',
	'asset_sale',
	'supplier_refund',
	'service',
	'other'
];
const PROMOTION_TYPES: PromotionType[] = [
	'percent',
	'fixed',
	'bogo',
	'bundle',
	'discount_percent',
	'discount_fixed',
	'flash_sale',
	'happy_hour',
	'spend_x_get_y'
];
const MEMBERSHIP_PERIODS: MembershipPeriod[] = [
	'daily',
	'weekly',
	'monthly',
	'quarterly',
	'yearly',
	'one_time'
];
const PRODUCT_STATUS = ['active', 'inactive', 'archived', 'draft'] as const;
const PRODUCT_TYPES = ['standard', 'variable', 'composite', 'digital', 'service'] as const;
const CATEGORY_STATUS = ['active', 'inactive'] as const;
const UNIT_TYPES = ['count', 'weight', 'volume', 'length', 'time', 'custom'] as const;
const SELECTION_TYPES = ['single', 'multiple'] as const;

const USER_ROLES: UserRole[] = [
	'owner',
	'admin',
	'manager',
	'cashier',
	'waiter',
	'chef',
	'stock',
	'warehouse',
	'viewer',
	'franchise_owner',
	'supplier',
	'delivery',
	'customer'
];

function str(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function num(value: unknown): number | undefined {
	if (value === '' || value === null || value === undefined) return undefined;
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Parse amounts as people write them (e.g. "15,000₭", "K15,000", "LAK 15000",
 * "10%"). Handles both comma- and dot-thousands conventions.
 */
function parseAmount(value: unknown): number | undefined {
	if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
	if (typeof value !== 'string') return undefined;
	let text = value.trim().toLowerCase();
	if (!text) return undefined;
	text = text.replace(/[₭$€£¥%]/g, '').replace(/[^\d.,-]/g, '');
	if (!text) return undefined;

	const lastComma = text.lastIndexOf(',');
	const lastDot = text.lastIndexOf('.');
	if (lastComma !== -1 && lastDot !== -1) {
		text = lastComma > lastDot ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '');
	} else if (lastComma !== -1) {
		const parts = text.split(',');
		const thousands = parts.length > 1 && parts.slice(1).every((part) => part.length === 3);
		text = thousands ? text.replace(/,/g, '') : text.replace(',', '.');
	} else if (lastDot !== -1) {
		const parts = text.split('.');
		const thousands = parts.length > 1 && parts.slice(1).every((part) => part.length === 3);
		if (thousands) text = text.replace(/\./g, '');
	}

	const parsed = Number(text);
	return Number.isFinite(parsed) ? parsed : undefined;
}

function pick<T extends string>(
	value: unknown,
	allowed: readonly T[],
	fallback?: T
): T | undefined {
	return typeof value === 'string' && allowed.includes(value as T) ? (value as T) : fallback;
}

function code(prefix: string): string {
	return `${prefix}-${Date.now().toString(36).toUpperCase()}`;
}

/** Pull action blocks out of an assistant reply; returns the cleaned content. */
export function parseActions(
	messageId: string,
	content: string
): { content: string; actions: AiActionProposal[] } {
	const actions: AiActionProposal[] = [];
	let index = 0;

	const push = (raw: unknown) => {
		if (!raw || typeof raw !== 'object') return;
		const parsed = raw as Record<string, unknown>;
		const kind = parsed.kind;
		if (!isActionKind(kind)) return;
		actions.push({
			id: `${messageId}::action::${index++}`,
			kind,
			target: str(parsed.target),
			payload: (parsed.payload ?? {}) as Record<string, unknown>,
			status: 'pending'
		});
	};

	const cleaned = content.replace(ACTION_FENCE, (_match, body: string) => {
		try {
			const parsed = JSON.parse(body.trim()) as unknown;
			if (Array.isArray(parsed)) parsed.forEach(push);
			else push(parsed);
		} catch {
			/* ignore malformed action blocks */
		}
		return '';
	});

	return { content: cleaned.replace(/\n{3,}/g, '\n\n').trim(), actions };
}

function isActionKind(value: unknown): value is AiActionKind {
	if (typeof value !== 'string') return false;
	const [entity, op] = value.split('.');
	return (
		(ACTION_ENTITIES as readonly string[]).includes(entity) &&
		(op === 'create' || op === 'update' || op === 'delete')
	);
}

function findCategoryId(name: string): string | undefined {
	const target = name.toLowerCase();
	const match = glo
		.all<Category, typeof TYPE.category>(TYPE.category)
		.find((category) => (category.data.name ?? '').toLowerCase() === target);
	return match?.id;
}

/** Resolve a category by name, creating it on demand (used by product create). */
async function ensureCategoryId(name: string): Promise<string> {
	const existing = findCategoryId(name);
	if (existing) return existing;
	const created = await glo.upsert(
		TYPE.category,
		{ name, active: true, status: 'active' },
		{ id: newRecordId('category') }
	);
	return created.id;
}

function existingProductNames(): Set<string> {
	return new Set(
		glo
			.all<Record<string, unknown>>(TYPE.product)
			.map((product) =>
				String(product.data.name ?? '')
					.trim()
					.toLowerCase()
			)
			.filter(Boolean)
	);
}

function existingCategoryNames(): Set<string> {
	return new Set(
		glo
			.all<Record<string, unknown>>(TYPE.category)
			.map((category) =>
				String(category.data.name ?? '')
					.trim()
					.toLowerCase()
			)
			.filter(Boolean)
	);
}

/** Normalize a product payload so create/update share the same field handling. */
function productFields(payload: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};

	const name = str(payload.name);
	if (name) out.name = name;
	for (const key of ['sku', 'barcode', 'description', 'unitId', 'currency'] as const) {
		const value = str(payload[key]);
		if (value) out[key] = value;
	}
	for (const key of ['price', 'compareAtPrice', 'minimumPrice', 'taxRate'] as const) {
		const value = parseAmount(payload[key]);
		if (value !== undefined) out[key] = value;
	}
	for (const key of ['sortOrder', 'prepTime', 'stockLevel'] as const) {
		const value = num(payload[key]);
		if (value !== undefined) out[key] = value;
	}
	const costPrice = parseAmount(payload.costPrice ?? payload.cost);
	if (costPrice !== undefined) out.costPrice = costPrice;

	const status = pick(payload.status, PRODUCT_STATUS);
	if (status) out.status = status;
	const type = pick(payload.type, PRODUCT_TYPES);
	if (type) out.type = type;

	for (const key of [
		'available',
		'isPublic',
		'trackInventory',
		'taxInclusive',
		'taxable'
	] as const) {
		if (typeof payload[key] === 'boolean') out[key] = payload[key];
	}

	const categoryName = str(payload.category) ?? str(payload.categoryName);
	const categoryId = str(payload.categoryId);
	if (categoryName) out.categoryId = findCategoryId(categoryName);
	else if (categoryId) out.categoryId = categoryId;

	const image = str(payload.image);
	if (image) {
		out.image = image;
		out.images = [image];
	} else if (Array.isArray(payload.images)) {
		const images = payload.images.filter((item): item is string => typeof item === 'string');
		if (images.length) {
			out.images = images;
			out.image = images[0];
		}
	}
	if (Array.isArray(payload.tags)) {
		out.tags = payload.tags.filter((tag): tag is string => typeof tag === 'string');
	}

	const lowStockThreshold = num(payload.lowStockThreshold);
	if (lowStockThreshold !== undefined) out.inventory = { lowStockThreshold };

	return out;
}

function categoryFields(payload: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const name = str(payload.name);
	if (name) out.name = name;
	for (const key of ['description', 'icon', 'color', 'image'] as const) {
		const value = str(payload[key]);
		if (value) out[key] = value;
	}
	const sortOrder = num(payload.sortOrder);
	if (sortOrder !== undefined) out.sortOrder = sortOrder;

	const parentName = str(payload.parent) ?? str(payload.parentName);
	const parentId = str(payload.parentId);
	if (parentName) {
		const id = findCategoryId(parentName);
		if (id) out.parentId = id;
	} else if (parentId) {
		out.parentId = parentId;
	}

	const status = pick(payload.status, CATEGORY_STATUS);
	if (status) {
		out.status = status;
		out.active = status === 'active';
	} else if (typeof payload.active === 'boolean') {
		out.active = payload.active;
		out.status = payload.active ? 'active' : 'inactive';
	}
	return out;
}

function findUnitId(name: string): string | undefined {
	const target = name.toLowerCase();
	const match = glo
		.all<Unit, typeof TYPE.unit>(TYPE.unit)
		.find((unit) => (unit.data.name ?? '').toLowerCase() === target);
	return match?.id;
}

function unitFields(payload: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const name = str(payload.name);
	if (name) out.name = name;
	const symbol = str(payload.symbol);
	if (symbol) out.symbol = symbol;
	const precision = num(payload.precision);
	if (precision !== undefined) out.precision = precision;
	const type = pick(payload.type, UNIT_TYPES);
	if (type) out.type = type;

	const baseName = str(payload.baseUnit) ?? str(payload.baseUnitName);
	const baseId = str(payload.baseUnitId);
	if (baseName) {
		const id = findUnitId(baseName);
		if (id) out.baseUnitId = id;
	} else if (baseId) {
		out.baseUnitId = baseId;
	}
	const conversionFactor = num(payload.conversionFactor);
	if (conversionFactor !== undefined) out.conversionFactor = conversionFactor;
	if (typeof payload.isDefault === 'boolean') out.isDefault = payload.isDefault;
	return out;
}

function modifierGroupFields(payload: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const name = str(payload.name);
	if (name) out.name = name;
	const description = str(payload.description);
	if (description) out.description = description;
	const selectionType = pick(payload.selectionType, SELECTION_TYPES);
	if (selectionType) {
		out.selectionType = selectionType;
		if (typeof payload.singleChoice !== 'boolean') out.singleChoice = selectionType === 'single';
	}
	if (typeof payload.singleChoice === 'boolean') out.singleChoice = payload.singleChoice;
	if (typeof payload.required === 'boolean') out.required = payload.required;
	for (const key of ['minSelections', 'maxSelections', 'sortOrder'] as const) {
		const value = num(payload[key]);
		if (value !== undefined) out[key] = value;
	}
	const status = pick(payload.status, CATEGORY_STATUS);
	if (status) out.status = status;
	const modifiers = Array.isArray(payload.modifiers)
		? payload.modifiers
		: Array.isArray(payload.options)
			? payload.options
			: undefined;
	if (modifiers) out.modifiers = modifiers;
	const productId = str(payload.productId);
	if (productId) out.productId = productId;
	if (Array.isArray(payload.productIds)) {
		out.productIds = payload.productIds.filter((id): id is string => typeof id === 'string');
	}
	return out;
}

type RecordHandle = { id: string; data: Record<string, unknown> };

function resolveRecord(entity: AiActionEntity, target: unknown): RecordHandle {
	const needle = str(target);
	if (!needle) throw new Error(`Which ${entity}? Provide a name or number.`);
	const type = TYPE[ENTITY_TYPE[entity]];
	const list = glo.all<Record<string, unknown>>(type) as RecordHandle[];
	const lower = needle.toLowerCase();
	const label = (record: RecordHandle) =>
		String(record.data.name ?? record.data.number ?? record.data.code ?? '').toLowerCase();
	return (
		list.find((record) => record.id === needle) ??
		list.find((record) => label(record) === lower) ??
		list.find((record) => label(record).includes(lower)) ??
		(() => {
			throw new Error(`No ${entity} found matching “${needle}”.`);
		})()
	);
}

/** Lightweight validation used when a tool proposes an action (no writes). */
export function previewProposal(proposal: AiActionProposal): { ok: boolean; message?: string } {
	try {
		const [entity, op] = proposal.kind.split('.') as [AiActionEntity, AiActionOp];
		if (op !== 'create') {
			resolveRecord(entity, proposal.target);
			return { ok: true };
		}
		const payload = proposal.payload;
		if (entity === 'product') {
			const items = Array.isArray(payload.items) ? payload.items : [payload];
			const hasName = items.some((item) => str((item as Record<string, unknown>)?.name));
			if (!hasName) throw new Error('At least one product needs a name.');
			return { ok: true };
		}
		if (entity === 'category') {
			const names = Array.isArray(payload.names) ? payload.names : [payload.name];
			if (!names.some((name) => str(name))) throw new Error('Category name is required.');
			return { ok: true };
		}
		if (entity === 'expense' || entity === 'income') {
			if (!str(payload.description)) throw new Error('Description is required.');
			if (parseAmount(payload.amount) === undefined) {
				throw new Error('A valid amount is required.');
			}
			return { ok: true };
		}
		if (entity === 'unit') {
			if (!str(payload.name) || !str(payload.symbol)) {
				throw new Error('Unit name and symbol are required.');
			}
			return { ok: true };
		}
		if (!str(payload.name)) throw new Error(`${entity} name is required.`);
		return { ok: true };
	} catch (error) {
		return { ok: false, message: error instanceof Error ? error.message : 'Invalid action' };
	}
}

/** Apply an approved proposal to the local store. Throws on invalid input. */
export async function applyProposal(proposal: AiActionProposal): Promise<void> {
	const [entity, op] = proposal.kind.split('.') as [AiActionEntity, AiActionOp];

	if (op === 'delete') {
		const record = resolveRecord(entity, proposal.target);
		glo.remove(TYPE[ENTITY_TYPE[entity]], record.id);
		return;
	}

	if (op === 'update') {
		const record = resolveRecord(entity, proposal.target);
		const patch =
			entity === 'product'
				? productFields(proposal.payload)
				: entity === 'category'
					? categoryFields(proposal.payload)
					: entity === 'unit'
						? unitFields(proposal.payload)
						: entity === 'modifierGroup'
							? modifierGroupFields(proposal.payload)
							: proposal.payload;
		const clean: Record<string, unknown> = { ...record.data };
		for (const [key, value] of Object.entries(patch)) {
			if (key === 'id' || value === undefined) continue;
			clean[key] = value;
		}
		await glo.upsert(TYPE[ENTITY_TYPE[entity]], clean, { id: record.id });
		return;
	}

	await createRecord(entity, proposal.payload);
}

async function createRecord(
	entity: AiActionEntity,
	payload: Record<string, unknown>
): Promise<void> {
	switch (entity) {
		case 'product': {
			const items = Array.isArray(payload.items)
				? (payload.items as unknown[])
				: [payload as unknown];
			const existing = existingProductNames();
			let created = 0;
			for (const raw of items) {
				if (!raw || typeof raw !== 'object') continue;
				const item = raw as Record<string, unknown>;
				const fields = productFields(item);
				const name = str(fields.name);
				if (!name || existing.has(name.toLowerCase())) continue;
				const categoryName = str(item.category) ?? str(item.categoryName);
				if (categoryName && !str(fields.categoryId)) {
					fields.categoryId = await ensureCategoryId(categoryName);
				}
				await glo.upsert(
					TYPE.product,
					{
						currency: tenant.state.currency,
						status: 'active',
						available: true,
						isPublic: false,
						type: 'standard',
						hasVariants: false,
						...fields
					},
					{ id: newRecordId('product') }
				);
				existing.add(name.toLowerCase());
				created += 1;
			}
			if (!created) {
				throw new Error('No new products to create (missing names or already existing).');
			}
			return;
		}
		case 'category': {
			const names = Array.isArray(payload.names) ? (payload.names as unknown[]) : [payload.name];
			const existing = existingCategoryNames();
			let created = 0;
			for (const raw of names) {
				const name = str(raw);
				if (!name || existing.has(name.toLowerCase())) continue;
				const fields = categoryFields({ ...payload, name });
				await glo.upsert(
					TYPE.category,
					{ active: true, status: 'active', ...fields },
					{ id: newRecordId('category') }
				);
				existing.add(name.toLowerCase());
				created += 1;
			}
			if (!created) {
				throw new Error('No new categories to create (missing names or already existing).');
			}
			return;
		}
		case 'unit': {
			const fields = unitFields(payload);
			if (!fields.name) throw new Error('Unit name is required.');
			if (!fields.symbol) throw new Error('Unit symbol is required.');
			await glo.upsert(TYPE.unit, fields, { id: newRecordId('unit') });
			return;
		}
		case 'modifierGroup': {
			const fields = modifierGroupFields(payload);
			if (!fields.name) throw new Error('Modifier group name is required.');
			await glo.upsert(
				TYPE.modifierGroup,
				{ status: 'active', ...fields },
				{ id: newRecordId('modifier-group') }
			);
			return;
		}
		case 'customer': {
			const name = str(payload.name);
			if (!name) throw new Error('Customer name is required.');
			const notes = str(payload.notes);
			await glo.upsert<Customer>(
				TYPE.customer,
				{
					name,
					email: str(payload.email),
					phone: str(payload.phone),
					address: str(payload.address),
					notes: notes ? [notes] : undefined,
					tags: Array.isArray(payload.tags)
						? payload.tags.filter((tag): tag is string => typeof tag === 'string')
						: undefined,
					status: 'active'
				},
				{ id: newRecordId('customer') }
			);
			return;
		}
		case 'supplier': {
			const name = str(payload.name);
			if (!name) throw new Error('Supplier name is required.');
			await glo.upsert<Supplier>(
				TYPE.supplier,
				{
					name,
					code: str(payload.code),
					description: str(payload.description),
					contactName: str(payload.contactName),
					email: str(payload.email),
					phone: str(payload.phone),
					address: str(payload.address),
					website: str(payload.website),
					paymentTerms: str(payload.paymentTerms),
					currency: str(payload.currency) ?? tenant.state.currency,
					status: 'active'
				},
				{ id: newRecordId('supplier') }
			);
			return;
		}
		case 'expense': {
			const description = str(payload.description);
			const amount = parseAmount(payload.amount);
			if (!description) throw new Error('Expense description is required.');
			if (amount === undefined || amount < 0)
				throw new Error('A valid expense amount is required.');
			await glo.upsert<Expense>(
				TYPE.expense,
				{
					number: str(payload.number) ?? code('EXP'),
					description,
					category: pick(payload.category, EXPENSE_CATEGORIES, 'other')!,
					amount,
					currency: str(payload.currency) ?? tenant.state.currency,
					payee: str(payload.payee),
					method: pick(payload.method, ['cash', 'bank', 'card', 'other'] as const),
					reference: str(payload.reference),
					status: 'draft',
					occurredAt: str(payload.occurredAt) ?? new Date().toISOString()
				},
				{ id: newRecordId('expense') }
			);
			return;
		}
		case 'income': {
			const description = str(payload.description);
			const amount = parseAmount(payload.amount);
			if (!description) throw new Error('Income description is required.');
			if (amount === undefined || amount < 0) throw new Error('A valid income amount is required.');
			await glo.upsert<Income>(
				TYPE.income,
				{
					number: str(payload.number) ?? code('INC'),
					description,
					category: pick(payload.category, INCOME_CATEGORIES, 'other')!,
					amount,
					currency: str(payload.currency) ?? tenant.state.currency,
					payer: str(payload.payer),
					method: pick(payload.method, ['cash', 'bank', 'card', 'other'] as const),
					reference: str(payload.reference),
					status: 'draft',
					occurredAt: str(payload.occurredAt) ?? new Date().toISOString()
				},
				{ id: newRecordId('income') }
			);
			return;
		}
		case 'promotion': {
			const name = str(payload.name);
			const value = parseAmount(payload.value);
			if (!name) throw new Error('Promotion name is required.');
			if (value === undefined) throw new Error('A promotion value is required.');
			await glo.upsert<Promotion>(
				TYPE.promotion,
				{
					name,
					type: pick(payload.type, PROMOTION_TYPES, 'percent')!,
					value,
					description: str(payload.description),
					minimumSpend: parseAmount(payload.minimumSpend),
					status: 'active',
					active: true
				},
				{ id: newRecordId('promotion') }
			);
			return;
		}
		case 'membership': {
			const name = str(payload.name);
			const price = parseAmount(payload.price);
			if (!name) throw new Error('Membership name is required.');
			if (price === undefined) throw new Error('A membership price is required.');
			await glo.upsert<Membership>(
				TYPE.membership,
				{
					name,
					price,
					currency: str(payload.currency) ?? tenant.state.currency,
					period: pick(payload.period, MEMBERSHIP_PERIODS, 'monthly')!,
					description: str(payload.description),
					status: 'active',
					active: true
				},
				{ id: newRecordId('membership') }
			);
			return;
		}
		case 'staff': {
			const name = str(payload.name);
			if (!name) throw new Error('Staff name is required.');
			await glo.upsert<Staff>(
				TYPE.staff,
				{
					name,
					role: pick(payload.role, USER_ROLES, 'cashier')!,
					status: 'active',
					displayName: str(payload.displayName),
					email: str(payload.email),
					phone: str(payload.phone)
				},
				{ id: newRecordId('staff') }
			);
			return;
		}
	}
}
