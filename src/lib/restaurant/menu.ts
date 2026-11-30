/**
 * Guest menu loader.
 *
 * The guest page runs unauthenticated, so it reads the merchant's public GLO
 * catalog either from the local GLO cache (same device / offline demo) or
 * directly from relays using the merchant pubkey embedded in the table QR URL.
 */
import { decodeGloContent } from '@bitos/bnos-core/glo';
import { NOSTR_KINDS } from '@bitos/bnos-core';
import { glo } from '$nostr/store.svelte';
import { fetchEvents } from '$nostr/client';
import { TYPE, type Category, type ModifierGroup, type Product } from '$lib/domain';

export interface GuestMenuVariant {
	id: string;
	name: string;
	price: number;
	available: boolean;
}

export interface GuestMenuModifierOption {
	id: string;
	name: string;
	price: number;
	isDefault: boolean;
	available: boolean;
}

export interface GuestMenuModifierGroup {
	id: string;
	name: string;
	selectionType: 'single' | 'multiple';
	required: boolean;
	minSelections: number;
	maxSelections: number;
	modifiers: GuestMenuModifierOption[];
}

export interface GuestMenuItem {
	id: string;
	name: string;
	description?: string;
	price: number;
	currency: string;
	categoryId?: string;
	image?: string;
	available: boolean;
	prepTime?: number;
	tags?: string[];
	variants?: GuestMenuVariant[];
	modifierGroups?: GuestMenuModifierGroup[];
}

export interface GuestMenuCategory {
	id: string;
	name: string;
	sortOrder: number;
}

export interface GuestMenu {
	categories: GuestMenuCategory[];
	products: GuestMenuItem[];
}

interface RawMenu {
	categories: Array<{ object: unknown; data: Category }>;
	products: Array<{ object: unknown; data: Product }>;
	groups: Array<{ object: unknown; data: ModifierGroup }>;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
	value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;

const numberOr = (value: unknown, fallback = 0): number => {
	const n = typeof value === 'number' ? value : Number(value);
	return Number.isFinite(n) ? n : fallback;
};

const imageOf = (product: Product): string | undefined => {
	const images = Array.isArray(product.images) ? product.images : [];
	const first = images.find((image) => typeof image === 'string' && image.trim());
	return typeof first === 'string' ? first : undefined;
};

function parseVariant(price: number, raw: unknown): GuestMenuVariant | null {
	const variant = asRecord(raw);
	if (!variant) return null;
	const id = String(variant.id ?? variant.name ?? '').trim();
	const name = String(variant.name ?? '').trim();
	if (!id || !name || variant.available === false) return null;
	const modifier = numberOr(variant.priceModifier, 0);
	const relative = String(variant.priceModifierType ?? '') === 'relative';
	const explicit = variant.price !== undefined ? numberOr(variant.price, price) : null;
	const resolved = explicit ?? (relative ? price * (1 + modifier / 100) : price + modifier);
	return { id, name, price: resolved, available: true };
}

function parseModifierGroup(id: string, group: ModifierGroup): GuestMenuModifierGroup | null {
	const raw = Array.isArray(group.modifiers)
		? group.modifiers
		: Array.isArray(group.options)
			? group.options
			: [];
	const modifiers = raw
		.map((option) => {
			const name = String(option.name ?? '').trim();
			if (!name || option.available === false) return null;
			return {
				id: String(option.id ?? name),
				name,
				price: numberOr(option.price ?? option.priceAdjustment, 0),
				isDefault: Boolean(option.isDefault),
				available: true
			};
		})
		.filter((option): option is GuestMenuModifierOption => Boolean(option));

	if (!modifiers.length) return null;

	const selectionType: 'single' | 'multiple' =
		group.selectionType === 'single' || group.singleChoice ? 'single' : 'multiple';
	const maxSelections = Math.max(
		0,
		Math.round(numberOr(group.maxSelections, selectionType === 'single' ? 1 : modifiers.length))
	);

	return {
		id,
		name: String(group.name ?? '').trim(),
		selectionType,
		required: Boolean(group.required),
		minSelections: Math.max(0, Math.round(numberOr(group.minSelections, group.required ? 1 : 0))),
		maxSelections: maxSelections || (selectionType === 'single' ? 1 : modifiers.length),
		modifiers
	};
}

function buildMenu(raw: RawMenu, branchId = ''): GuestMenu {
	const modifierMap = new Map<string, GuestMenuModifierGroup>();
	for (const entry of raw.groups) {
		if (entry.data.status === 'inactive') continue;
		const group = parseModifierGroup(
			entry.object ? String(entry.object) : entry.data.name,
			entry.data
		);
		if (group) modifierMap.set(group.id, group);
	}

	const categories = raw.categories
		.filter((entry) => entry.data.active !== false && entry.data.status !== 'inactive')
		.map((entry) => ({
			id: entry.object ? String(entry.object) : entry.data.name,
			name: String(entry.data.name ?? '').trim(),
			sortOrder: numberOr(entry.data.sortOrder, 0)
		}))
		.filter((category) => category.id && category.name)
		.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));

	const products: GuestMenuItem[] = [];
	for (const entry of raw.products) {
		const product = entry.data;
		const name = String(product.name ?? '').trim();
		if (!name) continue;
		if (
			product.status === 'inactive' ||
			product.status === 'archived' ||
			product.status === 'draft'
		)
			continue;
		if (product.available === false) continue;

		const productBranch = String((product as { branchId?: string }).branchId ?? '').trim();
		if (branchId && productBranch && productBranch !== branchId) continue;

		const price = numberOr(product.price, 0);
		const variants = (Array.isArray(product.variants) ? product.variants : [])
			.map((variant) => parseVariant(price, variant))
			.filter((variant): variant is GuestMenuVariant => Boolean(variant));

		const modifierGroups = (Array.isArray(product.modifierGroupIds) ? product.modifierGroupIds : [])
			.map((id) => modifierMap.get(String(id)))
			.filter((group): group is GuestMenuModifierGroup => Boolean(group));

		products.push({
			id: entry.object ? String(entry.object) : String(product.sku ?? name),
			name,
			description: String(product.description ?? '').trim() || undefined,
			price,
			currency: String(product.currency ?? '').trim() || 'USD',
			categoryId: product.categoryId ? String(product.categoryId) : undefined,
			image: imageOf(product),
			available: true,
			prepTime: numberOr((product as { prepTime?: number }).prepTime, 0) || undefined,
			tags: Array.isArray(product.tags)
				? product.tags.map(String).filter(Boolean).slice(0, 6)
				: undefined,
			variants: variants.length ? variants : undefined,
			modifierGroups: modifierGroups.length ? modifierGroups : undefined
		});
	}

	return { categories, products };
}

