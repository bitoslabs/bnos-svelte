<script lang="ts">
	import { untrack } from 'svelte';
	import Dialog from '$lib/components/ui/Dialog.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import Select from '$lib/components/ui/Select.svelte';
	import QrCode from '$lib/components/ui/QrCode.svelte';
	import Icon from '$lib/components/ui/Icon.svelte';
	import { bdgoAi, type BdgoPaymentOrder } from '$lib/ai/bdgo-client.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { t } from '$lib/i18n/i18n.svelte';

	type Rail = 'lightning' | 'lak' | 'thb';

	let rail = $state<Rail>('lightning');
	let selectedPackId = $state('');
	let customAmount = $state('');
	let loading = $state(false);
	let creating = $state(false);
	let checking = $state(false);
	let errorMsg = $state<string | null>(null);
	let activeOrder = $state<BdgoPaymentOrder | null>(null);
	let activePayload = $state('');
	let activeProvider = $state('');
	let copied = $state(false);
	let paidOrderId = $state<string | null>(null);
	let closeTimer: ReturnType<typeof setTimeout> | null = null;

	const paymentMethods = $derived(bdgoAi.paymentMethods);
	const rails = $derived.by(() => {
		const list: { id: Rail; label: string; icon: string }[] = [];
		const pm = paymentMethods;
		if (!pm || pm.lightning?.enabled) {
			list.push({ id: 'lightning', label: t('ai.topup.railLightning'), icon: 'lucide:zap' });
		}
		if (pm?.bankQr?.enabled) {
			if (pm.bankQr.currencies?.includes('LAK')) {
				list.push({ id: 'lak', label: t('ai.topup.railLak'), icon: 'lucide:qr-code' });
			}
			if (pm.bankQr.currencies?.includes('THB')) {
				list.push({ id: 'thb', label: t('ai.topup.railThb'), icon: 'lucide:qr-code' });
			}
		}
		return list.length
			? list
			: [{ id: 'lightning' as Rail, label: t('ai.topup.railLightning'), icon: 'lucide:zap' }];
	});

	const railUnit = $derived(rail === 'lightning' ? 'sats' : rail === 'lak' ? 'LAK' : 'THB');
	const packOptions = $derived(
		bdgoAi.packs.map((pack) => ({
			value: pack.id,
			label: `${pack.label ?? pack.name ?? pack.id} · ${pack.credits} ${t('ai.credits')}`
		}))
	);

	$effect(() => {
		if (!bdgoAi.topupOpen) return;
		untrack(() => {
			errorMsg = null;
			activeOrder = null;
			activePayload = '';
			paidOrderId = null;
			if (closeTimer) {
				clearTimeout(closeTimer);
				closeTimer = null;
			}
			loading = true;
			void Promise.allSettled([
				bdgoAi.refreshBalance(),
				bdgoAi.fetchPaymentMethods(),
				bdgoAi.fetchPacks(),
				bdgoAi.fetchOrders()
			]).finally(() => {
				loading = false;
				if (!selectedPackId && bdgoAi.packs.length) selectedPackId = bdgoAi.packs[0].id;
				if (!rails.some((r) => r.id === rail)) rail = rails[0]?.id ?? 'lightning';
			});
		});
	});

	$effect(() => {
		if (!bdgoAi.topupOpen || !activeOrder || activeOrder.status !== 'pending') return;
		if (activeOrder.rail !== 'lightning') return;
		const orderId = activeOrder.id;
		const timer = setInterval(() => {
			void bdgoAi
				.checkOrder(orderId)
				.then((updated) => {
					activeOrder = updated;
					if (updated.status === 'paid') {
						handlePaid(updated);
					}
				})
				.catch(() => undefined);
		}, 4000);
		return () => clearInterval(timer);
	});

	function handlePaid(order: BdgoPaymentOrder) {
		if (paidOrderId === order.id) return;
		paidOrderId = order.id;
		toast.success(t('ai.topup.paidToast', { credits: formatUnits(order.creditsToGrant) }));
		void bdgoAi.fetchOrders();
		if (closeTimer) clearTimeout(closeTimer);
		closeTimer = setTimeout(() => {
			closeTimer = null;
			bdgoAi.topupOpen = false;
		}, 1500);
	}

	$effect(() => () => {
		if (closeTimer) clearTimeout(closeTimer);
	});

	function formatUnits(value: string | number | undefined): string {
		const n = Number(value ?? 0);
		return Number.isFinite(n) ? n.toLocaleString() : String(value ?? '0');
	}

	function packPrice(packId: string): string {
		const pack = bdgoAi.packs.find((p) => p.id === packId);
		if (!pack?.prices) return '';
		const price =
			rail === 'lightning'
				? pack.prices.SAT && `${formatUnits(pack.prices.SAT)} sats`
				: rail === 'lak'
					? pack.prices.LAK && `${formatUnits(pack.prices.LAK)} LAK`
					: pack.prices.THB && `${formatUnits(pack.prices.THB)} THB`;
		return price || '';
	}

	function resetOrder() {
		activeOrder = null;
		activePayload = '';
		activeProvider = '';
		copied = false;
		errorMsg = null;
		paidOrderId = null;
	}

	async function startTopup() {
		errorMsg = null;
		const custom = Number(customAmount.trim());
		const useCustom = customAmount.trim().length > 0 && Number.isFinite(custom) && custom > 0;
		if (!useCustom && !selectedPackId) {
			errorMsg = t('ai.topup.choosePack');
			return;
		}
		creating = true;
		try {
			if (rail === 'lightning') {
				const res = await bdgoAi.createLightningTopup(
					useCustom ? { amountSats: Math.floor(custom) } : { packId: selectedPackId }
				);
				activeOrder = res.order;
				activePayload = res.invoice;
				activeProvider = res.provider;
			} else {
				const currency = rail === 'lak' ? 'LAK' : 'THB';
				const res = await bdgoAi.createBankQrTopup(
					useCustom
						? { currency, amountMinor: Math.floor(custom) }
						: { currency, packId: selectedPackId }
				);
				activeOrder = res.order;
				activePayload = res.qrString;
				activeProvider = res.provider;
			}
			void bdgoAi.fetchOrders();
		} catch (err) {
			errorMsg = err instanceof Error ? err.message : t('ai.topup.createFailed');
		} finally {
			creating = false;
		}
	}

	async function manualCheck() {
		if (!activeOrder || checking) return;
		checking = true;
		errorMsg = null;
		try {
			const updated = await bdgoAi.checkOrder(activeOrder.id);
			activeOrder = updated;
			if (updated.status === 'paid') {
				handlePaid(updated);
			} else {
				toast.info(t('ai.topup.statusToast', { status: updated.status }));
			}
		} catch (err) {
			errorMsg = err instanceof Error ? err.message : t('ai.topup.checkFailed');
		} finally {
			checking = false;
		}
	}

	async function copyPayload() {
		if (!activePayload) return;
		try {
			await navigator.clipboard.writeText(activePayload);
			copied = true;
			setTimeout(() => (copied = false), 1600);
		} catch {
			/* ignore */
		}
	}
