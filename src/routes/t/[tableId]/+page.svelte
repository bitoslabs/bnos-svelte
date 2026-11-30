<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { page } from '$app/state';
	import { t } from '$lib/i18n/i18n.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import Select from '$lib/components/ui/Select.svelte';
	import Dialog from '$lib/components/ui/Dialog.svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import Icon from '$lib/components/ui/Icon.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import FilterChips from '$lib/components/ui/FilterChips.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { formatMoney, relativeTime } from '$lib/utils/format';
	import { fetchEvents } from '$nostr/client';
	import { glo } from '$nostr/store.svelte';
	import { parseTableOrderParams } from '$lib/restaurant/table-qr';
	import {
		loadLocalMenu,
		loadMerchantName,
		loadRelayMenu,
		type GuestMenu,
		type GuestMenuItem,
		type GuestMenuModifierGroup,
		type GuestMenuVariant
	} from '$lib/restaurant/menu';
	import {
		GUEST_REQUEST_KIND,
		RESTAURANT_TYPE,
		type GuestBillSummary,
		type GuestOrderModifier,
		type GuestOrderRequest,
		type GuestRequestStatus
	} from '$lib/restaurant/types';
	import { getGuestRequests, guestSigner, submitGuestRequest } from '$lib/restaurant/store';

	interface CartLine {
		key: string;
		productId: string;
		productName: string;
		quantity: number;
		unitPrice: number;
		variantId?: string;
		variantName?: string;
		modifiers?: GuestOrderModifier[];
		notes?: string;
		image?: string;
		currency?: string;
	}

	interface RelayStatus {
		status: GuestRequestStatus | 'paid';
		orderId?: string;
		rejectReason?: string;
		billSummary?: GuestBillSummary;
	}

	const params = $derived(parseTableOrderParams(page.params.tableId, page.url.searchParams));
	const guest = guestSigner();
	const tableLabel = $derived(params?.tableName || params?.tableId || '');

	let tick = $state(0);
	let timer: ReturnType<typeof setInterval> | undefined;

	let relayMenu = $state<GuestMenu>({ categories: [], products: [] });
	let merchantName = $state('');
	let loadingMenu = $state(true);
	let menuSource = $state<'local' | 'relay' | 'none'>('none');

	let cart = $state<CartLine[]>([]);
	let restored = $state(false);
	let guestName = $state('');
	let orderNotes = $state('');
	let submitting = $state(false);
	let tablePaid = $state(false);
	let relayStatuses = $state<Record<string, RelayStatus>>({});

	let activeCategory = $state('all');
	let search = $state('');

	let cartOpen = $state(false);
	let itemOpen = $state(false);
	let activeItem = $state<GuestMenuItem | null>(null);
	let itemQty = $state(1);
	let itemNotes = $state('');
	let itemVariantId = $state('');
	let modifierSel = $state<Record<string, string[]>>({});

	// ── Menu ──
	const localMenu = $derived.by(() => {
		void glo.version;
		return loadLocalMenu();
	});
	const menu = $derived(relayMenu.products.length ? relayMenu : localMenu);

	const categories = $derived(menu.categories);

	const categoryOptions = $derived([
		{ value: 'all', label: t('common.all'), count: menu.products.length },
		...categories.map((category) => ({
			value: category.id,
			label: category.name,
			count: menu.products.filter((product) => product.categoryId === category.id).length
		}))
	]);

	const filteredProducts = $derived.by(() => {
		const query = search.trim().toLowerCase();
		return menu.products.filter((product) => {
			const matchesCategory = activeCategory === 'all' || product.categoryId === activeCategory;
			const matchesSearch =
				!query ||
				product.name.toLowerCase().includes(query) ||
				(product.description ?? '').toLowerCase().includes(query) ||
				(product.tags ?? []).some((tag) => tag.toLowerCase().includes(query));
			return matchesCategory && matchesSearch;
		});
	});

	const sections = $derived.by(() => {
		const names: Record<string, string> = Object.fromEntries(
			categories.map((category) => [category.id, category.name])
		);
		const groups: Record<string, { id: string; name: string; items: GuestMenuItem[] }> = {};
		for (const product of filteredProducts) {
			const id = product.categoryId && names[product.categoryId] ? product.categoryId : 'other';
			const name = id === 'other' ? t('restaurant.otherItems') : (names[id] ?? id);
			const group = (groups[id] ??= { id, name, items: [] });
			group.items.push(product);
		}
		const order = Object.keys(names);
		return Object.values(groups).sort(
			(a, b) => (order.indexOf(a.id) + 1 || 999) - (order.indexOf(b.id) + 1 || 999)
		);
	});

	// ── Requests / bill ──
	const myRequests = $derived.by(() => {
		void tick;
		if (!params) return [] as GuestOrderRequest[];
		return getGuestRequests()
			.filter(
				(request) =>
					request.guestPubkey === guest.pubkey &&
					(request.tableId === params!.tableId ||
						(Boolean(params!.tableName) && request.tableName === params!.tableName))
			)
			.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
			.slice(0, 20);
	});

	const acceptedOrders = $derived(
		myRequests.filter(
			(request) =>
				request.requestType === 'order' &&
				(relayStatuses[request.id]?.status ?? request.status) === 'accepted'
		)
	);

	const acceptedTotal = $derived(
		acceptedOrders.reduce(
			(sum, request) =>
				sum + request.items.reduce((line, item) => line + item.unitPrice * item.quantity, 0),
			0
		)
	);

	const serverBill = $derived.by(() => {
		for (const request of myRequests) {
			const bill = relayStatuses[request.id]?.billSummary;
			if (bill) return bill;
		}
		return null;
	});

	const currency = $derived(
		cart[0]?.currency || menu.products[0]?.currency || serverBill?.currency || 'USD'
	);

	const cartCount = $derived(cart.reduce((sum, line) => sum + line.quantity, 0));
	const cartTotal = $derived(cart.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0));

	function requestStatus(request: GuestOrderRequest): GuestRequestStatus | 'paid' {
		return relayStatuses[request.id]?.status ?? request.status;
	}

	function statusColor(status: string): 'warning' | 'success' | 'error' | 'neutral' {
		if (status === 'accepted' || status === 'paid') return 'success';
		if (status === 'rejected') return 'error';
		if (status === 'pending') return 'warning';
		return 'neutral';
	}

	function statusLabel(status: string): string {
		if (status === 'accepted') return t('restaurant.accepted');
		if (status === 'rejected') return t('restaurant.rejected');
		if (status === 'paid') return t('restaurant.paid');
		return t('restaurant.pending');
	}

	function requestTotal(request: GuestOrderRequest): number {
		return request.items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
	}

	// ── Item dialog ──
	const activeVariant = $derived(
		activeItem?.variants?.find((variant) => variant.id === itemVariantId)
	);
	const modifierGroups = $derived(activeItem?.modifierGroups ?? []);

	const selectedModifiers = $derived.by(() => {
		const out: GuestOrderModifier[] = [];
		for (const group of modifierGroups) {
			for (const optionId of modifierSel[group.id] ?? []) {
				const option = group.modifiers.find((entry) => entry.id === optionId);
				if (option) {
					out.push({
						groupId: group.id,
						groupName: group.name,
						optionId: option.id,
						name: option.name,
						priceDelta: option.price
					});
				}
			}
		}
		return out;
	});

	const itemUnitPrice = $derived(
		(activeVariant?.price ?? activeItem?.price ?? 0) +
			selectedModifiers.reduce((sum, modifier) => sum + modifier.priceDelta, 0)
	);

	const modifierValid = $derived(
		modifierGroups.every((group) => {
			const count = modifierSel[group.id]?.length ?? 0;
			return count >= group.minSelections && count <= group.maxSelections;
		})
	);

	function openItem(item: GuestMenuItem) {
		activeItem = item;
		itemQty = 1;
		itemNotes = '';
		itemVariantId = item.variants?.[0]?.id ?? '';
		const selection: Record<string, string[]> = {};
		for (const group of item.modifierGroups ?? []) {
			let defaults = group.modifiers
				.filter((option) => option.isDefault)
				.map((option) => option.id);
			if (group.selectionType === 'single') defaults = defaults.slice(0, 1);
			selection[group.id] = defaults;
		}
		modifierSel = selection;
		itemOpen = true;
	}

	function toggleModifier(group: GuestMenuModifierGroup, optionId: string) {
		const current = modifierSel[group.id] ?? [];
		const single = group.selectionType === 'single' || group.maxSelections === 1;
		let next: string[];
		if (single) {
			next = current.includes(optionId) ? [] : [optionId];
		} else if (current.includes(optionId)) {
			next = current.filter((id) => id !== optionId);
		} else if (current.length >= group.maxSelections) {
			return;
		} else {
			next = [...current, optionId];
		}
		modifierSel = { ...modifierSel, [group.id]: next };
	}

	function isSelected(groupId: string, optionId: string): boolean {
		return (modifierSel[groupId] ?? []).includes(optionId);
	}

	function addToCart() {
		const item = activeItem;
		if (!item || !modifierValid) return;
		const variant: GuestMenuVariant | undefined = activeVariant;
		const modifiers = selectedModifiers;
		const notes = itemNotes.trim();
		const key = [
			item.id,
			variant?.id ?? '',
			modifiers
				.map((modifier) => `${modifier.groupId}:${modifier.optionId}`)
				.sort()
				.join(','),
			notes.toLowerCase()
		].join('|');

		const existing = cart.find((line) => line.key === key);
		if (existing) {
			cart = cart.map((line) =>
				line.key === key ? { ...line, quantity: line.quantity + itemQty } : line
			);
		} else {
			cart = [
				...cart,
				{
					key,
					productId: item.id,
					productName: item.name,
					quantity: itemQty,
					unitPrice: itemUnitPrice,
					variantId: variant?.id,
					variantName: variant?.name,
					modifiers: modifiers.length ? modifiers : undefined,
					notes: notes || undefined,
					image: item.image,
					currency: item.currency
				}
			];
		}
		itemOpen = false;
		toast.success(t('restaurant.addedToOrder'), item.name);
	}

	function changeQuantity(key: string, delta: number) {
		cart = cart
			.map((line) => (line.key === key ? { ...line, quantity: line.quantity + delta } : line))
			.filter((line) => line.quantity > 0);
	}

	function removeLine(key: string) {
		cart = cart.filter((line) => line.key !== key);
	}

	// ── Submit ──
	async function submitOrder() {
		if (!params || !cart.length || submitting || tablePaid) return;
		submitting = true;
		try {
			await submitGuestRequest({
				merchantPubkey: params.merchantPubkey,
				tableId: params.tableId,
				tableName: params.tableName || params.tableId,
				branchId: params.branchId,
				sessionId: params.sessionId,
				sessionToken: params.sessionToken,
				guestName,
				items: cart.map((line) => ({
					productId: line.productId,
					productName: line.productName,
					quantity: line.quantity,
					unitPrice: line.unitPrice,
					variantId: line.variantId,
					variantName: line.variantName,
					modifiers: line.modifiers,
					notes: line.notes
				})),
				notes: orderNotes
			});
			cart = [];
			orderNotes = '';
			cartOpen = false;
			toast.success(t('restaurant.orderSent'), t('restaurant.orderSentDesc'));
			void poll();
		} catch (error) {
			toast.error(t('restaurant.orderFailed'), error instanceof Error ? error.message : undefined);
		} finally {
			submitting = false;
		}
	}

	async function callStaff(type: 'call_waiter' | 'request_bill') {
		if (!params || submitting || tablePaid) return;
		submitting = true;
		try {
			await submitGuestRequest({
				merchantPubkey: params.merchantPubkey,
				tableId: params.tableId,
				tableName: params.tableName || params.tableId,
				branchId: params.branchId,
				sessionId: params.sessionId,
				sessionToken: params.sessionToken,
				guestName,
				requestType: type,
				items: []
			});
			toast.success(
				type === 'call_waiter' ? t('restaurant.waiterCalled') : t('restaurant.billRequested')
			);
			void poll();
		} finally {
			submitting = false;
		}
	}

	// ── Status polling ──
	async function poll() {
		const current = params;
		if (!current) return;
		const events = await fetchEvents({
			kinds: [GUEST_REQUEST_KIND],
			'#t': [current.tableId],
			since: Math.floor(Date.now() / 1000) - 60 * 60 * 12,
			limit: 250
		});
		const ids = new Set(myRequests.map((request) => request.id));
		const next = { ...relayStatuses };
		let paid = tablePaid;
		for (const event of events) {
			let payload: Partial<RelayStatus> & { id?: string; status?: string };
			try {
				payload = JSON.parse(event.content);
			} catch {
				continue;
			}
			if (!payload?.id || !payload.status) continue;
			if (payload.status === 'paid' || String(payload.id).startsWith('settled:')) {
				paid = true;
				continue;
			}
			if (!ids.has(payload.id)) continue;
			next[payload.id] = {
				status: payload.status as GuestRequestStatus,
				orderId: payload.orderId,
				rejectReason: payload.rejectReason,
				billSummary: payload.billSummary
			};
		}
		relayStatuses = next;
		tablePaid = paid;
	}

	function storageKey(): string {
		if (!params) return '';
		return `bnos-os:guest:${params.merchantPubkey}:${params.tableId}:${
			params.sessionId ?? params.sessionToken ?? 'static'
		}`;
	}

	onMount(() => {
		glo.hydrate(RESTAURANT_TYPE.guestRequest);
		try {
			const stored = localStorage.getItem('bnos-os:guest:name');
			if (stored) guestName = stored;
		} catch {
			/* ignore */
		}
		try {
			const raw = sessionStorage.getItem(storageKey());
			if (raw) cart = JSON.parse(raw) as CartLine[];
		} catch {
			/* ignore */
		}
		restored = true;

		void (async () => {
			const current = params;
			loadingMenu = true;
			const local = loadLocalMenu();
			if (local.products.length) {
				menuSource = 'local';
				loadingMenu = false;
			}
			if (current) {
				const [relay, name] = await Promise.all([
					loadRelayMenu({
						merchantPubkey: current.merchantPubkey,
						branchId: current.branchId
					}).catch(() => ({ categories: [], products: [] })),
					loadMerchantName(current.merchantPubkey).catch(() => undefined)
				]);
				if (relay.products.length) {
					relayMenu = relay;
					menuSource = 'relay';
				}
				if (name) merchantName = name;
			}
			loadingMenu = false;
			void poll();
		})();

		timer = setInterval(() => {
			tick++;
			void poll();
		}, 15_000);
	});
	onDestroy(() => clearInterval(timer));

	$effect(() => {
		if (!restored) return;
		const key = storageKey();
		if (!key) return;
		try {
			sessionStorage.setItem(key, JSON.stringify(cart));
		} catch {
			/* ignore */
		}
	});

	$effect(() => {
		if (!restored) return;
		try {
			localStorage.setItem('bnos-os:guest:name', guestName);
		} catch {
			/* ignore */
		}
	});