/** Read the menu from the local GLO cache (same device, works offline). */
export function loadLocalMenu(): GuestMenu {
	glo.hydrate(TYPE.product);
	glo.hydrate(TYPE.category);
	glo.hydrate(TYPE.modifierGroup);

	const categories = glo.all<Category, typeof TYPE.category>(TYPE.category);
	const products = glo.all<Product, typeof TYPE.product>(TYPE.product);
	const groups = glo.all<ModifierGroup, typeof TYPE.modifierGroup>(TYPE.modifierGroup);

	return buildMenu({
		categories: categories.map((o) => ({ object: o.id, data: o.data })),
		products: products.map((o) => ({ object: o.id, data: o.data })),
		groups: groups.map((o) => ({ object: o.id, data: o.data }))
	});
}

/** Fetch the merchant's public catalog from relays (guest on another device). */
export async function loadRelayMenu(params: {
	merchantPubkey: string;
	branchId?: string;
}): Promise<GuestMenu> {
	if (!params.merchantPubkey) return { categories: [], products: [] };

	const [productEvents, categoryEvents, groupEvents] = await Promise.all([
		fetchEvents({
			kinds: [NOSTR_KINDS.PRODUCT],
			authors: [params.merchantPubkey],
			limit: 300
		}),
		fetchEvents({
			kinds: [NOSTR_KINDS.CATEGORY],
			authors: [params.merchantPubkey],
			limit: 100
		}),
		fetchEvents({
			kinds: [NOSTR_KINDS.MODIFIER_GROUP],
			authors: [params.merchantPubkey],
			limit: 100
		})
	]);

	const decode = <T>(events: { content: string }[]): Array<{ object: string; data: T }> => {
		const out: Array<{ object: string; data: T }> = [];
		for (const event of events) {
			try {
				const object = decodeGloContent(event.content);
				if (object.visibility === 'private') continue;
				if (!object.data || typeof object.data !== 'object') continue;
				out.push({ object: object.id, data: object.data as T });
			} catch {
				/* encrypted or non-GLO payload — skip */
			}
		}
		return out;
	};

	return buildMenu(
		{
			categories: decode<Category>(categoryEvents),
			products: decode<Product>(productEvents),
			groups: decode<ModifierGroup>(groupEvents)
		},
		params.branchId ?? ''
	);
}

/** Merchant display name from a kind-0 profile event. */
export async function loadMerchantName(merchantPubkey: string): Promise<string | undefined> {
	if (!merchantPubkey) return undefined;
	const events = await fetchEvents({
		kinds: [NOSTR_KINDS.PROFILE],
		authors: [merchantPubkey],
		limit: 1
	});
	const latest = [...events].sort((a, b) => b.created_at - a.created_at)[0];
	if (!latest) return undefined;
	try {
		const meta = JSON.parse(latest.content) as Record<string, unknown>;
		const name = String(meta.display_name ?? meta.name ?? '').trim();
		return name || undefined;
	} catch {
		return undefined;
	}
}
