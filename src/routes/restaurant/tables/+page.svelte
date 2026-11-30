<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { resolve } from '$app/paths';
	import { t } from '$lib/i18n/i18n.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import Select from '$lib/components/ui/Select.svelte';
	import Dialog from '$lib/components/ui/Dialog.svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import Icon from '$lib/components/ui/Icon.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import FilterChips from '$lib/components/ui/FilterChips.svelte';
	import Switch from '$lib/components/ui/Switch.svelte';
	import TableQrModal from '$lib/components/restaurant/TableQrModal.svelte';
	import GuestRequestsModal from '$lib/components/restaurant/GuestRequestsModal.svelte';
	import { dataSync } from '$nostr/sync.svelte';
	import { tenant } from '$nostr/tenant.svelte';
	import { session } from '$nostr/session.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { confirm } from '$lib/stores/confirm.svelte';
	import { formatMoney, relativeTime } from '$lib/utils/format';
	import {
		RESTAURANT_TYPE,
		TABLE_STATUSES,
		isTableActive,
		type TableStatus
	} from '$lib/restaurant/types';
	import { createTableSessionToken } from '$lib/restaurant/table-qr';
	import {
		acceptGuestRequest,
		activeSessionForTable,
		closeTableSession,
		deleteTable,
		getGuestRequests,
		getPendingGuestRequests,
		getTable,
		getTables,
		migrateLegacyTables,
		openTableSession,
		pendingRequestCountForTable,
		saveTable,
		setTableStatus,
		syncGuestRequests,
		tableBillSummary
	} from '$lib/restaurant/store';

	const STATUS_META: Record<
		TableStatus,
		{
			labelKey: string;
			dot: string;
			card: string;
			badge: 'neutral' | 'success' | 'info' | 'warning' | 'primary' | 'error';
		}
	> = {
		available: {
			labelKey: 'restaurant.available',
			dot: 'bg-emerald-500',
			card: 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/30 dark:bg-emerald-950/20',
			badge: 'success'
		},
		seated: {
			labelKey: 'restaurant.seated',
			dot: 'bg-blue-500',
			card: 'border-blue-200 bg-blue-50/70 dark:border-blue-900/30 dark:bg-blue-950/20',
			badge: 'info'
		},
		ordering: {
			labelKey: 'restaurant.ordering',
			dot: 'bg-indigo-500',
			card: 'border-indigo-200 bg-indigo-50/70 dark:border-indigo-900/30 dark:bg-indigo-950/20',
			badge: 'primary'
		},
		waiting_food: {
			labelKey: 'restaurant.waitingFood',
			dot: 'bg-violet-500',
			card: 'border-violet-200 bg-violet-50/70 dark:border-violet-900/30 dark:bg-violet-950/20',
			badge: 'primary'
		},
		eating: {
			labelKey: 'restaurant.eating',
			dot: 'bg-teal-500',
			card: 'border-teal-200 bg-teal-50/70 dark:border-teal-900/30 dark:bg-teal-950/20',
			badge: 'success'
		},
		needs_bill: {
			labelKey: 'restaurant.needsBill',
			dot: 'bg-red-500',
			card: 'border-red-200 bg-red-50/70 dark:border-red-900/30 dark:bg-red-950/20',
			badge: 'error'
		},
		dirty: {
			labelKey: 'restaurant.dirty',
			dot: 'bg-slate-500',
			card: 'border-slate-200 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-900/30',
			badge: 'neutral'
		},
		reserved: {
			labelKey: 'restaurant.reserved',
			dot: 'bg-amber-500',
			card: 'border-amber-200 bg-amber-50/70 dark:border-amber-900/30 dark:bg-amber-950/20',
			badge: 'warning'
		},
		blocked: {
			labelKey: 'restaurant.blocked',
			dot: 'bg-zinc-600',
			card: 'border-zinc-300 bg-zinc-100/70 dark:border-zinc-800 dark:bg-zinc-900/40',
			badge: 'neutral'
		}
	};

	let tick = $state(0);
	let timer: ReturnType<typeof setInterval> | undefined;

	onMount(() => {
		dataSync.pageSync(
			[
				RESTAURANT_TYPE.table,
				RESTAURANT_TYPE.session,
				RESTAURANT_TYPE.guestRequest,
				'commerce.order'
			],
			{ scope: 'restaurant-tables' }
		);
		migrateLegacyTables();
		void syncGuestRequests();
		timer = setInterval(() => {
			tick++;
			void syncGuestRequests();
		}, 20_000);
	});
	onDestroy(() => clearInterval(timer));

	// ── State ──
	let filterStatus = $state<string>('all');
	let filterArea = $state<string>('all');

	let dialogOpen = $state(false);
	let editMode = $state(false);
	let editId = $state('');
	let formName = $state('');
	let formSeats = $state(4);
	let formArea = $state('Main');
	let formStatus = $state<TableStatus>('available');
	let formQr = $state(false);
	let saving = $state(false);

	let selectedId = $state<string | null>(null);
	let detailOpen = $state(false);
	let qrOpen = $state(false);
	let requestsOpen = $state(false);
	let qrTableId = $state<string | null>(null);

	const currency = $derived(tenant.state.currency);
	const merchantPubkey = $derived(session.pubkey ?? '');
	const branchId = $derived(tenant.state.locationId ?? '');

	// ── Derived ──
	const tables = $derived.by(() => {
		// `tick` refreshes elapsed times and re-reads cross-terminal updates.
		void tick;
		return getTables();
	});

	const selected = $derived(tables.find((table) => table.id === selectedId) ?? null);
	const selectedSession = $derived(selected ? activeSessionForTable(selected) : undefined);
	const selectedBill = $derived(selected ? tableBillSummary(selected) : null);
	const selectedRequests = $derived(
		selected
			? getPendingGuestRequests().filter(
					(request) => request.tableId === selected.id || request.tableName === selected.name
				)
			: []
	);

	const requests = $derived.by(() => {
		void tick;
		return getGuestRequests();
	});
	const pendingCount = $derived(requests.filter((request) => request.status === 'pending').length);

	const areas = $derived([...new Set(tables.map((table) => table.area || 'Main'))].sort());

	const stats = $derived.by(() => {
		const counts = {
			total: tables.length,
			available: 0,
			active: 0,
			needsBill: 0,
			reserved: 0
		};
		for (const table of tables) {
			if (table.status === 'available') counts.available++;
			if (isTableActive(table.status)) counts.active++;
			if (table.status === 'needs_bill') counts.needsBill++;
			if (table.status === 'reserved') counts.reserved++;
		}
		return counts;
	});

	const filterChipOptions = $derived([
		{ value: 'all', label: t('common.all'), count: stats.total },
		{ value: 'in_use', label: t('restaurant.inUse'), count: stats.active, dot: 'bg-blue-500' },
		{
			value: 'available',
			label: t('restaurant.available'),
			count: stats.available,
			dot: 'bg-emerald-500'
		},
		{
			value: 'needs_bill',
			label: t('restaurant.needsBill'),
			count: stats.needsBill,
			dot: 'bg-red-500'
		},
		{
			value: 'reserved',
			label: t('restaurant.reserved'),
			count: stats.reserved,
			dot: 'bg-amber-500'
		}
	]);

	const filteredTables = $derived(
		tables.filter((table) => {
			const matchesStatus =
				filterStatus === 'all'
					? true
					: filterStatus === 'in_use'
						? isTableActive(table.status)
						: table.status === filterStatus;
			const matchesArea = filterArea === 'all' || table.area === filterArea;
			return matchesStatus && matchesArea;
		})
	);

	const areaList = $derived.by(() => {
		const groups: Record<string, typeof filteredTables> = {};
		for (const table of filteredTables) {
			const area = table.area || 'Main';
			(groups[area] ??= []).push(table);
		}
		return Object.entries(groups).sort(([a], [b]) => a.localeCompare(b));
	});

	const statusOptions = $derived(
		TABLE_STATUSES.map((status) => ({ value: status, label: t(STATUS_META[status].labelKey) }))
	);

	const qrTable = $derived(getTable(qrTableId) ?? null);

	function statusLabel(status: TableStatus): string {
		return t(STATUS_META[status].labelKey);
	}

	function posHref(tableId: string): string {
		return `${resolve('/pos')}?table=${encodeURIComponent(tableId)}`;
	}

	function elapsed(iso?: string): string {
		if (!iso) return '';
		const minutes = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60_000));
		return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
	}

	// ── Table dialog ──
	function openAdd() {
		editMode = false;
		editId = '';
		formName = '';
		formSeats = 4;
		formArea = areas[0] ?? 'Main';
		formStatus = 'available';
		formQr = false;
		dialogOpen = true;
	}

	function openEdit(table: (typeof tables)[number]) {
		editMode = true;
		editId = table.id;
		formName = table.name;
		formSeats = table.seats;
		formArea = table.area;
		formStatus = table.status;
		formQr = Boolean(table.qrToken);
		dialogOpen = true;
		detailOpen = false;
		selectedId = null;
	}

	async function save() {
		if (!formName.trim()) {
			toast.error(t('restaurant.tableNameRequired'));
			return;
		}
		const existing = editId ? getTable(editId) : undefined;
		saving = true;
		try {
			await saveTable({
				id: editId || undefined,
				name: formName,
				seats: formSeats,
				area: formArea,
				status: formStatus,
				qrToken: formQr ? existing?.qrToken || createTableSessionToken() : ''
			});
			toast.success(editMode ? t('restaurant.tableUpdated') : t('restaurant.tableAdded'));
			dialogOpen = false;
		} finally {
			saving = false;
		}
	}

	async function remove(table: (typeof tables)[number]) {
		const ok = await confirm({
			title: t('restaurant.deleteTableTitle'),
			message: t('restaurant.deleteTableDesc', { name: table.name }),
			tone: 'danger',
			confirmText: t('common.delete')
		});
		if (!ok) return;
		deleteTable(table.id);
		detailOpen = false;
		selectedId = null;
		toast.info(t('restaurant.tableDeleted'));
	}

	async function updateStatus(table: (typeof tables)[number], status: TableStatus) {
		await setTableStatus(table.id, status);
		toast.success(`${table.name} · ${statusLabel(status)}`);
	}

	async function seat(table: (typeof tables)[number]) {
		await openTableSession({ tableId: table.id, guestCount: table.seats, status: 'open' });
		await setTableStatus(table.id, 'seated');
		toast.success(t('restaurant.tableSeated', { name: table.name }));
	}

	async function requestBill(table: (typeof tables)[number]) {
		await setTableStatus(table.id, 'needs_bill');
		toast.info(t('restaurant.billRequested'), table.name);
	}

	async function closeTable(table: (typeof tables)[number]) {
		const active = activeSessionForTable(table);
		const ok = await confirm({
			title: t('restaurant.closeTableTitle'),
			message: t('restaurant.closeTableDesc', { name: table.name }),
			tone: 'warning',
			confirmText: t('restaurant.closeTable')
		});
		if (!ok) return;
		if (active) await closeTableSession(active.id, { tableStatus: 'dirty' });
		else await setTableStatus(table.id, 'dirty');
		toast.info(t('restaurant.tableClosed'), table.name);
	}

	async function markAvailable(table: (typeof tables)[number]) {
		await setTableStatus(table.id, 'available');
		toast.success(t('restaurant.tableAvailable'), table.name);
	}

	function openQr(table: (typeof tables)[number]) {
		qrTableId = table.id;
		qrOpen = true;
	}

	async function accept(requestId: string) {
		const result = await acceptGuestRequest(requestId);
		if (result.ok) toast.success(t('restaurant.requestAccepted'));
		else toast.error(t('restaurant.requestFailed'), result.reason);
	}

	async function seedDemo() {
		const demo = [
			{ name: 'T1', seats: 2, area: 'Main' },
			{ name: 'T2', seats: 4, area: 'Main' },
			{ name: 'T3', seats: 4, area: 'Main' },
			{ name: 'T4', seats: 6, area: 'Main' },
			{ name: 'Patio A', seats: 8, area: 'Patio' },
			{ name: 'Patio B', seats: 8, area: 'Patio' },
			{ name: 'VIP 1', seats: 10, area: 'VIP' }
		];
		for (const table of demo) {
			await saveTable({ ...table, status: 'available' });
		}
		toast.success(t('restaurant.demoTablesAdded'));
	}
