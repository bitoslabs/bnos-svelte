<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { t } from '$lib/i18n/i18n.svelte';
	import Icon from '$lib/components/ui/Icon.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import FilterChips from '$lib/components/ui/FilterChips.svelte';
	import { glo } from '$nostr/store.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import type { GloOrder, GloOrderLine } from '@bitos/bnos-core/glo';

	type TicketStatus = 'new' | 'preparing' | 'ready' | 'served';
	type Priority = 'normal' | 'rush' | 'vip';

	interface Ticket {
		id: string;
		orderId: string;
		orderNumber: string;
		tableId?: string;
		items: { name: string; quantity: number; notes?: string }[];
		status: TicketStatus;
		priority: Priority;
		createdAt: string;
		orderType?: string;
	}

	const COLUMNS: { status: TicketStatus; labelKey: string; color: string; dotColor: string }[] = [
		{
			status: 'new',
			labelKey: 'common.new',
			color: 'border-t-amber-400',
			dotColor: 'bg-amber-400'
		},
		{
			status: 'preparing',
			labelKey: 'status.preparing',
			color: 'border-t-blue-400',
			dotColor: 'bg-blue-400'
		},
		{
			status: 'ready',
			labelKey: 'status.ready',
			color: 'border-t-emerald-400',
			dotColor: 'bg-emerald-400'
		},
		{
			status: 'served',
			labelKey: 'status.served',
			color: 'border-t-gray-400',
			dotColor: 'bg-gray-400'
		}
	];

	let tick = $state(0);
	let timer: ReturnType<typeof setInterval>;

	onMount(() => {
		glo.hydrate('commerce.order');
		timer = setInterval(() => tick++, 30_000); // refresh elapsed times
	});
	onDestroy(() => clearInterval(timer));

	function buildTickets(): Ticket[] {
		const orders = glo.all<GloOrder, 'commerce.order'>('commerce.order');
		const tickets: Ticket[] = [];
		for (const o of orders) {
			const status = (o.data.status ?? 'pending') as string;
			if (!['pending', 'confirmed', 'preparing', 'ready', 'served'].includes(status)) continue;
			const lines = o.data.lines ?? [];
			if (lines.length === 0) continue;

			let ticketStatus: TicketStatus;
			if (status === 'pending' || status === 'confirmed') ticketStatus = 'new';
			else if (status === 'preparing') ticketStatus = 'preparing';
			else if (status === 'ready') ticketStatus = 'ready';
			else if (status === 'served') ticketStatus = 'served';
			else continue;

			const tags = (o.data as { tags?: string[] }).tags ?? [];
			const restaurant = (o.data as { restaurant?: { priority?: string } }).restaurant;
			const priority: Priority =
				restaurant?.priority === 'rush' || tags.includes('rush')
					? 'rush'
					: restaurant?.priority === 'vip' || tags.includes('vip')
						? 'vip'
						: 'normal';

			tickets.push({
				id: o.id,
				orderId: o.id,
				orderNumber: String(o.data.number ?? o.id.slice(0, 6)),
				tableId: (o.data as { tableId?: string }).tableId,
				items: lines.map((l: GloOrderLine) => ({
					name: l.name ?? 'Item',
					quantity: l.quantity,
					notes: l.notes
				})),
				status: ticketStatus,
				priority,
				createdAt: o.data.occurredAt ?? new Date().toISOString(),
				orderType:
					(o.data as { type?: string }).type ??
					(o.data as { fulfillmentType?: string }).fulfillmentType
			});
		}
		return tickets.sort(
			(a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
		);
	}

	const tickets = $derived.by(() => {
		// `tick` is read so tickets (and their elapsed times) rebuild each interval.
		void tick;
		return buildTickets();
	});

	const stats = $derived.by(() => {
		const counts = { new: 0, preparing: 0, ready: 0, served: 0 };
		for (const ticket of tickets) counts[ticket.status]++;
		return counts;
	});

	let typeFilter = $state('all');
	const typeOptions = $derived.by(() => {
		const count = (type: string) => tickets.filter((ticket) => ticket.orderType === type).length;
		return [
			{ value: 'all', label: t('common.all'), count: tickets.length },
			{
				value: 'dine_in',
				label: t('restaurant.dineIn'),
				count: count('dine_in'),
				dot: 'bg-blue-500'
			},
			{
				value: 'takeaway',
				label: t('restaurant.takeaway'),
				count: count('takeaway'),
				dot: 'bg-orange-500'
			},
			{
				value: 'delivery',
				label: t('restaurant.delivery'),
				count: count('delivery'),
				dot: 'bg-purple-500'
			}
		];
	});
	const visibleTickets = $derived(
		typeFilter === 'all' ? tickets : tickets.filter((ticket) => ticket.orderType === typeFilter)
	);

	async function setPriority(ticket: Ticket, priority: Priority) {
		const order = glo.get('commerce.order', ticket.orderId);
		if (!order) return;
		const data = order.data as Record<string, unknown> & { tags?: string[] };
		const tags = (data.tags ?? []).filter((tag) => tag !== 'rush' && tag !== 'vip');
		if (priority !== 'normal') tags.push(priority);
		const restaurant = {
			...((data.restaurant as Record<string, unknown> | undefined) ?? {}),
			priority
		};
		await glo.upsert('commerce.order', { ...data, tags, restaurant }, { id: order.id });
		toast.success(`#${ticket.orderNumber} · ${priority}`);
	}

	const emptyTicketsLabel = $derived(t('restaurant.nothingToFulfill'));

	function elapsedMin(iso: string): number {
		const t = new Date(iso).getTime();
		if (!Number.isFinite(t)) return 0;
		return Math.floor((Date.now() - t) / 60_000);
	}

	function timerColor(iso: string): string {
		const m = elapsedMin(iso);
		if (m > 20) return 'text-red-500 dark:text-red-400';
		if (m > 10) return 'text-amber-500 dark:text-amber-400';
		return 'text-emerald-500 dark:text-emerald-400';
	}

	const NEXT: Record<TicketStatus, TicketStatus | null> = {
		new: 'preparing',
		preparing: 'ready',
		ready: 'served',
		served: null
	};

	async function advance(ticket: Ticket) {
		const next = NEXT[ticket.status];
		if (!next) return;
		const order = glo.get('commerce.order', ticket.orderId);
		if (!order) {
			toast.warning('Order not found locally');
			return;
		}
		const statusMap: Record<TicketStatus, string> = {
			new: 'preparing',
			preparing: 'ready',
			ready: 'served',
			served: 'served'
		};
		await glo.upsert(
			'commerce.order',
			{ ...(order.data as Record<string, unknown>), status: statusMap[next] },
			{ id: order.id }
		);
		toast.success(`#${ticket.orderNumber} → ${next}`);
	}

	function playBeep() {
		try {
			const ctx = new (
				window.AudioContext ||
				(window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
			)();
			const osc = ctx.createOscillator();
			const gain = ctx.createGain();
			osc.connect(gain);
			gain.connect(ctx.destination);
			osc.frequency.value = 880;
			osc.type = 'sine';
			gain.gain.setValueAtTime(0.15, ctx.currentTime);
			gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
			osc.start();
			osc.stop(ctx.currentTime + 0.4);
		} catch {
			/* noop */
		}
	}

	// Beep when new ticket arrives
	let prevNewCount = $state(0);
	$effect(() => {
		const count = stats.new;
		if (count > prevNewCount && prevNewCount !== 0) {
			playBeep();
		}
		prevNewCount = count;
	});

	const orderTypeBadge = (t?: string) =>
		t === 'dine_in'
			? 'bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300'
			: t === 'takeaway'
				? 'bg-orange-100 dark:bg-orange-900/30 text-orange-700 dark:text-orange-300'
				: t === 'delivery'
					? 'bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300'
					: 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400';
</script>

<svelte:head><title>{t('common.appName')} · {t('nav.kitchen')}</title></svelte:head>

<div class="flex h-full flex-col space-y-3">
	<!-- Header -->
	<div class="flex items-center justify-between">
		<div>
			<h1 class="font-display text-xl font-bold tracking-tight">
				{t('restaurant.kitchenDisplay')}
			</h1>
			<p class="text-[12.5px] text-(--ui-text-muted)">{t('restaurant.kitchenDisplayDesc')}</p>
		</div>
		<div class="flex items-center gap-3 text-[10px] text-(--ui-text-dimmed)">
			<span class="flex items-center gap-1"
				><span class="size-2 rounded-full bg-emerald-400"></span> &lt;10min</span
			>
			<span class="flex items-center gap-1"
				><span class="size-2 rounded-full bg-amber-400"></span> 10–20min</span
			>
			<span class="flex items-center gap-1"
				><span class="size-2 rounded-full bg-red-400"></span> &gt;20min</span
			>
		</div>
	</div>

	<FilterChips bind:value={typeFilter} options={typeOptions} label={t('restaurant.orderType')} />

	{#if tickets.length === 0}
		<EmptyState
			icon="lucide:chef-hat"
			title={t('restaurant.noActiveTickets')}
			description={t('restaurant.kitchenDesc')}
		/>
	{:else}
		<!-- Kanban board -->
		<div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
			{#each COLUMNS as col (col.status)}
				{@const list = visibleTickets.filter((t) => t.status === col.status)}
				<div class="flex flex-col rounded-xl border border-(--ui-border) bg-(--ui-bg-muted)">
					<!-- Column header -->
					<div
						class="flex items-center justify-between rounded-t-xl border-t-4 {col.color} px-3 py-2.5"
					>
						<div class="flex items-center gap-2">
							<span class="size-2 rounded-full {col.dotColor}"></span>
							<span class="text-[13px] font-bold">{t(col.labelKey)}</span>
						</div>
						<span
							class="rounded-md bg-(--ui-bg-accented) px-1.5 py-0.5 text-[11px] font-bold tabular-nums"
							>{list.length}</span
						>
					</div>

					<!-- Column body -->
					<div class="flex-1 space-y-2 overflow-y-auto p-2" style="max-height: 70vh;">
						{#each list as t (t.id)}
							<div
								class="rounded-lg border bg-(--ui-bg-elevated) p-3 transition-all hover:shadow-md
								{t.priority === 'rush' ? 'ring-2 ring-red-500' : ''}
								{t.priority === 'vip' ? 'ring-2 ring-amber-500' : ''}"
							>
								<!-- Ticket header -->
								<div class="mb-2 flex items-center justify-between">
									<div class="flex flex-wrap items-center gap-1.5">
										<span class="text-[12px] font-bold">#{t.orderNumber}</span>
										{#if t.orderType}
											<span
												class="rounded-full px-1.5 py-0.5 text-[9px] font-bold {orderTypeBadge(
													t.orderType
												)}"
											>
												{t.orderType === 'dine_in'
													? 'Dine In'
													: t.orderType === 'takeaway'
														? 'Takeaway'
														: t.orderType}
											</span>
										{/if}
										{#if t.tableId}
											<span
												class="rounded bg-blue-100 px-1.5 py-0.5 text-[9px] font-bold text-blue-700 dark:bg-blue-900/30 dark:text-blue-400"
											>
												T:{t.tableId}
											</span>
										{/if}
										{#if t.priority === 'rush'}
											<span
												class="animate-pulse rounded bg-red-100 px-1.5 py-0.5 text-[9px] font-bold text-red-700 dark:bg-red-900/30 dark:text-red-400"
												>RUSH</span
											>
										{/if}
										{#if t.priority === 'vip'}
											<span
												class="rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold text-amber-700 dark:bg-amber-900/30 dark:text-amber-400"
												>VIP</span
											>
										{/if}
									</div>
									<span class="font-mono text-[10px] tabular-nums {timerColor(t.createdAt)}">
										{elapsedMin(t.createdAt)}m
									</span>
								</div>

								<!-- Items -->
								<ul class="space-y-1">
									{#each t.items as item (item.name + item.quantity)}
										<li class="flex items-baseline gap-1.5 text-[12px]">
											<span class="font-bold tabular-nums">×{item.quantity}</span>
											<span class="flex-1">{item.name}</span>
										</li>
										{#if item.notes}
											<li class="ml-5 text-[11px] text-(--ui-text-muted) italic">
												"{item.notes}"
											</li>
										{/if}
									{/each}
								</ul>

								<div class="mt-2 flex items-center gap-1">
									<button
										type="button"
										aria-pressed={t.priority === 'rush'}
										class="rounded-md px-1.5 py-0.5 text-[9.5px] font-bold transition-colors
											{t.priority === 'rush'
											? 'bg-red-500 text-white'
											: 'bg-(--ui-bg-accented) text-(--ui-text-muted) hover:text-(--ui-text)'}"
										onclick={() => setPriority(t, t.priority === 'rush' ? 'normal' : 'rush')}
									>
										RUSH
									</button>
									<button
										type="button"
										aria-pressed={t.priority === 'vip'}
										class="rounded-md px-1.5 py-0.5 text-[9.5px] font-bold transition-colors
											{t.priority === 'vip'
											? 'bg-amber-500 text-white'
											: 'bg-(--ui-bg-accented) text-(--ui-text-muted) hover:text-(--ui-text)'}"
										onclick={() => setPriority(t, t.priority === 'vip' ? 'normal' : 'vip')}
									>
										VIP
									</button>
								</div>

								<!-- Action -->
								{#if NEXT[t.status]}
									<button
										type="button"
										class="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary-500/10 px-3 py-1.5 text-[12px] font-bold text-primary-700 transition-colors hover:bg-primary-500/20 dark:text-primary-300"
										onclick={() => advance(t)}
									>
										<Icon name="lucide:arrow-right" class="size-3.5" />
										{NEXT[t.status]!}
									</button>
								{/if}
							</div>
						{:else}
							<div class="py-6 text-center text-[12px] text-(--ui-text-dimmed)">
								{emptyTicketsLabel}
							</div>
						{/each}
					</div>
				</div>
			{/each}
		</div>
	{/if}
</div>
