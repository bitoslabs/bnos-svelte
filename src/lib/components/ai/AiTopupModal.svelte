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

	const paymentMethods = $derived(bdgoAi.paymentMethods);
	const rails = $derived.by(() => {
		const list: { id: Rail; label: string }[] = [];
		const pm = paymentMethods;
		if (!pm || pm.lightning?.enabled)
			list.push({ id: 'lightning', label: t('ai.topup.railLightning') });
		if (pm?.bankQr?.enabled) {
			if (pm.bankQr.currencies?.includes('LAK'))
				list.push({ id: 'lak', label: t('ai.topup.railLak') });
			if (pm.bankQr.currencies?.includes('THB'))
				list.push({ id: 'thb', label: t('ai.topup.railThb') });
		}
		return list.length ? list : [{ id: 'lightning' as Rail, label: t('ai.topup.railLightning') }];
	});

	const packOptions = $derived(
		bdgoAi.packs.map((pack) => ({
			value: pack.id,
			label: `${pack.label ?? pack.name ?? pack.id} · ${pack.credits} credits`
		}))
	);

	$effect(() => {
		if (!bdgoAi.topupOpen) return;
		untrack(() => {
			errorMsg = null;
			activeOrder = null;
			activePayload = '';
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
						toast.success(
							t('ai.topup.paidToast', { credits: formatUnits(updated.creditsToGrant) })
						);
						void bdgoAi.fetchOrders();
					}
				})
				.catch(() => undefined);
		}, 4000);
		return () => clearInterval(timer);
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
				toast.success(t('ai.topup.paidToast', { credits: formatUnits(updated.creditsToGrant) }));
				void bdgoAi.fetchOrders();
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
	<div class="space-y-4 p-5">
		<div
			class="flex items-center justify-between gap-3 rounded-xl border border-(--ui-border) bg-(--ui-bg-muted) px-3.5 py-2.5"
		>
			<div class="text-[12px] text-(--ui-text-muted)">
				{t('ai.balance')}:
				<span class="ml-1 font-semibold text-(--ui-text)">
					{bdgoAi.balanceUnits !== null ? formatUnits(bdgoAi.balanceUnits) : '—'}
				</span>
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
			<div class="flex items-center gap-2 py-6 text-[12px] text-(--ui-text-muted)">
				<Icon name="lucide:loader-circle" class="size-4 animate-spin" />
				{t('ai.topup.loading')}
			</div>
		{:else if activeOrder && activePayload}
			<div class="space-y-3">
				<div class="flex items-center justify-between gap-2">
					<div class="text-[12px] font-semibold text-(--ui-text)">
						{t('ai.topup.orderId')}
						<span class="font-mono text-[11px] text-(--ui-text-dimmed)"
							>{activeOrder.id.slice(0, 12)}</span
						>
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

				<div class="flex justify-center rounded-xl border border-(--ui-border) bg-white p-4">
					<QrCode
						value={activePayload}
						size={220}
						badge={rail === 'lightning' ? 'lightning' : 'bank'}
					/>
				</div>

				<div class="flex flex-wrap items-center gap-2">
					<Button
						color="neutral"
						variant="subtle"
						size="sm"
						icon="lucide:copy"
						onclick={copyPayload}
					>
						{copied ? t('common.copied') : t('ai.topup.copyPayload')}
					</Button>
					<Button
						color="primary"
						variant="subtle"
						size="sm"
						icon={checking ? 'lucide:loader-circle' : 'lucide:refresh-cw'}
						disabled={checking}
						onclick={manualCheck}
					>
						{t('ai.topup.checkStatus')}
					</Button>
					{#if activeProvider}
						<span class="ml-auto text-[11px] text-(--ui-text-dimmed)">{activeProvider}</span>
					{/if}
				</div>
				{#if activeOrder.expiresAt}
					<p class="text-[11px] text-(--ui-text-dimmed)">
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
				<div class="grid grid-cols-3 gap-2">
					{#each rails as option (option.id)}
						<button
							type="button"
							onclick={() => (rail = option.id)}
							class="rounded-xl border px-2.5 py-2 text-[12px] font-medium transition-colors {rail ===
							option.id
								? 'border-primary-500 bg-primary-500/10 text-(--ui-text)'
								: 'border-(--ui-border) bg-(--ui-bg-muted) text-(--ui-text-muted)'}"
						>
							{option.label}
						</button>
					{/each}
				</div>
			</div>

			{#if bdgoAi.packs.length}
				<label class="block space-y-1">
					<span class="text-[12px] font-semibold text-(--ui-text)">{t('ai.topup.creditPack')}</span>
					<Select bind:value={selectedPackId} options={packOptions} />
					{#if packPrice(selectedPackId)}
						<span class="text-[11px] text-(--ui-text-dimmed)">{packPrice(selectedPackId)}</span>
					{/if}
				</label>
			{/if}

			<label class="block space-y-1">
				<span class="text-[12px] font-semibold text-(--ui-text)">
					{t('ai.topup.customAmount')}
					<span class="font-normal text-(--ui-text-dimmed)"
						>({rail === 'lightning' ? 'sats' : rail === 'lak' ? 'LAK' : 'THB'})</span
					>
				</span>
				<Input
					bind:value={customAmount}
					type="number"
					min="1"
					placeholder={t('ai.topup.customPlaceholder')}
				/>
				<span class="text-[11px] text-(--ui-text-dimmed)">{t('ai.topup.customHint')}</span>
			</label>

			<Button
				color="primary"
				variant="solid"
				block
				icon="lucide:zap"
				disabled={creating}
				onclick={startTopup}
			>
				{creating ? t('ai.topup.creating') : t('ai.topup.create')}
			</Button>
		{/if}

		{#if errorMsg}
			<div
				class="flex items-start gap-2 rounded-lg border border-(--tone-error-text)/30 bg-(--tone-error-bg) p-2.5 text-[12px] text-(--tone-error-text)"
			>
				<Icon name="lucide:circle-alert" class="mt-0.5 size-3.5 shrink-0" />
				<span>{errorMsg}</span>
			</div>
		{/if}
	</div>
</Dialog>
