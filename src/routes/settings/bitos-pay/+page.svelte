<script lang="ts">
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { t } from '$lib/i18n/i18n.svelte';
	import Icon from '$lib/components/ui/Icon.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import SettingsSection from '$lib/components/ui/SettingsSection.svelte';
	import SettingRow from '$lib/components/ui/SettingRow.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { bitosPay, bitosPayUrl } from '$lib/pay/state.svelte';

	let manualApiKey = $state('');
	let showApiKey = $state(false);
	let editingApiKey = $state(false);
	let liveUrlInput = $state(bitosPayUrl || 'http://127.0.0.1:8788');
	let liveApiKeyInput = $state('');
	let showLiveApiKey = $state(false);
	let newLinkAmount = $state('');
	let newLinkLabel = $state('');

	const hasManualApiKey = $derived(String(manualApiKey ?? '').trim().length > 0);
	const hasLiveInputs = $derived(
		String(liveUrlInput ?? '').trim().length > 0 &&
			String(liveApiKeyInput ?? '').trim().length > 0
	);
	const hasNewLinkAmount = $derived(String(newLinkAmount ?? '').trim().length > 0);
	const maskedApiKey = $derived.by(() => {
		const key = bitosPay.connection?.apiKey;
		if (!key) return null;
		return `${key.slice(0, 14)}••••${key.slice(-4)}`;
	});
	const maskedLiveKey = $derived.by(() => {
		const key = bitosPay.liveConnection?.apiKey;
		if (!key) return null;
		return `${key.slice(0, 14)}••••${key.slice(-4)}`;
	});

	async function connectSelfHostedLive() {
		try {
			await bitosPay.connectSelfHostedLive({
				baseUrl: String(liveUrlInput ?? ''),
				apiKey: String(liveApiKeyInput ?? '')
			});
			liveApiKeyInput = '';
			showLiveApiKey = false;
			toast.success('Live BitOS Pay connected');
		} catch (error) {
			toast.error(t('settings.bitosPayError'), error instanceof Error ? error.message : undefined);
		}
	}

	function disconnectSelfHostedLive() {
		bitosPay.disconnectSelfHostedLive();
		toast.success('Live BitOS Pay link removed');
	}

	onMount(() => bitosPay.load());

	async function createLink() {
		const rawAmount = String(newLinkAmount ?? '').trim();
		const sats = Number.parseInt(rawAmount, 10);
		if (!/^\d+$/.test(rawAmount) || !Number.isSafeInteger(sats) || sats <= 0) {
			toast.error('Invalid amount', 'Enter a positive integer SAT amount');
			return;
		}
		try {
			await bitosPay.createPaymentLink({
				amountSats: sats,
				label: String(newLinkLabel ?? '').trim() || undefined
			});
			newLinkAmount = '';
			newLinkLabel = '';
			toast.success('Payment link created');
		} catch (error) {
			toast.error(t('settings.bitosPayError'), error instanceof Error ? error.message : undefined);
		}
	}

	async function disableLink(linkId: string) {
		try {
			await bitosPay.disablePaymentLink(linkId);
			toast.success('Payment link disabled');
		} catch (error) {
			toast.error(t('settings.bitosPayError'), error instanceof Error ? error.message : undefined);
		}
	}

	async function cancelPayment(intentId: string) {
		try {
			await bitosPay.cancelPaymentIntent(intentId);
			toast.success('Payment intent cancelled');
		} catch (error) {
			toast.error(t('settings.bitosPayError'), error instanceof Error ? error.message : undefined);
		}
	}

	async function reconcileNow() {
		try {
			await bitosPay.reconcileLast24h();
			toast.success('24h settlement reconciled');
		} catch (error) {
			toast.error(t('settings.bitosPayError'), error instanceof Error ? error.message : undefined);
		}
	}

	async function saveApiKey() {
		try {
			await bitosPay.setApiKey(String(manualApiKey ?? ''));
			manualApiKey = '';
			showApiKey = false;
			editingApiKey = false;
			toast.success(t('settings.bitosPayKeySavedToast'));
		} catch (error) {
			toast.error(t('settings.bitosPayError'), error instanceof Error ? error.message : undefined);
		}
	}

	async function connect() {
		try {
			await bitosPay.connect();
			toast.success(t('settings.bitosPayConnectToast'));
		} catch (error) {
			toast.error(t('settings.bitosPayError'), error instanceof Error ? error.message : undefined);
		}
	}

	async function sync() {
		try {
			await bitosPay.sync();
			toast.success(t('settings.bitosPaySyncToast'));
		} catch (error) {
			toast.error(t('settings.bitosPayError'), error instanceof Error ? error.message : undefined);
		}
	}

	function disconnect() {
		bitosPay.disconnect();
		editingApiKey = false;
		manualApiKey = '';
		toast.success(t('settings.bitosPayDisconnectToast'));
	}
