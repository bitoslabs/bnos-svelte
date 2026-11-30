<script lang="ts">
	import { t } from '$lib/i18n/i18n.svelte';
	import Dialog from '$lib/components/ui/Dialog.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import Icon from '$lib/components/ui/Icon.svelte';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { formatMoney, relativeTime } from '$lib/utils/format';
	import { acceptGuestRequest, rejectGuestRequest } from '$lib/restaurant/store';
	import type { GuestOrderRequest } from '$lib/restaurant/types';

	let {
		open = $bindable(false),
		requests,
		currency = 'USD'
	}: {
		open?: boolean;
		requests: GuestOrderRequest[];
		currency?: string;
	} = $props();

	let tab = $state<'pending' | 'all'>('pending');
	let busyId = $state<string | null>(null);

	const shown = $derived(
		tab === 'pending' ? requests.filter((request) => request.status === 'pending') : requests
	);

	const typeMeta: Record<
		string,
		{ icon: string; labelKey: string; color: 'warning' | 'info' | 'primary' }
	> = {
		order: { icon: 'lucide:utensils', labelKey: 'restaurant.guestOrder', color: 'primary' },
		call_waiter: { icon: 'lucide:bell', labelKey: 'restaurant.callWaiter', color: 'warning' },
		request_bill: { icon: 'lucide:receipt', labelKey: 'restaurant.requestBill', color: 'info' }
	};

	function totalOf(request: GuestOrderRequest): number {
		return request.items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
	}

	async function accept(request: GuestOrderRequest) {
		busyId = request.id;
		try {
			const result = await acceptGuestRequest(request.id);
			if (result.ok) toast.success(t('restaurant.requestAccepted'));
			else toast.error(t('restaurant.requestFailed'), result.reason);
		} finally {
			busyId = null;
		}
	}

	function reject(request: GuestOrderRequest) {
		rejectGuestRequest(request.id);
		toast.info(t('restaurant.requestRejected'));
	}
</script>

<Dialog bind:open title={t('restaurant.guestRequests')} size="lg">
	<div class="space-y-3">
		<div class="inline-flex rounded-lg bg-(--ui-bg-muted) p-0.5" role="group">
			<button
				type="button"
				aria-pressed={tab === 'pending'}
				class="rounded-md px-3 py-1 text-[12px] font-bold transition-colors {tab === 'pending'
					? 'bg-(--ui-bg-elevated) text-(--ui-text) shadow-sm'
					: 'text-(--ui-text-muted)'}"
				onclick={() => (tab = 'pending')}
			>
				{t('restaurant.pending')}
				{requests.filter((request) => request.status === 'pending').length}
			</button>
			<button
				type="button"
				aria-pressed={tab === 'all'}
				class="rounded-md px-3 py-1 text-[12px] font-bold transition-colors {tab === 'all'
					? 'bg-(--ui-bg-elevated) text-(--ui-text) shadow-sm'
					: 'text-(--ui-text-muted)'}"
				onclick={() => (tab = 'all')}
			>
				{t('common.all')}
				{requests.length}
			</button>
		</div>

		{#if shown.length === 0}
			<EmptyState
				icon="lucide:qr-code"
				title={t('restaurant.noGuestRequests')}
				description={t('restaurant.noGuestRequestsDesc')}
			/>
		{:else}
			<ul class="space-y-2">
				{#each shown as request (request.id)}
					{@const meta = typeMeta[request.requestType] ?? typeMeta.order}
					{@const items = request.items.reduce((sum, item) => sum + item.quantity, 0)}
					<li class="rounded-xl border border-(--ui-border) bg-(--ui-bg-muted) p-3">
						<div class="flex flex-wrap items-center gap-2">
							<span
								class="grid size-8 place-items-center rounded-lg bg-(--ui-bg-elevated) text-primary-600 dark:text-primary-400"
							>
								<Icon name={meta.icon} class="size-4" />
							</span>
							<div class="min-w-0 flex-1">
								<div class="flex flex-wrap items-center gap-1.5">
									<span class="text-[13px] font-bold">{request.tableName}</span>
									<Badge color={meta.color}>{t(meta.labelKey)}</Badge>
									{#if request.guestName}
										<span class="text-[11px] text-(--ui-text-muted)">{request.guestName}</span>
									{/if}
								</div>
								<div class="text-[10.5px] text-(--ui-text-dimmed)">
									{relativeTime(request.createdAt)}
									{#if request.requestType === 'order' && items > 0}
										· {t('restaurant.itemsCount', { count: items })} ·
										{formatMoney(totalOf(request), currency)}
									{/if}
								</div>
							</div>
							{#if request.status === 'pending'}
								<div class="flex items-center gap-1">
									<Button
										size="sm"
										color="primary"
										variant="soft"
										icon="lucide:check"
										disabled={busyId === request.id}
										onclick={() => accept(request)}
									>
										{t('restaurant.accept')}
									</Button>
									<Button
										size="icon-sm"
										variant="ghost"
										color="error"
										title={t('restaurant.reject')}
										onclick={() => reject(request)}
									>
										<Icon name="lucide:x" class="size-4" />
									</Button>
								</div>
							{:else}
								<Badge color={request.status === 'accepted' ? 'success' : 'neutral'}>
									{request.status === 'accepted'
										? t('restaurant.accepted')
										: t('restaurant.rejected')}
								</Badge>
							{/if}
						</div>

						{#if request.requestType === 'order' && request.items.length > 0}
							<ul class="mt-2 space-y-0.5 border-t border-(--ui-border-muted) pt-2">
								{#each request.items as item, index (`${request.id}-${index}`)}
									<li class="flex items-baseline gap-2 text-[11.5px]">
										<span class="font-bold tabular-nums">×{item.quantity}</span>
										<span class="flex-1"
											>{item.productName}{item.variantName ? ` (${item.variantName})` : ''}</span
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

						{#if request.notes}
							<p class="mt-2 text-[11px] text-(--ui-text-muted) italic">"{request.notes}"</p>
						{/if}
						{#if request.rejectReason}
							<p class="mt-1 text-[11px] text-(--tone-error-text)">{request.rejectReason}</p>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</Dialog>