</script>

<Dialog bind:open={bdgoAi.topupOpen} title={t('ai.topup.title')} size="md">
	<div class="space-y-4">
		<div
			class="flex items-center justify-between gap-3 rounded-xl border border-(--ui-border) bg-(--ui-bg-muted) px-4 py-3"
		>
			<div class="min-w-0">
				<div class="text-[10.5px] font-semibold tracking-wide text-(--ui-text-dimmed) uppercase">
					{t('ai.balance')}
				</div>
				<div class="mt-0.5 flex items-baseline gap-1">
					<span class="text-[18px] font-bold text-(--ui-text) tabular-nums">
						{bdgoAi.balanceUnits !== null ? formatUnits(bdgoAi.balanceUnits) : '—'}
					</span>
					<span class="text-[11px] font-medium text-(--ui-text-dimmed)">{t('ai.credits')}</span>
				</div>
			</div>
			{#if bdgoAi.freeTier && typeof bdgoAi.freeTier.remaining === 'number'}
				<Badge color="info">
					{t('ai.freeToday', {
						remaining: bdgoAi.freeTier.remaining,
						limit: bdgoAi.freeTier.limit ?? 5
					})}
				</Badge>
			{/if}
		</div>

		{#if loading}
			<div class="flex flex-col items-center gap-2 py-8 text-(--ui-text-muted)">
				<Icon name="lucide:loader-circle" class="size-5 animate-spin" />
				<span class="text-[12px]">{t('ai.topup.loading')}</span>
			</div>
		{:else if activeOrder && activePayload}
			<div class="space-y-3">
				<div class="rounded-xl border border-(--ui-border) bg-(--ui-bg-muted) px-4 py-3">
					<div class="flex items-start justify-between gap-3">
						<div class="min-w-0">
							<div
								class="text-[10.5px] font-semibold tracking-wide text-(--ui-text-dimmed) uppercase"
							>
								{t('ai.topup.orderId')}
							</div>
							<div class="mt-0.5 truncate font-mono text-[11.5px] text-(--ui-text)">
								{activeOrder.id}
							</div>
						</div>
						<Badge
							color={activeOrder.status === 'paid'
								? 'success'
								: activeOrder.status === 'pending'
									? 'warning'
									: 'error'}
						>
							{activeOrder.status}
						</Badge>
					</div>
					<div
						class="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-(--ui-border-muted) pt-2 text-[11.5px] text-(--ui-text-muted)"
					>
						<span>
							{t('ai.topup.creditsFor', {
								credits: formatUnits(activeOrder.creditsToGrant)
							})}
						</span>
						{#if activeProvider}
							<span class="text-(--ui-text-dimmed)">{activeProvider}</span>
						{/if}
					</div>
				</div>

				<div class="flex justify-center rounded-xl border border-(--ui-border) bg-white p-4">
					<QrCode
						value={activePayload}
						size={216}
						badge={rail === 'lightning' ? 'lightning' : 'bank'}
					/>
				</div>

				<p class="text-center text-[11px] text-(--ui-text-dimmed)">
					{rail === 'lightning' ? t('ai.topup.scanLightning') : t('ai.topup.scanBank')}
				</p>

				<div class="flex flex-wrap items-center gap-2">
					<Button
						color="primary"
						variant="subtle"
						size="sm"
						icon="lucide:copy"
						onclick={copyPayload}
					>
						{copied ? t('common.copied') : t('ai.topup.copyPayload')}
					</Button>
					<Button
						color="neutral"
						variant="subtle"
						size="sm"
						icon={checking ? 'lucide:loader-circle' : 'lucide:refresh-cw'}
						disabled={checking}
						onclick={manualCheck}
					>
						{t('ai.topup.checkStatus')}
					</Button>
					<Button color="neutral" variant="ghost" size="sm" onclick={resetOrder}>
						{t('ai.topup.newOrder')}
					</Button>
				</div>

				{#if activeOrder.expiresAt}
					<p class="text-center text-[11px] text-(--ui-text-dimmed)">
						{t('ai.topup.expires', {
							time: new Date(activeOrder.expiresAt).toLocaleTimeString([], {
								hour: '2-digit',
								minute: '2-digit'
							})
						})}
					</p>
				{/if}
			</div>
		{:else}
			<div class="space-y-1.5">
				<span class="text-[12px] font-semibold text-(--ui-text)">{t('ai.topup.payWith')}</span>
				<div
					class="grid gap-2"
					style={`grid-template-columns: repeat(${rails.length}, minmax(0, 1fr));`}
				>
					{#each rails as option (option.id)}
						<button
							type="button"
							onclick={() => (rail = option.id)}
							class="flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-[12px] font-medium transition-colors {rail ===
							option.id
								? 'border-primary-500 bg-primary-500/10 text-(--ui-text)'
								: 'border-(--ui-border) bg-(--ui-bg-muted) text-(--ui-text-muted) hover:text-(--ui-text)'}"
						>
							<Icon name={option.icon} class="size-3.5 shrink-0" />
							<span class="truncate">{option.label}</span>
						</button>
					{/each}
				</div>
			</div>

			{#if bdgoAi.packs.length}
				<div class="space-y-1.5">
					<div class="flex items-center justify-between gap-2">
						<span class="text-[12px] font-semibold text-(--ui-text)">
							{t('ai.topup.creditPack')}
						</span>
						{#if packPrice(selectedPackId)}
							<span class="text-[11px] font-medium text-(--ui-text-muted)">
								{packPrice(selectedPackId)}
							</span>
						{/if}
					</div>
					<Select class="w-full" bind:value={selectedPackId} options={packOptions} />
				</div>
			{/if}

			<div class="space-y-1.5">
				<div class="flex items-center justify-between gap-2">
					<span class="text-[12px] font-semibold text-(--ui-text)">
						{t('ai.topup.customAmount')}
					</span>
					<span class="text-[11px] text-(--ui-text-dimmed)">{railUnit}</span>
				</div>
				<Input
					class="w-full"
					bind:value={customAmount}
					type="number"
					min="1"
					placeholder={t('ai.topup.optional')}
				>
					{#snippet trailing()}
						<span class="pr-1 text-[11px] font-medium text-(--ui-text-dimmed)">{railUnit}</span>
					{/snippet}
				</Input>
				<span class="block text-[11px] text-(--ui-text-dimmed)">{t('ai.topup.customHint')}</span>
			</div>

			<Button
				color="primary"
				variant="solid"
				block
				icon={creating ? 'lucide:loader-circle' : 'lucide:zap'}
				disabled={creating}
				onclick={startTopup}
			>
				{creating ? t('ai.topup.creating') : t('ai.topup.create')}
			</Button>
			<p class="text-center text-[10.5px] text-(--ui-text-dimmed)">{t('ai.topup.autoNote')}</p>
		{/if}

		{#if errorMsg}
			<div
				role="alert"
				class="flex items-start gap-2 rounded-lg border border-(--tone-error-text)/30 bg-(--tone-error-bg) p-3 text-[12px] text-(--tone-error-text)"
			>
				<Icon name="lucide:circle-alert" class="mt-0.5 size-3.5 shrink-0" />
				<span>{errorMsg}</span>
			</div>
		{/if}
	</div>
</Dialog>