</script>

<svelte:head><title>{t('settings.bitosPay')} · {t('common.settings')}</title></svelte:head>

<div class="space-y-5">
	<PageHeader
		icon="lucide:zap"
		title={t('settings.bitosPay')}
		description={t('settings.bitosPayDesc')}
	/>

	<div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-(--ui-border) bg-(--surface-bg) px-4 py-3">
		<div class="flex items-center gap-2">
			<span class="text-[12px] font-semibold text-(--ui-text)">Environment</span>
			{#if bitosPay.mode === 'live'}
				<span class="rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-bold text-red-600 dark:text-red-400">
					LIVE · REAL MONEY
				</span>
			{:else}
				<span class="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-400">
					SANDBOX
				</span>
			{/if}
		</div>
		<div class="inline-flex rounded-lg border border-(--ui-border) bg-(--ui-bg-muted) p-0.5">
			<button
				type="button"
				class="rounded-md px-3 py-1 text-[11.5px] font-semibold transition-colors {bitosPay.mode === 'sandbox'
					? 'bg-(--surface-bg) text-(--ui-text) shadow-xs'
					: 'text-(--ui-text-muted) hover:text-(--ui-text)'}"
				onclick={() => bitosPay.setMode('sandbox')}
			>
				Sandbox
			</button>
			<button
				type="button"
				class="rounded-md px-3 py-1 text-[11.5px] font-semibold transition-colors {bitosPay.mode === 'live'
					? 'bg-red-500 text-white shadow-xs'
					: 'text-(--ui-text-muted) hover:text-(--ui-text)'}"
				onclick={() => bitosPay.setMode('live')}
			>
				Live
			</button>
		</div>
	</div>

	{#if bitosPay.mode === 'live'}
		<SettingsSection
			icon="lucide:shield-check"
			title={bitosPay.isLiveProxyActive
				? 'Live BitOS Pay (Server Proxy)'
				: 'Live BitOS Pay (Self-hosted)'}
			meta={bitosPay.isLiveActive ? 'Connected' : 'Not connected'}
		>
			{#if bitosPay.liveLoading && !bitosPay.liveStatus && !bitosPay.liveConnection}
				<div class="px-5 py-4 text-[12px] text-(--ui-text-muted)">Checking live connection…</div>
			{:else if bitosPay.isLiveProxyActive && bitosPay.liveStatus?.merchant}
				<SettingRow title="Merchant" description={bitosPay.liveStatus.merchant.name}>
					<span class="font-mono text-[11px] text-(--ui-text-muted)">{bitosPay.liveStatus.merchant.id}</span>
				</SettingRow>
				<SettingRow title="Server API key" description="Stored in server .env only (never sent to browser)">
					<span class="rounded-full bg-red-500/15 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-red-600 dark:text-red-400">
						{bitosPay.liveStatus.keyPrefix}
					</span>
				</SettingRow>
				<div class="grid grid-cols-1 gap-3 border-t border-(--ui-border) px-5 py-4 sm:grid-cols-2">
					<div class="rounded-xl border border-(--ui-border) bg-(--ui-bg-muted)/60 p-3.5">
						<p class="text-[11px] font-semibold text-(--ui-text-muted)">Live Ledger balance</p>
						<p class="mt-1 font-mono text-[18px] font-bold text-(--ui-text)">
							{bitosPay.merchantBalanceSat.toLocaleString()} <span class="text-[11px] font-semibold text-(--ui-text-muted)">SAT</span>
						</p>
						<p class="mt-1 text-[10.5px] text-(--ui-text-dimmed)">
							Ledger-derived merchant_payable (not a wallet balance)
						</p>
					</div>
					<div class="rounded-xl border border-(--ui-border) bg-(--ui-bg-muted)/60 p-3.5">
						<div class="flex items-center justify-between gap-2">
							<p class="text-[11px] font-semibold text-(--ui-text-muted)">24h Live Settlement</p>
							{#if bitosPay.activeSettlementSummary}
								<Button size="sm" variant="ghost" disabled={bitosPay.busy} onclick={reconcileNow}>
									Reconcile
								</Button>
							{/if}
						</div>
						<p class="mt-1 font-mono text-[18px] font-bold text-(--ui-text)">
							{(bitosPay.activeSettlementSummary?.net ?? 0).toLocaleString()} <span class="text-[11px] font-semibold text-(--ui-text-muted)">SAT net</span>
						</p>
						<p class="mt-1 text-[10.5px] text-(--ui-text-dimmed)">
							{#if bitosPay.activeSettlementSummary}
								{bitosPay.activeSettlementSummary.transaction_count} settled · {bitosPay.activeSettlementSummary.ledger_balanced ? 'ledger balanced' : 'check ledger'}
							{:else}
								No settlement summary yet
							{/if}
						</p>
					</div>
				</div>
				<div class="flex flex-wrap items-center gap-2 border-t border-(--ui-border) px-5 py-4">
					<Button
						color="primary"
						icon="lucide:external-link"
						href={bitosPay.liveStatus.consoleUrl}
						target="_blank"
						rel="noopener"
					>
						{t('settings.bitosPayOpenConsole')}
					</Button>
					<Button icon="lucide:refresh-cw" disabled={bitosPay.liveLoading} onclick={() => bitosPay.refreshLiveStatus()}>
						Refresh
					</Button>
					<Button variant="soft" icon="lucide:zap" href={resolve('/settings/bitcoin')}>
						POS Lightning (Live)
					</Button>
				</div>
			{:else if bitosPay.liveConnection}
				<SettingRow title="Merchant" description={bitosPay.liveConnection.merchantName}>
					<span class="font-mono text-[11px] text-(--ui-text-muted)">{bitosPay.liveConnection.merchantId}</span>
				</SettingRow>
				<SettingRow title="Self-hosted URL">
					<span class="font-mono text-[11px] text-(--ui-text-muted)">{bitosPay.liveConnection.baseUrl}</span>
				</SettingRow>
				<SettingRow title="POS API key" description="Stored per workspace on this device">
					<span class="rounded-full bg-red-500/15 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-red-600 dark:text-red-400">
						{maskedLiveKey}
					</span>
				</SettingRow>
				<div class="grid grid-cols-1 gap-3 border-t border-(--ui-border) px-5 py-4 sm:grid-cols-2">
					<div class="rounded-xl border border-(--ui-border) bg-(--ui-bg-muted)/60 p-3.5">
						<p class="text-[11px] font-semibold text-(--ui-text-muted)">Live Ledger balance</p>
						<p class="mt-1 font-mono text-[18px] font-bold text-(--ui-text)">
							{bitosPay.merchantBalanceSat.toLocaleString()} <span class="text-[11px] font-semibold text-(--ui-text-muted)">SAT</span>
						</p>
						<p class="mt-1 text-[10.5px] text-(--ui-text-dimmed)">
							Ledger-derived merchant_payable (not a wallet balance)
						</p>
					</div>
					<div class="rounded-xl border border-(--ui-border) bg-(--ui-bg-muted)/60 p-3.5">
						<div class="flex items-center justify-between gap-2">
							<p class="text-[11px] font-semibold text-(--ui-text-muted)">24h Live Settlement</p>
							{#if bitosPay.activeSettlementSummary}
								<Button size="sm" variant="ghost" disabled={bitosPay.busy} onclick={reconcileNow}>
									Reconcile
								</Button>
							{/if}
						</div>
						<p class="mt-1 font-mono text-[18px] font-bold text-(--ui-text)">
							{(bitosPay.activeSettlementSummary?.net ?? 0).toLocaleString()} <span class="text-[11px] font-semibold text-(--ui-text-muted)">SAT net</span>
						</p>
						<p class="mt-1 text-[10.5px] text-(--ui-text-dimmed)">
							{#if bitosPay.activeSettlementSummary}
								{bitosPay.activeSettlementSummary.transaction_count} settled · {bitosPay.activeSettlementSummary.ledger_balanced ? 'ledger balanced' : 'check ledger'}
							{:else}
								No settlement summary yet
							{/if}
						</p>
					</div>
				</div>
				<div class="flex flex-wrap items-center gap-2 border-t border-(--ui-border) px-5 py-4">
					<Button
						color="primary"
						icon="lucide:external-link"
						href={bitosPay.liveConnection.consoleUrl}
						target="_blank"
						rel="noopener"
					>
						{t('settings.bitosPayOpenConsole')}
					</Button>
					<Button icon="lucide:refresh-cw" disabled={bitosPay.busy} onclick={() => bitosPay.refreshSelfHostedLiveActivity()}>
						Refresh
					</Button>
					<Button variant="soft" icon="lucide:zap" href={resolve('/settings/bitcoin')}>
						POS Lightning (Live)
					</Button>
					<Button color="error" variant="ghost" icon="lucide:unlink" onclick={disconnectSelfHostedLive}>
						{t('settings.bitosPayDisconnect')}
					</Button>
				</div>
			{:else}
				<div class="space-y-4 px-5 py-4">
					<div class="space-y-1">
						<p class="text-[12px] font-semibold text-(--ui-text)">
							Connect your self-hosted BitOS Pay (per workspace)
						</p>
						<p class="text-[11px] text-(--ui-text-muted)">
							In your BitOS Pay Console → Developers → API keys, click <strong>POS Cashier</strong> to generate a least-privilege <code class="font-mono">bp_live_…</code> key (<code class="font-mono">payments:read</code>, <code class="font-mono">payments:write</code> only) and set <code class="font-mono">PAY_CORS_ORIGINS</code> to this BNOS origin.
						</p>
					</div>
					<form
						class="space-y-3"
						onsubmit={(event) => {
							event.preventDefault();
							void connectSelfHostedLive();
						}}
					>
						<div>
							<label for="bitos-pay-live-url" class="mb-1 block text-[11px] font-semibold text-(--ui-text-muted)">
								BitOS Pay URL
							</label>
							<Input
								id="bitos-pay-live-url"
								class="w-full"
								icon="lucide:globe"
								type="url"
								bind:value={liveUrlInput}
								placeholder="https://pay.your-company.com"
							/>
						</div>
						<div>
							<label for="bitos-pay-live-key" class="mb-1 block text-[11px] font-semibold text-(--ui-text-muted)">
								POS-scoped Live API key (bp_live_…)
							</label>
							<Input
								id="bitos-pay-live-key"
								class="w-full"
								icon="lucide:key-round"
								type={showLiveApiKey ? 'text' : 'password'}
								autocomplete="off"
								bind:value={liveApiKeyInput}
								placeholder="bp_live_…"
							>
								{#snippet trailing()}
									<button
										type="button"
										class="rounded p-1 text-(--ui-text-muted) hover:text-(--ui-text)"
										aria-label={showLiveApiKey ? 'Hide live API key' : 'Show live API key'}
										onclick={() => (showLiveApiKey = !showLiveApiKey)}
									>
										<Icon name={showLiveApiKey ? 'lucide:eye-off' : 'lucide:eye'} class="size-3.5" />
									</button>
								{/snippet}
							</Input>
						</div>
						<div class="flex flex-wrap items-center gap-2">
							<Button
								type="submit"
								color="primary"
								icon="lucide:shield-check"
								disabled={bitosPay.busy || !hasLiveInputs}
							>
								Connect Live BitOS Pay
							</Button>
							{#if bitosPayUrl}
								<Button variant="soft" icon="lucide:external-link" href={`${bitosPayUrl}/console/`} target="_blank" rel="noopener">
									{t('settings.bitosPayOpenConsole')}
								</Button>
							{/if}
						</div>
					</form>
					<p class="text-[10.5px] text-(--tone-warning-text)">
						Security: never paste a full-admin <code class="font-mono">bp_live_…</code> key into a browser. Use a POS Cashier key on trusted shop devices, or set <code class="font-mono">BITOS_PAY_LIVE_API_KEY</code> in server <code class="font-mono">.env</code> on dedicated single-shop deployments.
					</p>
				</div>
			{/if}
		</SettingsSection>
	{:else if !bitosPayUrl}
		<div
			class="flex items-start gap-3 rounded-xl border border-(--tone-warning-text)/30 bg-(--tone-warning-bg) px-4 py-3"
		>
			<Icon name="lucide:info" class="mt-0.5 size-4 shrink-0 text-(--tone-warning-text)" />
			<p class="text-[12px] text-(--tone-warning-text)">{t('settings.bitosPayUnavailable')}</p>
		</div>
	{:else}
		<SettingsSection
			icon="lucide:link"
			title={t('settings.bitosPayWorkspace')}
			meta={bitosPay.connection
				? t('settings.bitosPayConnected')
				: t('settings.bitosPayNotConnected')}
		>
			{#if !bitosPay.connection}
				<div class="space-y-4 px-5 py-4">
					<p class="text-[12px] text-(--ui-text-muted)">{t('settings.bitosPayConnectDesc')}</p>
					<Button color="primary" icon="lucide:link" disabled={bitosPay.busy} onclick={connect}>
						{bitosPay.busy ? t('settings.bitosPayConnecting') : t('settings.bitosPayConnect')}
					</Button>
				</div>
			{:else}
				<SettingRow
					title={t('settings.bitosPayWorkspace')}
					description={bitosPay.connection?.workspaceName}
				>
					<span class="font-mono text-[11px] text-(--ui-text-muted)"
						>{bitosPay.connection?.workspaceId}</span
					>
				</SettingRow>
				<SettingRow title={t('settings.bitosPaySubject')}>
					<span class="font-mono text-[11px] text-(--ui-text-muted)"
						>{bitosPay.connection?.subjectRef}</span
					>
				</SettingRow>
				<SettingRow title={t('settings.bitosPayMerchantId')}>
					<span class="font-mono text-[11px] text-(--ui-text-muted)"
						>{bitosPay.connection?.merchantId}</span
					>
				</SettingRow>
				<SettingRow
					title={t('settings.bitosPayPlan')}
					description={bitosPay.entitlement?.source === 'default_free'
						? t('settings.bitosPayFreePlan')
						: undefined}
				>
					<span class="text-[12px] font-semibold">
						{bitosPay.entitlement?.plan ?? t('settings.bitosPayPlanUnknown')}
					</span>
				</SettingRow>
				<SettingRow title={t('settings.bitosPayPlanStatus')}>
					<span class="text-[12px]">{bitosPay.entitlement?.status ?? '—'}</span>
				</SettingRow>
				{#if bitosPay.connection?.apiKey}
					<SettingRow title={t('settings.bitosPayKeyLabel')} description="Sandbox key stored locally">
						<div class="flex items-center gap-2">
							<span
								class="rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-400"
							>
								{maskedApiKey}
							</span>
							<Button
								size="sm"
								variant="ghost"
								onclick={() => {
									editingApiKey = !editingApiKey;
								}}
							>
								{editingApiKey ? 'Cancel' : 'Replace'}
							</Button>
						</div>
					</SettingRow>
					<div class="grid grid-cols-1 gap-3 border-t border-(--ui-border) px-5 py-4 sm:grid-cols-2">
						<div class="rounded-xl border border-(--ui-border) bg-(--ui-bg-muted)/60 p-3.5">
							<p class="text-[11px] font-semibold text-(--ui-text-muted)">Ledger balance</p>
							<p class="mt-1 font-mono text-[18px] font-bold text-(--ui-text)">
								{bitosPay.merchantBalanceSat.toLocaleString()} <span class="text-[11px] font-semibold text-(--ui-text-muted)">SAT</span>
							</p>
							<p class="mt-1 text-[10.5px] text-(--ui-text-dimmed)">
								Ledger-derived merchant_payable (not a wallet balance)
							</p>
						</div>
						<div class="rounded-xl border border-(--ui-border) bg-(--ui-bg-muted)/60 p-3.5">
							<div class="flex items-center justify-between gap-2">
								<p class="text-[11px] font-semibold text-(--ui-text-muted)">24h Settlement</p>
								{#if bitosPay.settlementSummary}
									<Button size="sm" variant="ghost" disabled={bitosPay.busy} onclick={reconcileNow}>
										Reconcile
									</Button>
								{/if}
							</div>
							<p class="mt-1 font-mono text-[18px] font-bold text-(--ui-text)">
								{(bitosPay.settlementSummary?.net ?? 0).toLocaleString()} <span class="text-[11px] font-semibold text-(--ui-text-muted)">SAT net</span>
							</p>
							<p class="mt-1 text-[10.5px] text-(--ui-text-dimmed)">
								{#if bitosPay.settlementSummary}
									{bitosPay.settlementSummary.transaction_count} settled · {bitosPay.settlementSummary.ledger_balanced ? 'ledger balanced' : 'check ledger'}
								{:else}
									No settlement summary yet
								{/if}
							</p>
						</div>
					</div>
				{/if}
				<div class="flex flex-wrap items-center gap-2 border-t border-(--ui-border) px-5 py-4">
					<Button
						color="primary"
						icon="lucide:external-link"
						href={bitosPay.connection?.consoleUrl}
						target="_blank"
						rel="noopener"
					>
						{t('settings.bitosPayOpenConsole')}
					</Button>
					<Button icon="lucide:refresh-cw" disabled={bitosPay.busy} onclick={sync}>
						{t('settings.bitosPaySync')}
					</Button>
					{#if bitosPay.connection?.apiKey}
						<Button variant="soft" icon="lucide:zap" href={resolve('/settings/bitcoin')}>
							POS Lightning
						</Button>
					{/if}
					<Button color="error" variant="ghost" icon="lucide:unlink" onclick={disconnect}>
						{t('settings.bitosPayDisconnect')}
					</Button>
				</div>
				{#if !bitosPay.connection?.apiKey || editingApiKey}
					<div class="space-y-3 border-t border-(--ui-border) bg-(--ui-bg-muted)/40 px-5 py-4">
						{#if !bitosPay.connection?.apiKey}
							<div class="space-y-1">
								<p class="text-[12px] font-semibold text-(--tone-warning-text)">
									{t('settings.bitosPayNoKey')}
								</p>
								<p class="text-[11px] text-(--ui-text-muted)">{t('settings.bitosPayKeyHint')}</p>
							</div>
						{/if}
						<form
							class="flex flex-col gap-2 sm:flex-row sm:items-center"
							onsubmit={(event) => {
								event.preventDefault();
								void saveApiKey();
							}}
						>
							<div class="min-w-0 flex-1">
								<Input
									class="w-full"
									icon="lucide:key-round"
									type={showApiKey ? 'text' : 'password'}
									autocomplete="off"
									bind:value={manualApiKey}
									placeholder={t('settings.bitosPayKeyPlaceholder')}
									aria-label={t('settings.bitosPayKeyLabel')}
								>
									{#snippet trailing()}
										<button
											type="button"
											class="rounded p-1 text-(--ui-text-muted) hover:text-(--ui-text)"
											aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
											onclick={() => (showApiKey = !showApiKey)}
										>
											<Icon name={showApiKey ? 'lucide:eye-off' : 'lucide:eye'} class="size-3.5" />
										</button>
									{/snippet}
								</Input>
							</div>
							<Button
								type="submit"
								color="primary"
								icon="lucide:check"
								class="shrink-0"
								disabled={bitosPay.busy || !hasManualApiKey}
							>
								{t('settings.bitosPayKeySave')}
							</Button>
						</form>
					</div>
				{/if}
			{/if}
		</SettingsSection>
	{/if}

	{#if bitosPay.isLiveActive || (bitosPay.mode === 'sandbox' && bitosPay.connection?.apiKey)}
			<SettingsSection
				icon="lucide:link-2"
				title="Reusable payment links"
				meta={`${bitosPay.activePaymentLinks.filter((l) => l.status === 'ACTIVE').length} active`}
			>
				<form
					class="grid grid-cols-1 gap-2 border-b border-(--ui-border) px-5 py-4 sm:grid-cols-[150px_1fr_auto]"
					onsubmit={(event) => {
						event.preventDefault();
						void createLink();
					}}
				>
					<Input
						class="w-full"
						type="text"
						inputmode="numeric"
						bind:value={newLinkAmount}
						placeholder="Amount (SAT)"
						aria-label="Payment link amount in SAT"
					/>
					<Input
						class="w-full"
						type="text"
						bind:value={newLinkLabel}
						placeholder="Label (e.g. Iced Latte)"
						aria-label="Payment link label"
					/>
					<Button
						type="submit"
						color="primary"
						icon="lucide:plus"
						class="shrink-0"
						disabled={bitosPay.busy || !hasNewLinkAmount}
					>
						Create link
					</Button>
				</form>
				{#if bitosPay.activePaymentLinks.length === 0}
					<div class="px-5 py-4 text-[12px] text-(--ui-text-muted)">
						No reusable payment links yet. Create a fixed-SAT link to share with customers or print as a QR.
					</div>
				{:else}
					<div class="divide-y divide-(--ui-border)">
						{#each bitosPay.activePaymentLinks as link (link.id)}
							<div class="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
								<div class="min-w-0">
									<p class="truncate text-[12px] font-semibold text-(--ui-text)">
										{link.label || link.reference || link.id}
									</p>
									<p class="truncate font-mono text-[10px] text-(--ui-text-muted)">
										{link.url}
									</p>
								</div>
								<div class="flex items-center gap-2">
									<span class="font-mono text-[12px] font-semibold">
										{link.amount.toLocaleString()} {link.currency}
									</span>
									<span
										class="rounded-full px-2 py-0.5 text-[10px] font-bold {link.status === 'ACTIVE'
											? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
											: 'bg-(--ui-bg-accented) text-(--ui-text-muted)'}"
									>
										{link.status}
									</span>
									{#if link.status === 'ACTIVE'}
										<Button
											size="sm"
											variant="ghost"
											icon="lucide:copy"
											onclick={() =>
												navigator.clipboard
													?.writeText(link.url)
													.then(() => toast.success('Payment link copied'))}
										>
											Copy
										</Button>
										<a
											href={link.url}
											target="_blank"
											rel="noopener"
											class="text-[11px] font-semibold text-primary-600 hover:underline dark:text-primary-400"
										>
											Open ↗
										</a>
										<Button
											size="sm"
											color="error"
											variant="ghost"
											disabled={bitosPay.busy}
											onclick={() => disableLink(link.id)}
										>
											Disable
										</Button>
									{/if}
								</div>
							</div>
						{/each}
					</div>
				{/if}
			</SettingsSection>

			<SettingsSection
				icon="lucide:receipt"
				title="Recent BitOS Pay payments"
				meta={`${bitosPay.activePayments.length}`}
			>
				{#if bitosPay.activePayments.length === 0}
					<div class="px-5 py-4 text-[12px] text-(--ui-text-muted)">
						No payment intents yet. Select BitOS Pay in Settings → Bitcoin to accept Lightning POS payments.
					</div>
				{:else}
					<div class="divide-y divide-(--ui-border)">
						{#each bitosPay.activePayments as payment (payment.id)}
							<div class="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
								<div class="min-w-0">
									<p class="truncate font-mono text-[11px] font-semibold text-(--ui-text)">
										{payment.external_reference || payment.id}
									</p>
									<p class="font-mono text-[10px] text-(--ui-text-muted)">
										{payment.id}
									</p>
								</div>
								<div class="flex items-center gap-2">
									<span class="font-mono text-[12px] font-semibold">
										{payment.amount.toLocaleString()} {payment.currency}
									</span>
									<span
										class="rounded-full px-2 py-0.5 text-[10px] font-bold {payment.status === 'SUCCEEDED'
											? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
											: payment.status === 'PENDING'
												? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
												: 'bg-(--ui-bg-accented) text-(--ui-text-muted)'}"
									>
										{payment.status}
									</span>
									{#if payment.checkout_url && payment.status === 'PENDING'}
										<a
											href={payment.checkout_url}
											target="_blank"
											rel="noopener"
											class="text-[11px] font-semibold text-primary-600 hover:underline dark:text-primary-400"
										>
											Checkout ↗
										</a>
									{/if}
									{#if payment.status === 'PENDING' || payment.status === 'CREATED'}
										<Button
											size="sm"
											color="error"
											variant="ghost"
											disabled={bitosPay.busy}
											onclick={() => cancelPayment(payment.id)}
										>
											Cancel
										</Button>
									{/if}
								</div>
							</div>
						{/each}
					</div>
				{/if}
			</SettingsSection>
		{/if}

		<div
			class="flex items-start gap-3 rounded-xl border border-(--tone-warning-text)/30 bg-(--tone-warning-bg) px-4 py-3"
		>
			<Icon name="lucide:shield-alert" class="mt-0.5 size-4 shrink-0 text-(--tone-warning-text)" />
			<p class="text-[11px] text-(--tone-warning-text)">{t('settings.bitosPayKeyNote')}</p>
		</div>

		{#if bitosPay.error}
			<div
				class="rounded-xl border border-(--tone-error-text)/30 bg-(--tone-error-bg) px-4 py-3 text-[12px] text-(--tone-error-text)"
			>
				{bitosPay.error}
			</div>
		{/if}
</div>