</script>

<svelte:head><title>{t('common.appName')} · {t('nav.tables')}</title></svelte:head>

<div class="space-y-4">
	<!-- Header -->
	<div class="flex flex-wrap items-center justify-between gap-3">
		<div>
			<h1 class="font-display text-xl font-bold tracking-tight">{t('restaurant.floorTables')}</h1>
			<p class="text-[12.5px] text-(--ui-text-muted)">{t('restaurant.floorTablesDesc')}</p>
		</div>
		<div class="flex items-center gap-2">
			<Button variant="subtle" icon="lucide:qr-code" onclick={() => (requestsOpen = true)}>
				{t('restaurant.guestOrders')}
				{#if pendingCount > 0}
					<span class="rounded-full bg-(--tone-error-text) px-1.5 text-[10px] font-bold text-white"
						>{pendingCount}</span
					>
				{/if}
			</Button>
			<Button color="primary" variant="solid" icon="lucide:plus" onclick={openAdd}>
				{t('common.add')}
				{t('common.table')}
			</Button>
		</div>
	</div>

	<!-- Filters -->
	<div class="flex flex-wrap items-center gap-2">
		<FilterChips bind:value={filterStatus} options={filterChipOptions} label={t('common.status')} />
		{#if areas.length > 1}
			<div class="ml-auto">
				<Select
					size="sm"
					value={filterArea}
					options={[
						{ value: 'all', label: t('restaurant.allAreas') },
						...areas.map((area) => ({ value: area, label: area }))
					]}
					onchange={(e: Event) => (filterArea = (e.currentTarget as HTMLSelectElement).value)}
				/>
			</div>
		{/if}
	</div>

	<!-- Grid -->
	{#if tables.length === 0}
		<EmptyState
			icon="lucide:armchair"
			title={t('restaurant.noTables')}
			description={t('restaurant.noTablesDesc')}
		>
			{#snippet actions()}
				<Button color="primary" variant="soft" size="sm" onclick={seedDemo}
					>{t('restaurant.addDemoTables')}</Button
				>
			{/snippet}
		</EmptyState>
	{:else}
		<div class="space-y-6">
			{#each areaList as [areaName, areaTables] (areaName)}
				<div class="space-y-3">
					<div class="flex items-center gap-2 px-1">
						<span
							class="text-[11px] font-extrabold tracking-widest text-(--ui-text-dimmed) uppercase"
							>{areaName}</span
						>
						<span
							class="rounded bg-(--ui-bg-accented) px-1.5 py-0.5 text-[10px] font-bold text-(--ui-text-muted)"
							>{areaTables.length}</span
						>
					</div>

					<div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
						{#each areaTables as table (table.id)}
							{@const meta = STATUS_META[table.status]}
							{@const bill = tableBillSummary(table)}
							{@const activeSession = activeSessionForTable(table)}
							{@const pending = pendingRequestCountForTable(table.id, table.name)}
							<button
								type="button"
								class="focus-ring group relative flex min-h-[170px] flex-col rounded-2xl border p-4 text-left transition-all duration-200
								hover:-translate-y-0.5 hover:shadow-md {meta.card}"
								onclick={() => {
									selectedId = table.id;
									detailOpen = true;
								}}
							>
								<div class="mb-2 flex items-start justify-between gap-2">
									<span class="truncate font-display text-[15px] font-bold">{table.name}</span>
									<Badge color={meta.badge}>
										<span class="size-1.5 rounded-full {meta.dot}"></span>
										{statusLabel(table.status)}
									</Badge>
								</div>

								<div class="flex flex-1 flex-col items-center justify-center py-1">
									{#if activeSession}
										<div class="text-center">
											<div class="text-[22px] font-bold text-(--ui-text) tabular-nums">
												{formatMoney(bill.total, bill.currency || currency)}
											</div>
											<div class="text-[10.5px] text-(--ui-text-muted)">
												{bill.orderCount}
												{t('restaurant.orders')} · {activeSession.guestCount}
												{t('restaurant.guests')}
											</div>
											<div class="mt-0.5 text-[10px] text-(--ui-text-dimmed)">
												{elapsed(activeSession.openedAt)}
											</div>
										</div>
									{:else}
										<div class="flex items-center gap-1.5 text-(--ui-text-muted)">
											<Icon name="lucide:users" class="size-4" />
											<span class="text-[20px] font-bold text-(--ui-text) tabular-nums"
												>{table.seats}</span
											>
											<span class="text-[11px] font-medium">{t('restaurant.seats')}</span>
										</div>
										{#if table.status === 'reserved'}
											<div class="mt-2 text-center text-[11px] text-(--ui-text-muted)">
												<Icon name="lucide:clock" class="mr-1 inline size-3" />
												{t('restaurant.reserved')}
											</div>
										{:else if table.status === 'dirty'}
											<div class="mt-2 text-center text-[11px] text-(--ui-text-muted)">
												<Icon name="lucide:sparkles" class="mr-1 inline size-3" />
												{t('restaurant.dirty')}
											</div>
										{/if}
									{/if}
								</div>

								{#if pending > 0}
									<div
										class="mt-2 inline-flex items-center justify-center gap-1 rounded-md bg-(--tone-warning-bg) px-2 py-1 text-[10.5px] font-bold text-(--tone-warning-text)"
									>
										<Icon name="lucide:bell-ring" class="size-3" />
										{pending}
										{t('restaurant.guestRequests')}
									</div>
								{/if}
								{#if table.qrToken}
									<div
										class="mt-2 inline-flex items-center gap-1 self-start text-[10px] font-semibold text-(--ui-text-dimmed)"
									>
										<Icon name="lucide:qr-code" class="size-3" />
										{t('restaurant.guestOrdering')}
									</div>
								{/if}
							</button>
						{/each}
					</div>
				</div>
			{/each}
		</div>
	{/if}
</div>

<!-- Add / Edit dialog -->
<Dialog
	bind:open={dialogOpen}
	title={editMode
		? t('common.edit') + ' ' + t('common.table')
		: t('common.add') + ' ' + t('common.table')}
	size="md"
>
	<div class="space-y-3">
		<div>
			<label for="table-name" class="mb-1 block text-[12px] font-semibold text-(--ui-text-muted)"
				>{t('common.name')}</label
			>
			<Input id="table-name" bind:value={formName} placeholder="e.g. T1, Patio A" />
		</div>
		<div class="grid grid-cols-2 gap-3">
			<div>
				<label for="table-seats" class="mb-1 block text-[12px] font-semibold text-(--ui-text-muted)"
					>{t('restaurant.seats')}</label
				>
				<Input id="table-seats" type="number" min="1" max="50" bind:value={formSeats} />
			</div>
			<div>
				<label for="table-area" class="mb-1 block text-[12px] font-semibold text-(--ui-text-muted)"
					>{t('restaurant.area')}</label
				>
				<Input id="table-area" bind:value={formArea} placeholder="Main, Patio, VIP…" />
			</div>
		</div>
		<div>
			<label for="table-status" class="mb-1 block text-[12px] font-semibold text-(--ui-text-muted)"
				>{t('common.status')}</label
			>
			<Select
				id="table-status"
				value={formStatus}
				options={statusOptions}
				onchange={(e: Event) =>
					(formStatus = (e.currentTarget as HTMLSelectElement).value as TableStatus)}
			/>
		</div>
		<div
			class="flex items-center justify-between rounded-lg border border-(--ui-border) bg-(--ui-bg-muted) px-3 py-2.5"
		>
			<div class="pr-3">
				<div class="text-[12.5px] font-semibold">{t('restaurant.guestOrdering')}</div>
				<p class="text-[11px] text-(--ui-text-muted)">{t('restaurant.guestOrderingDesc')}</p>
			</div>
			<Switch bind:checked={formQr} label={t('restaurant.guestOrdering')} />
		</div>
	</div>
	{#snippet footer()}
		<Button variant="ghost" onclick={() => (dialogOpen = false)}>{t('common.cancel')}</Button>
		<Button color="primary" onclick={save} disabled={saving}
			>{editMode ? t('common.save') : t('common.add') + ' ' + t('common.table')}</Button
		>
	{/snippet}
</Dialog>

<!-- Table detail -->
<Dialog bind:open={detailOpen} title={selected?.name ?? t('restaurant.tableDetails')} size="lg">
	{#if selected}
		{@const meta = STATUS_META[selected.status]}
		<div class="space-y-4">
			<div class="flex flex-wrap items-center gap-2">
				<Badge color={meta.badge}>{statusLabel(selected.status)}</Badge>
				<span class="text-[11.5px] text-(--ui-text-muted)"
					>{selected.area} · {selected.seats} {t('restaurant.seats')}</span
				>
				{#if selectedSession}
					<span class="text-[11.5px] text-(--ui-text-muted)">
						· {selectedSession.guestCount}
						{t('restaurant.guests')} ·
						{t('restaurant.opened')}
						{relativeTime(selectedSession.openedAt)}
					</span>
				{/if}
				{#if selected.qrToken}
					<Badge color="info">{t('restaurant.guestOrdering')}</Badge>
				{/if}
			</div>

			<!-- Bill -->
			<div class="rounded-xl border border-(--ui-border) bg-(--ui-bg-muted) p-3">
				<div class="flex items-center justify-between">
					<div class="text-[12px] font-bold">{t('restaurant.tableBill')}</div>
					<div class="text-[12px] font-bold tabular-nums">
						{formatMoney(selectedBill?.total ?? 0, selectedBill?.currency || currency)}
					</div>
				</div>
				{#if selectedBill && selectedBill.items.length > 0}
					<ul
						class="mt-2 max-h-44 space-y-1 overflow-y-auto border-t border-(--ui-border-muted) pt-2"
					>
						{#each selectedBill.items as line (line.name)}
							<li class="flex items-baseline gap-2 text-[11.5px]">
								<span class="font-bold tabular-nums">×{line.quantity}</span>
								<span class="flex-1">{line.name}</span>
								<span class="text-(--ui-text-muted)"
									>{formatMoney(line.lineTotal, selectedBill.currency || currency)}</span
								>
							</li>
						{/each}
					</ul>
					<div
						class="mt-2 flex items-center justify-between border-t border-(--ui-border-muted) pt-2"
					>
						<span class="text-[11px] text-(--ui-text-muted)"
							>{selectedBill.orderCount} {t('restaurant.orders')}</span
						>
						<span class="text-[12px] font-bold tabular-nums"
							>{formatMoney(selectedBill.total, selectedBill.currency || currency)}</span
						>
					</div>
				{:else}
					<p class="mt-2 text-[11.5px] text-(--ui-text-muted)">{t('restaurant.noActiveBill')}</p>
				{/if}
			</div>

			<!-- Guest requests -->
			{#if selectedRequests.length > 0}
				<div class="space-y-2">
					<div class="text-[12px] font-bold">{t('restaurant.guestRequests')}</div>
					{#each selectedRequests as request (request.id)}
						<div
							class="flex items-center gap-2 rounded-lg border border-(--tone-warning-text)/30 bg-(--tone-warning-bg) px-3 py-2"
						>
							<Icon name="lucide:bell-ring" class="size-4 text-(--tone-warning-text)" />
							<div class="min-w-0 flex-1 text-[11.5px]">
								<span class="font-semibold">{request.guestName || t('restaurant.guest')}</span>
								<span class="text-(--ui-text-muted)">
									· {request.requestType === 'order'
										? t('restaurant.guestOrder')
										: request.requestType === 'call_waiter'
											? t('restaurant.callWaiter')
											: t('restaurant.requestBill')}
								</span>
							</div>
							<Button size="sm" color="primary" variant="soft" onclick={() => accept(request.id)}>
								{t('restaurant.accept')}
							</Button>
						</div>
					{/each}
				</div>
			{/if}

			<!-- Actions -->
			<div class="grid grid-cols-2 gap-2">
				{#if !selectedSession}
					<Button variant="subtle" icon="lucide:user-check" onclick={() => seat(selected)}>
						{t('restaurant.seatTable')}
					</Button>
				{/if}
				<Button variant="subtle" icon="lucide:shopping-cart" href={posHref(selected.id)}>
					{t('restaurant.addOrder')}
				</Button>
				<Button variant="subtle" icon="lucide:qr-code" onclick={() => openQr(selected)}>
					{t('restaurant.tableQr')}
				</Button>
				{#if selectedSession}
					<Button variant="subtle" icon="lucide:receipt" onclick={() => requestBill(selected)}>
						{t('restaurant.requestBill')}
					</Button>
					<Button
						color="primary"
						variant="soft"
						icon="lucide:circle-check"
						onclick={() => closeTable(selected)}
					>
						{t('restaurant.closeTable')}
					</Button>
				{:else if selected.status === 'dirty'}
					<Button variant="subtle" icon="lucide:sparkles" onclick={() => markAvailable(selected)}>
						{t('restaurant.markAvailable')}
					</Button>
				{/if}
			</div>

			<!-- Status quick set -->
			<div>
				<div class="mb-1.5 text-[11px] font-bold tracking-wider text-(--ui-text-dimmed) uppercase">
					{t('restaurant.setStatus')}
				</div>
				<div class="flex flex-wrap gap-1.5">
					{#each TABLE_STATUSES as status (status)}
						<button
							type="button"
							class="inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors
								{selected.status === status
								? 'border-primary-500/40 bg-primary-500/10 text-primary-700 dark:text-primary-300'
								: 'border-(--ui-border) text-(--ui-text-muted) hover:bg-(--ui-bg-accented)'}"
							onclick={() => updateStatus(selected, status)}
						>
							<span class="size-2 rounded-full {STATUS_META[status].dot}"></span>
							{statusLabel(status)}
						</button>
					{/each}
				</div>
			</div>

			<div class="flex items-center justify-between border-t border-(--ui-border-muted) pt-3">
				<Button
					size="sm"
					variant="ghost"
					color="error"
					icon="lucide:trash-2"
					onclick={() => remove(selected)}>{t('common.delete')}</Button
				>
				<Button size="sm" variant="ghost" icon="lucide:pencil" onclick={() => openEdit(selected)}>
					{t('common.edit')}
				</Button>
			</div>
		</div>
	{/if}
</Dialog>

<TableQrModal bind:open={qrOpen} table={qrTable} {merchantPubkey} {branchId} />
<GuestRequestsModal bind:open={requestsOpen} {requests} {currency} />