</script>

<svelte:head>
	<title>{merchantName || t('restaurant.menu')} · {t('restaurant.table')} {tableLabel}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

{#if !params}
	<div class="grid min-h-screen place-items-center p-6">
		<EmptyState
			icon="lucide:qr-code"
			title={t('restaurant.invalidQr')}
			description={t('restaurant.invalidQrDesc')}
		/>
	</div>
{:else}
	<div class="min-h-screen bg-(--ui-bg) pb-28">
		<!-- Header -->
		<header
			class="sticky top-0 z-20 border-b border-(--ui-border-muted) bg-(--glass-bg) backdrop-blur-xl"
		>
			<div class="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
				<div
					class="grid size-10 shrink-0 place-items-center rounded-xl bg-primary-500/10 text-primary-600 dark:text-primary-400"
				>
					<Icon name="lucide:utensils" class="size-5" />
				</div>
				<div class="min-w-0 flex-1">
					<div class="truncate font-display text-[15px] font-bold">
						{merchantName || t('restaurant.menu')}
					</div>
					<div class="text-[11px] text-(--ui-text-muted)">
						{t('restaurant.table')}
						{tableLabel} · {t('restaurant.tableOrdering')}
					</div>
				</div>
				<Badge color={menuSource === 'none' && !loadingMenu ? 'warning' : 'success'}>
					<Icon name="lucide:qr-code" class="size-3" />
					{t('restaurant.menu')}
				</Badge>
			</div>
		</header>

		<main class="mx-auto max-w-3xl space-y-5 px-4 py-4">
			{#if tablePaid}
				<div
					class="flex items-center gap-2 rounded-xl border border-(--tone-success-text)/30 bg-(--tone-success-bg) px-3 py-2.5 text-[12px] font-semibold text-(--tone-success-text)"
				>
					<Icon name="lucide:circle-check" class="size-4" />
					{t('restaurant.tablePaid')}
				</div>
			{/if}

			<!-- Search + categories -->
			<div class="space-y-3">
				<Input
					bind:value={search}
					icon="lucide:search"
					placeholder={t('restaurant.searchMenu')}
					aria-label={t('restaurant.searchMenu')}
				/>
				{#if categoryOptions.length > 1}
					<FilterChips
						bind:value={activeCategory}
						options={categoryOptions}
						label={t('restaurant.menu')}
					/>
				{/if}
			</div>

			{#if loadingMenu && menu.products.length === 0}
				<div
					class="flex items-center justify-center gap-2 py-16 text-[12.5px] text-(--ui-text-muted)"
				>
					<span
						class="size-4 animate-spin rounded-full border-2 border-(--ui-border) border-t-primary-500"
					></span>
					{t('restaurant.loadingMenu')}
				</div>
			{:else if menu.products.length === 0}
				<EmptyState
					icon="lucide:book-open"
					title={t('restaurant.menuEmpty')}
					description={t('restaurant.menuEmptyDesc')}
				/>
			{:else if filteredProducts.length === 0}
				<EmptyState
					icon="lucide:search"
					title={t('restaurant.noResults')}
					description={t('restaurant.noResultsDesc')}
				/>
			{:else}
				{#each sections as section (section.id)}
					<section class="space-y-2">
						<h2
							class="px-1 text-[11px] font-extrabold tracking-widest text-(--ui-text-dimmed) uppercase"
						>
							{section.name}
						</h2>
						<div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
							{#each section.items as product (product.id)}
								<button
									type="button"
									class="focus-ring flex items-center gap-3 rounded-xl border border-(--ui-border) bg-(--ui-bg-elevated) p-2.5 text-left transition-colors hover:border-(--ui-border-accented) hover:bg-(--interactive-hover-bg)"
									onclick={() => openItem(product)}
								>
									{#if product.image}
										<img
											src={product.image}
											alt={product.name}
											loading="lazy"
											class="size-16 shrink-0 rounded-lg object-cover"
										/>
									{:else}
										<div
											class="grid size-16 shrink-0 place-items-center rounded-lg bg-(--ui-bg-muted) text-(--ui-text-dimmed)"
										>
											<Icon name="lucide:utensils" class="size-5" />
										</div>
									{/if}
									<div class="min-w-0 flex-1">
										<div class="truncate text-[13.5px] font-bold">{product.name}</div>
										{#if product.description}
											<div class="line-clamp-2 text-[11px] text-(--ui-text-muted)">
												{product.description}
											</div>
										{/if}
										<div class="mt-1 flex items-center gap-2">
											<span class="text-[12.5px] font-bold text-primary-600 dark:text-primary-400"
												>{formatMoney(product.price, product.currency)}</span
											>
											{#if product.prepTime}
												<span class="text-[10px] text-(--ui-text-dimmed)"
													>· {product.prepTime}m</span
												>
											{/if}
										</div>
									</div>
									<span
										class="grid size-8 shrink-0 place-items-center rounded-lg bg-primary-500/10 text-primary-600 dark:text-primary-400"
									>
										<Icon name="lucide:plus" class="size-4" />
									</span>
								</button>
							{/each}
						</div>
					</section>
				{/each}
			{/if}

			<!-- Your orders -->
			{#if myRequests.length > 0}
				<section class="space-y-2 border-t border-(--ui-border-muted) pt-4">
					<div class="flex items-center justify-between px-1">
						<h2
							class="text-[11px] font-extrabold tracking-widest text-(--ui-text-dimmed) uppercase"
						>
							{t('restaurant.yourOrders')}
						</h2>
						{#if acceptedTotal > 0}
							<span class="text-[11.5px] font-semibold text-(--ui-text-muted)">
								{t('restaurant.billTotal')}:
								<span class="text-(--ui-text)">{formatMoney(acceptedTotal, currency)}</span>
							</span>
						{/if}
					</div>
					<ul class="space-y-2">
						{#each myRequests as request (request.id)}
							{@const status = requestStatus(request)}
							<li class="rounded-xl border border-(--ui-border) bg-(--ui-bg-elevated) p-3">
								<div class="flex flex-wrap items-center gap-2">
									<Icon
										name={request.requestType === 'order'
											? 'lucide:receipt-text'
											: request.requestType === 'call_waiter'
												? 'lucide:bell'
												: 'lucide:hand-coins'}
										class="size-4 text-primary-500"
									/>
									<span class="text-[12.5px] font-bold">
										{request.requestType === 'order'
											? t('restaurant.guestOrder')
											: request.requestType === 'call_waiter'
												? t('restaurant.callWaiter')
												: t('restaurant.requestBill')}
									</span>
									<span class="text-[10.5px] text-(--ui-text-dimmed)"
										>· {relativeTime(request.createdAt)}</span
									>
									<Badge color={statusColor(status)}>{statusLabel(status)}</Badge>
									{#if request.requestType === 'order' && request.items.length > 0}
										<span class="ml-auto text-[12px] font-semibold tabular-nums"
											>{formatMoney(requestTotal(request), currency)}</span
										>
									{/if}
								</div>

								{#if request.requestType === 'order' && request.items.length > 0}
									<ul class="mt-2 space-y-0.5 border-t border-(--ui-border-muted) pt-2">
										{#each request.items as item, index (`${request.id}-${index}`)}
											<li class="flex items-baseline gap-2 text-[11.5px]">
												<span class="font-bold tabular-nums">×{item.quantity}</span>
												<span class="flex-1"
													>{item.productName}{item.variantName
														? ` (${item.variantName})`
														: ''}</span
												>
												<span class="text-(--ui-text-muted)"
													>{formatMoney(item.unitPrice * item.quantity, currency)}</span
												>
											</li>
											{#if item.notes || item.modifiers?.length}
												<li class="ml-4 text-[10.5px] text-(--ui-text-dimmed)">
													{[...(item.modifiers ?? []).map((modifier) => modifier.name), item.notes]
														.filter(Boolean)
														.join(' · ')}
												</li>
											{/if}
										{/each}
									</ul>
								{/if}

								{#if status === 'rejected'}
									<p class="mt-1.5 text-[11px] text-(--tone-error-text)">
										{relayStatuses[request.id]?.rejectReason ?? request.rejectReason ?? ''}
									</p>
								{/if}
							</li>
						{/each}
					</ul>

					{#if serverBill && serverBill.items.length > 0}
						<div class="rounded-xl border border-(--ui-border) bg-(--ui-bg-muted) p-3">
							<div class="flex items-center justify-between text-[12px] font-bold">
								<span>{t('restaurant.yourBill')}</span>
								<span>{formatMoney(serverBill.total, serverBill.currency || currency)}</span>
							</div>
							<ul class="mt-2 space-y-0.5 border-t border-(--ui-border-muted) pt-2">
								{#each serverBill.items as line (line.name)}
									<li class="flex items-baseline gap-2 text-[11px]">
										<span class="font-bold tabular-nums">×{line.quantity}</span>
										<span class="flex-1">{line.name}</span>
										<span class="text-(--ui-text-muted)"
											>{formatMoney(line.lineTotal, serverBill.currency || currency)}</span
										>
									</li>
								{/each}
							</ul>
						</div>
					{/if}
				</section>
			{/if}

			<!-- Service actions -->
			<div class="grid grid-cols-2 gap-2 border-t border-(--ui-border-muted) pt-4">
				<Button
					variant="subtle"
					icon="lucide:bell"
					disabled={submitting || tablePaid}
					onclick={() => callStaff('call_waiter')}
				>
					{t('restaurant.callWaiter')}
				</Button>
				<Button
					variant="subtle"
					icon="lucide:receipt"
					disabled={submitting || tablePaid}
					onclick={() => callStaff('request_bill')}
				>
					{t('restaurant.requestBill')}
				</Button>
			</div>
		</main>

		<!-- Cart bar -->
		{#if cartCount > 0 && !tablePaid}
			<div
				class="fixed inset-x-0 bottom-0 z-30 border-t border-(--ui-border) bg-(--glass-bg) p-3 backdrop-blur-xl"
			>
				<button
					type="button"
					class="focus-ring mx-auto flex w-full max-w-3xl items-center justify-between rounded-xl bg-primary-500 px-4 py-3 text-white shadow-lg"
					onclick={() => (cartOpen = true)}
				>
					<span class="flex items-center gap-2 text-[13px] font-bold">
						<span class="grid size-6 place-items-center rounded-full bg-white/20 text-[11px]"
							>{cartCount}</span
						>
						{t('restaurant.viewOrder')}
					</span>
					<span class="text-[13.5px] font-bold tabular-nums">
						{formatMoney(cartTotal, currency)}
					</span>
				</button>
			</div>
		{/if}
	</div>

	<!-- Add item dialog -->
	<Dialog bind:open={itemOpen} title={activeItem?.name} size="md">
		{#if activeItem}
			<div class="space-y-4">
				{#if activeItem.description}
					<p class="text-[12px] text-(--ui-text-muted)">{activeItem.description}</p>
				{/if}

				{#if activeItem.variants && activeItem.variants.length > 0}
					<div>
						<div
							class="mb-1 text-[11px] font-bold tracking-wider text-(--ui-text-dimmed) uppercase"
						>
							{t('restaurant.chooseSize')}
						</div>
						<Select
							bind:value={itemVariantId}
							options={activeItem.variants.map((variant) => ({
								value: variant.id,
								label: `${variant.name} · ${formatMoney(variant.price, activeItem?.currency ?? currency)}`
							}))}
						/>
					</div>
				{/if}

				{#each modifierGroups as group (group.id)}
					<div>
						<div
							class="mb-1 flex items-center gap-2 text-[11px] font-bold tracking-wider text-(--ui-text-dimmed) uppercase"
						>
							{group.name}
							{#if group.required}
								<span
									class="rounded bg-(--tone-warning-bg) px-1 text-[9px] text-(--tone-warning-text)"
									>{t('restaurant.required')}</span
								>
							{/if}
						</div>
						<div class="flex flex-wrap gap-1.5">
							{#each group.modifiers as option (option.id)}
								<button
									type="button"
									aria-pressed={isSelected(group.id, option.id)}
									class="focus-ring inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-semibold transition-colors
										{isSelected(group.id, option.id)
										? 'border-primary-500/40 bg-primary-500/10 text-primary-700 dark:text-primary-300'
										: 'border-(--ui-border) text-(--ui-text-muted) hover:bg-(--ui-bg-accented)'}"
									onclick={() => toggleModifier(group, option.id)}
								>
									{option.name}
									{#if option.price > 0}
										<span class="text-[10px] opacity-70"
											>+{formatMoney(option.price, activeItem?.currency ?? currency)}</span
										>
									{/if}
								</button>
							{/each}
						</div>
					</div>
				{/each}

				<div>
					<label
						for="guest-item-notes"
						class="mb-1 block text-[11px] font-bold tracking-wider text-(--ui-text-dimmed) uppercase"
						>{t('restaurant.specialInstructions')}</label
					>
					<Input
						id="guest-item-notes"
						bind:value={itemNotes}
						placeholder={t('restaurant.notesPlaceholder')}
					/>
				</div>

				<div class="flex items-center justify-between">
					<div class="flex items-center gap-2">
						<button
							type="button"
							class="grid size-8 place-items-center rounded-lg border border-(--ui-border) hover:bg-(--ui-bg-accented)"
							aria-label={t('restaurant.decrease')}
							onclick={() => (itemQty = Math.max(1, itemQty - 1))}
						>
							<Icon name="lucide:minus" class="size-4" />
						</button>
						<span class="w-8 text-center text-[14px] font-bold tabular-nums">{itemQty}</span>
						<button
							type="button"
							class="grid size-8 place-items-center rounded-lg border border-(--ui-border) hover:bg-(--ui-bg-accented)"
							aria-label={t('restaurant.increase')}
							onclick={() => (itemQty = Math.min(99, itemQty + 1))}
						>
							<Icon name="lucide:plus" class="size-4" />
						</button>
					</div>
					<div class="text-[15px] font-bold tabular-nums">
						{formatMoney(itemUnitPrice * itemQty, activeItem?.currency ?? currency)}
					</div>
				</div>
			</div>
		{/if}
		{#snippet footer()}
			<Button variant="ghost" onclick={() => (itemOpen = false)}>{t('common.cancel')}</Button>
			<Button
				color="primary"
				icon="lucide:plus"
				onclick={addToCart}
				disabled={!modifierValid || !activeItem}
			>
				{t('restaurant.addToOrder')}
			</Button>
		{/snippet}
	</Dialog>

	<!-- Cart dialog -->
	<Dialog bind:open={cartOpen} title={t('restaurant.yourOrder')} size="md">
		<div class="space-y-3">
			{#if cart.length === 0}
				<p class="py-6 text-center text-[12px] text-(--ui-text-muted)">
					{t('restaurant.cartEmpty')}
				</p>
			{:else}
				<ul class="space-y-2">
					{#each cart as line (line.key)}
						<li
							class="flex items-start gap-2 rounded-lg border border-(--ui-border) bg-(--ui-bg-muted) p-2.5"
						>
							{#if line.image}
								<img
									src={line.image}
									alt={line.productName}
									class="size-12 shrink-0 rounded-lg object-cover"
								/>
							{/if}
							<div class="min-w-0 flex-1">
								<div class="text-[12.5px] font-bold">{line.productName}</div>
								{#if line.variantName || line.modifiers?.length || line.notes}
									<div class="text-[10.5px] text-(--ui-text-muted)">
										{[
											line.variantName,
											...(line.modifiers ?? []).map((modifier) => modifier.name),
											line.notes
										]
											.filter(Boolean)
											.join(' · ')}
									</div>
								{/if}
								<div class="mt-1 text-[11px] font-semibold text-primary-600 dark:text-primary-400">
									{formatMoney(line.unitPrice * line.quantity, line.currency || currency)}
								</div>
							</div>
							<div class="flex shrink-0 items-center gap-1">
								<button
									type="button"
									class="grid size-7 place-items-center rounded-md border border-(--ui-border) hover:bg-(--ui-bg-accented)"
									aria-label={t('restaurant.decrease')}
									onclick={() => changeQuantity(line.key, -1)}
								>
									<Icon name="lucide:minus" class="size-3.5" />
								</button>
								<span class="w-6 text-center text-[12px] font-bold tabular-nums"
									>{line.quantity}</span
								>
								<button
									type="button"
									class="grid size-7 place-items-center rounded-md border border-(--ui-border) hover:bg-(--ui-bg-accented)"
									aria-label={t('restaurant.increase')}
									onclick={() => changeQuantity(line.key, 1)}
								>
									<Icon name="lucide:plus" class="size-3.5" />
								</button>
								<button
									type="button"
									class="grid size-7 place-items-center rounded-md text-(--tone-error-text) hover:bg-(--tone-error-bg)"
									aria-label={t('common.remove')}
									onclick={() => removeLine(line.key)}
								>
									<Icon name="lucide:trash-2" class="size-3.5" />
								</button>
							</div>
						</li>
					{/each}
				</ul>

				<div>
					<label
						for="guest-name"
						class="mb-1 block text-[11px] font-bold tracking-wider text-(--ui-text-dimmed) uppercase"
						>{t('restaurant.yourName')}</label
					>
					<Input id="guest-name" bind:value={guestName} placeholder={t('restaurant.yourName')} />
				</div>
				<div>
					<label
						for="guest-notes"
						class="mb-1 block text-[11px] font-bold tracking-wider text-(--ui-text-dimmed) uppercase"
						>{t('restaurant.orderNotes')}</label
					>
					<Input
						id="guest-notes"
						bind:value={orderNotes}
						placeholder={t('restaurant.notesPlaceholder')}
					/>
				</div>
				<div class="flex items-center justify-between border-t border-(--ui-border-muted) pt-3">
					<span class="text-[12px] font-semibold text-(--ui-text-muted)"
						>{t('restaurant.total')}</span
					>
					<span class="text-[15px] font-bold tabular-nums">{formatMoney(cartTotal, currency)}</span>
				</div>
			{/if}
		</div>
		{#snippet footer()}
			<Button variant="ghost" onclick={() => (cartOpen = false)}>{t('common.close')}</Button>
			<Button
				color="primary"
				icon="lucide:send"
				onclick={submitOrder}
				disabled={submitting || cart.length === 0 || tablePaid}
			>
				{t('restaurant.sendOrder')}
			</Button>
		{/snippet}
	</Dialog>
{/if}
