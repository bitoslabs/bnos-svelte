<script lang="ts">
	import { untrack } from 'svelte';
	import { browser } from '$app/environment';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import SettingsSection from '$lib/components/ui/SettingsSection.svelte';
	import SettingRow from '$lib/components/ui/SettingRow.svelte';
	import Switch from '$lib/components/ui/Switch.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import Select from '$lib/components/ui/Select.svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import Icon from '$lib/components/ui/Icon.svelte';
	import {
		aiSettings,
		type AiPrivacyPreset,
		type AiPrivacyScopeKey,
		type BdgoTier,
		type SecretStoragePolicy
	} from '$lib/ai/settings.svelte';
	import {
		aiSecrets,
		CUSTOM_PROVIDER_LIST,
		CUSTOM_PROVIDER_PRESETS,
		type CustomAiProvider
	} from '$lib/ai/secrets.svelte';
	import { aiAssistant, type ConnectionTestResult } from '$lib/ai/assistant.svelte';
	import { bdgoAi } from '$lib/ai/bdgo-client.svelte';
	import { session } from '$nostr/session.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { t } from '$lib/i18n/i18n.svelte';

	let showKey = $state(false);
	let showAdvanced = $state(false);
	let testing = $state(false);
	let testResult = $state<ConnectionTestResult | null>(null);

	const ai = $derived(aiSettings.state);
	const preset = $derived(CUSTOM_PROVIDER_PRESETS[ai.custom.provider]);
	const hasKey = $derived(aiSecrets.hasKey(ai.custom.provider));
	const providerName = $derived(ai.mode === 'bdgo' ? t('ai.modeBdgo') : preset.label);
	const selectedWorkspace = $derived(
		bdgoAi.workspaces.find((ws) => ws.workspaceId === ai.bdgo.workspaceId)
	);
	let keyDraft = $derived(aiSecrets.getKey(ai.custom.provider));

	const tiers: { id: BdgoTier; label: string; hint: string }[] = [
		{ id: 'fast', label: 'Fast', hint: 'Quick answers' },
		{ id: 'balanced', label: 'Balanced', hint: 'Deeper analysis' },
		{ id: 'reasoning', label: 'Reasoning', hint: 'Complex planning' }
	];

	const workspaceOptions = $derived.by(() => {
		const options: { value: string; label: string }[] = [
			{ value: '', label: t('ai.workspacePersonal') }
		];
		for (const ws of bdgoAi.workspaces) {
			options.push({
				value: ws.workspaceId,
				label: `${ws.name ?? 'Workspace'}${ws.role ? ` · ${ws.role}` : ''}`
			});
		}
		const saved = ai.bdgo.workspaceId;
		if (saved && !bdgoAi.workspaces.some((ws) => ws.workspaceId === saved)) {
			options.push({ value: saved, label: t('ai.workspaceSaved') });
		}
		return options;
	});

	const scopes = $derived<{ key: AiPrivacyScopeKey; label: string; desc: string }[]>([
		{ key: 'shareSales', label: t('ai.scope.sales'), desc: t('ai.scope.salesDesc') },
		{ key: 'shareCatalog', label: t('ai.scope.catalog'), desc: t('ai.scope.catalogDesc') },
		{ key: 'shareInventory', label: t('ai.scope.inventory'), desc: t('ai.scope.inventoryDesc') },
		{ key: 'shareCustomers', label: t('ai.scope.customers'), desc: t('ai.scope.customersDesc') },
		{ key: 'shareFinance', label: t('ai.scope.finance'), desc: t('ai.scope.financeDesc') },
		{ key: 'shareStaff', label: t('ai.scope.staff'), desc: t('ai.scope.staffDesc') },
		{
			key: 'shareMarketplace',
			label: t('ai.scope.marketplace'),
			desc: t('ai.scope.marketplaceDesc')
		},
		{
			key: 'shareRestaurant',
			label: t('ai.scope.restaurant'),
			desc: t('ai.scope.restaurantDesc')
		},
		{
			key: 'sharePromotions',
			label: t('ai.scope.promotions'),
			desc: t('ai.scope.promotionsDesc')
		},
		{ key: 'shareObp', label: t('ai.scope.obp'), desc: t('ai.scope.obpDesc') }
	]);

	const privacyPresets = $derived<{ id: Exclude<AiPrivacyPreset, 'custom'>; label: string }[]>([
		{ id: 'minimal', label: t('ai.preset.minimal') },
		{ id: 'standard', label: t('ai.preset.standard') },
		{ id: 'everything', label: t('ai.preset.everything') }
	]);

	const needsWorkspaceMapping = $derived(bdgoAi.workspaces.length > 1 && !ai.bdgo.workspaceId);

	$effect(() => {
		if (!browser) return;
		const policy = ai.custom.storagePolicy;
		const enabled = aiSettings.enabled;
		const mode = ai.mode;
		const loggedIn = session.isAuthenticated;
		untrack(() => {
			aiSecrets.load(policy);
			if (enabled && mode === 'bdgo' && loggedIn) void bdgoAi.autoConnect();
		});
	});

	function selectWorkspace(value: string) {
		bdgoAi.mapWorkspace(value || null);
	}

	async function loadWorkspaces() {
		try {
			const list = await bdgoAi.fetchMe();
			if (list.length === 0) toast.info(t('ai.workspaceNone'));
			else toast.success(t('ai.workspaceLoaded', { n: list.length }));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : t('ai.workspaceLoadFailed'));
		}
	}

	function statusColor(): string {
		if (bdgoAi.status === 'connected') return 'bg-emerald-500';
		if (bdgoAi.status === 'connecting') return 'animate-pulse bg-amber-500';
		if (bdgoAi.status === 'auth-required') return 'bg-amber-500';
		return 'bg-(--ui-text-dimmed)';
	}

	function selectProvider(provider: CustomAiProvider) {
		const next = CUSTOM_PROVIDER_PRESETS[provider];
		aiSettings.setCustom({ provider, baseUrl: next.defaultBaseUrl, model: next.defaultModel });
		testResult = null;
	}

	function saveKey() {
		aiSecrets.setKey(ai.custom.provider, keyDraft, ai.custom.storagePolicy);
		testResult = null;
		toast.success(
			keyDraft.trim()
				? t('ai.toast.keySaved', { provider: preset.label })
				: t('ai.toast.keyCleared')
		);
	}

	function clearKey() {
		aiSecrets.clearKey(ai.custom.provider, ai.custom.storagePolicy);
		testResult = null;
		toast.info(t('ai.toast.keyCleared'));
	}

	function changeStoragePolicy(policy: SecretStoragePolicy) {
		aiSecrets.migratePolicy(policy);
		aiSettings.setCustom({ storagePolicy: policy });
	}

	async function testConnection() {
		testing = true;
		testResult = null;
		try {
			if (ai.mode === 'custom' && keyDraft !== aiSecrets.getKey(ai.custom.provider)) {
				aiSecrets.setKey(ai.custom.provider, keyDraft, ai.custom.storagePolicy);
			}
			testResult = await aiAssistant.testConnection();
		} finally {
			testing = false;
		}
	}

	async function connectBdgo() {
		const ok = await bdgoAi.autoConnect(true);
		if (ok) toast.success(t('ai.toast.connected'));
		else toast.error(bdgoAi.lastError ?? t('ai.toast.connectFailed'));
	}
</script>

<svelte:head><title>{t('common.appName')} · {t('ai.settings')}</title></svelte:head>

<div class="space-y-5">
	<PageHeader icon="lucide:sparkles" title={t('ai.settings')} description={t('ai.settingsDesc')} />

	<SettingsSection
		title={t('ai.assistant')}
		description={t('ai.assistantDesc')}
		icon="lucide:sparkles"
	>
		<SettingRow title={t('ai.enable')} description={t('ai.enableDesc')}>
			<Switch
				checked={aiSettings.enabled}
				label={t('ai.enable')}
				onCheckedChange={(v) => aiSettings.setEnabled(v)}
			/>
		</SettingRow>
		<div class="flex flex-wrap items-center gap-2 px-5 py-4">
			<Badge color={ai.mode === 'bdgo' ? 'primary' : 'info'}>{providerName}</Badge>
			{#if ai.mode === 'bdgo'}
				<Badge color={ai.bdgo.zeroRetention ? 'success' : 'warning'}>
					{ai.bdgo.zeroRetention ? t('ai.zeroRetentionOn') : t('ai.zeroRetentionOff')}
				</Badge>
				{#if bdgoAi.balanceUnits !== null}
					<Badge color="neutral">
						{Number(bdgoAi.balanceUnits).toLocaleString()}
						{t('ai.credits')}
					</Badge>
				{/if}
				{#if bdgoAi.freeTier && typeof bdgoAi.freeTier.remaining === 'number'}
					<Badge color="neutral">
						{t('ai.freeToday', {
							remaining: bdgoAi.freeTier.remaining,
							limit: bdgoAi.freeTier.limit ?? 5
						})}
					</Badge>
				{/if}
			{:else}
				<Badge color={hasKey ? 'success' : 'warning'}>
					{hasKey ? t('ai.keySet') : t('ai.keyMissing')}
				</Badge>
			{/if}
			<div class="ml-auto flex items-center gap-2">
				<Button
					color="neutral"
					variant="subtle"
					size="sm"
					icon="lucide:message-square"
					disabled={!aiSettings.enabled}
					onclick={() => aiAssistant.toggleDrawer(true)}
				>
					{t('ai.openCopilot')}
				</Button>
			</div>
		</div>
	</SettingsSection>

	<SettingsSection title={t('ai.provider')} description={t('ai.providerDesc')} icon="lucide:plug">
		<div class="grid gap-2 p-5 sm:grid-cols-2">
			<button
				type="button"
				onclick={() => {
					aiSettings.setMode('bdgo');
					testResult = null;
				}}
				class="rounded-xl border p-3 text-left transition-colors {ai.mode === 'bdgo'
					? 'border-primary-500 bg-primary-500/10'
					: 'border-(--ui-border) bg-(--ui-bg-muted) hover:border-(--ui-border-accented)'}"
			>
				<div class="flex items-center gap-2">
					<Icon name="lucide:sparkles" class="size-4 text-primary-500" />
					<span class="text-[13px] font-semibold">{t('ai.modeBdgo')}</span>
					{#if ai.mode === 'bdgo'}<Badge color="primary" class="ml-auto">{t('ai.active')}</Badge
						>{/if}
				</div>
				<p class="mt-1 text-[11.5px] text-(--ui-text-muted)">{t('ai.modeBdgoDesc')}</p>
			</button>
			<button
				type="button"
				onclick={() => {
					aiSettings.setMode('custom');
					testResult = null;
				}}
				class="rounded-xl border p-3 text-left transition-colors {ai.mode === 'custom'
					? 'border-primary-500 bg-primary-500/10'
					: 'border-(--ui-border) bg-(--ui-bg-muted) hover:border-(--ui-border-accented)'}"
			>
				<div class="flex items-center gap-2">
					<Icon name="lucide:key-round" class="size-4 text-sky-500" />
					<span class="text-[13px] font-semibold">{t('ai.modeCustom')}</span>
					{#if ai.mode === 'custom'}<Badge color="primary" class="ml-auto">{t('ai.active')}</Badge
						>{/if}
				</div>
				<p class="mt-1 text-[11.5px] text-(--ui-text-muted)">{t('ai.modeCustomDesc')}</p>
			</button>
		</div>

		{#if ai.mode === 'bdgo'}
			<div class="space-y-4 border-t border-(--ui-border-muted) px-5 py-4">
				<div
					class="flex flex-wrap items-center gap-3 rounded-lg border border-(--ui-border) bg-(--ui-bg-muted) px-3 py-2.5"
				>
					<span class="size-2.5 shrink-0 rounded-full {statusColor()}"></span>
					<div class="min-w-0 flex-1">
						<div class="text-[12.5px] font-semibold">
							{bdgoAi.status === 'connected'
								? t('ai.status.connected')
								: bdgoAi.status === 'connecting'
									? t('ai.status.connecting')
									: bdgoAi.status === 'auth-required'
										? t('ai.status.authRequired')
										: t('ai.status.local')}
						</div>
						<div class="truncate text-[11px] text-(--ui-text-dimmed)">
							{bdgoAi.lastError ??
								(session.isAuthenticated
									? t('ai.status.identityReady')
									: t('ai.status.identityMissing'))}
						</div>
					</div>
					<Badge color={ai.bdgo.workspaceId ? 'info' : 'neutral'}>
						{selectedWorkspace?.name ??
							(ai.bdgo.workspaceId ? t('ai.workspaceId') : t('ai.workspacePersonal'))}
					</Badge>
					<Button
						color="primary"
						variant="solid"
						size="sm"
						icon={bdgoAi.status === 'connecting' ? 'lucide:loader-circle' : 'lucide:plug-zap'}
						disabled={bdgoAi.status === 'connecting'}
						onclick={connectBdgo}
					>
						{bdgoAi.status === 'connected' ? t('ai.reconnect') : t('ai.connect')}
					</Button>
					{#if bdgoAi.status === 'connected'}
						<Button
							color="neutral"
							variant="subtle"
							size="sm"
							icon="lucide:zap"
							onclick={() => bdgoAi.openTopup()}
						>
							{t('ai.topup.title')}
						</Button>
					{/if}
					{#if bdgoAi.status === 'connected' || bdgoAi.session}
						<Button color="neutral" variant="ghost" size="sm" onclick={() => bdgoAi.disconnect()}>
							{t('ai.disconnect')}
						</Button>
					{/if}
				</div>

				<div class="space-y-1.5">
					<span class="text-[12px] font-semibold">{t('ai.tier')}</span>
					<div class="grid gap-2 sm:grid-cols-3">
						{#each tiers as tier (tier.id)}
							<button
								type="button"
								onclick={() => aiSettings.setBdgo({ tier: tier.id })}
								class="rounded-lg border px-3 py-2 text-left transition-colors {ai.bdgo.tier ===
								tier.id
									? 'border-primary-500 bg-primary-500/10'
									: 'border-(--ui-border) bg-(--ui-bg-muted)'}"
							>
								<div class="text-[12px] font-semibold">{tier.label}</div>
								<div class="text-[11px] text-(--ui-text-dimmed)">{tier.hint}</div>
							</button>
						{/each}
					</div>
				</div>

				<div class="space-y-1.5 rounded-lg border border-(--ui-border) bg-(--ui-bg-muted) p-3">
					<div class="flex items-center justify-between gap-2">
						<span class="text-[12px] font-semibold">{t('ai.workspaceId')}</span>
						<Button
							color="neutral"
							variant="ghost"
							size="sm"
							icon={bdgoAi.loadingMe ? 'lucide:loader-circle' : 'lucide:refresh-cw'}
							disabled={bdgoAi.status !== 'connected'}
							onclick={loadWorkspaces}
						>
							{t('ai.workspaceLoad')}
						</Button>
					</div>
					<Select
						class="w-full"
						value={ai.bdgo.workspaceId ?? ''}
						options={workspaceOptions}
						onchange={(e) => selectWorkspace(e.currentTarget.value)}
					/>
					<span class="block text-[11px] text-(--ui-text-dimmed)">{t('ai.workspaceHint')}</span>
					{#if needsWorkspaceMapping}
						<span
							class="flex items-start gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-600 dark:text-amber-400"
						>
							<Icon name="lucide:triangle-alert" class="mt-0.5 size-3 shrink-0" />
							{t('ai.workspaceChoose')}
						</span>
					{/if}
				</div>

				<SettingRow title={t('ai.zeroRetention')} description={t('ai.zeroRetentionDesc')}>
					<Switch
						checked={ai.bdgo.zeroRetention}
						label={t('ai.zeroRetention')}
						onCheckedChange={(v) => aiSettings.setBdgo({ zeroRetention: v })}
					/>
				</SettingRow>

				<button
					type="button"
					class="flex w-full items-center justify-between rounded-lg border border-(--ui-border) bg-(--ui-bg-muted) px-3 py-2 text-[11.5px] font-medium text-(--ui-text-muted)"
					onclick={() => (showAdvanced = !showAdvanced)}
				>
					<span>{t('ai.advanced')}</span>
					<Icon
						name={showAdvanced ? 'lucide:chevron-up' : 'lucide:chevron-down'}
						class="size-3.5"
					/>
				</button>
				{#if showAdvanced}
					<label class="block space-y-1" for="ai-bdgo-url">
						<span class="text-[12px] font-medium">{t('ai.baseUrl')}</span>
						<Input
							id="ai-bdgo-url"
							value={ai.bdgo.baseUrl}
							oninput={(e) => aiSettings.setBdgo({ baseUrl: e.currentTarget.value })}
							placeholder="https://ai.example.com"
						/>
					</label>
				{/if}
			</div>
		{:else}
			<div class="space-y-4 border-t border-(--ui-border-muted) px-5 py-4">
				<div class="grid gap-3 sm:grid-cols-2">
					<label class="block space-y-1" for="ai-provider">
						<span class="text-[12px] font-medium">{t('ai.providerPreset')}</span>
						<Select
							id="ai-provider"
							value={ai.custom.provider}
							options={CUSTOM_PROVIDER_LIST.map((p) => ({ value: p.id, label: p.label }))}
							onchange={(e) => selectProvider(e.currentTarget.value as CustomAiProvider)}
						/>
						<span class="text-[11px] text-(--ui-text-dimmed)">{preset.note}</span>
					</label>
					<div class="space-y-1">
						<span class="text-[12px] font-medium">{t('ai.storagePolicy')}</span>
						<div class="grid grid-cols-2 gap-2">
							<button
								type="button"
								onclick={() => changeStoragePolicy('local')}
								class="rounded-lg border px-2.5 py-2 text-[12px] font-medium transition-colors {ai
									.custom.storagePolicy === 'local'
									? 'border-primary-500 bg-primary-500/10'
									: 'border-(--ui-border) bg-(--ui-bg-muted)'}"
							>
								{t('ai.deviceOnly')}
							</button>
							<button
								type="button"
								onclick={() => changeStoragePolicy('session')}
								class="rounded-lg border px-2.5 py-2 text-[12px] font-medium transition-colors {ai
									.custom.storagePolicy === 'session'
									? 'border-primary-500 bg-primary-500/10'
									: 'border-(--ui-border) bg-(--ui-bg-muted)'}"
							>
								{t('ai.sessionOnly')}
							</button>
						</div>
						<span class="text-[11px] text-(--ui-text-dimmed)">{t('ai.storagePolicyDesc')}</span>
					</div>
				</div>

				<label class="block space-y-1" for="ai-api-key">
					<span class="flex items-center justify-between text-[12px] font-medium">
						<span>{t('ai.apiKey', { provider: preset.label })}</span>
						<span class={hasKey ? 'text-emerald-500' : 'text-(--ui-text-dimmed)'}>
							{hasKey ? t('ai.keySet') : t('ai.keyMissing')}
						</span>
					</span>
					<Input
						id="ai-api-key"
						bind:value={keyDraft}
						type={showKey ? 'text' : 'password'}
						autocomplete="off"
						placeholder={preset.keyPlaceholder}
					>
						{#snippet trailing()}
							<button
								type="button"
								class="grid size-7 place-items-center rounded-md text-(--ui-text-dimmed) hover:text-(--ui-text)"
								aria-label={showKey ? t('ai.hideKey') : t('ai.showKey')}
								onclick={() => (showKey = !showKey)}
							>
								<Icon name={showKey ? 'lucide:eye-off' : 'lucide:eye'} class="size-3.5" />
							</button>
						{/snippet}
					</Input>
				</label>
				<div class="flex flex-wrap gap-2">
					<Button color="primary" variant="solid" size="sm" icon="lucide:save" onclick={saveKey}>
						{t('ai.saveKey')}
					</Button>
					<Button
						color="neutral"
						variant="subtle"
						size="sm"
						icon="lucide:trash-2"
						disabled={!hasKey && !keyDraft}
						onclick={clearKey}
					>
						{t('ai.clearKey')}
					</Button>
				</div>

				{#if preset.corsNotice}
					<div
						class="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11.5px] text-amber-600 dark:text-amber-400"
					>
						<Icon name="lucide:triangle-alert" class="mt-0.5 size-3.5 shrink-0" />
						<span>{preset.corsNotice}</span>
					</div>
				{/if}

				<div class="grid gap-3 sm:grid-cols-2">
					<label class="block space-y-1" for="ai-custom-url">
						<span class="text-[12px] font-medium">{t('ai.baseUrl')}</span>
						<Input
							id="ai-custom-url"
							value={ai.custom.baseUrl}
							oninput={(e) => aiSettings.setCustom({ baseUrl: e.currentTarget.value })}
							placeholder="https://api.openai.com/v1"
						/>
					</label>
					<label class="block space-y-1" for="ai-custom-model">
						<span class="text-[12px] font-medium">{t('ai.model')}</span>
						<Input
							id="ai-custom-model"
							value={ai.custom.model}
							oninput={(e) => aiSettings.setCustom({ model: e.currentTarget.value })}
							placeholder={preset.defaultModel || 'model-id'}
						/>
					</label>
				</div>

				{#if preset.suggestedModels.length}
					<div class="flex flex-wrap items-center gap-1.5">
						<span class="text-[11px] text-(--ui-text-dimmed)">{t('ai.suggested')}</span>
						{#each preset.suggestedModels as model (model)}
							<button
								type="button"
								onclick={() => aiSettings.setCustom({ model })}
								class="rounded-full border px-2 py-0.5 font-mono text-[10.5px] transition-colors {ai
									.custom.model === model
									? 'border-primary-500 bg-primary-500/10 text-(--ui-text)'
									: 'border-(--ui-border) bg-(--ui-bg-muted) text-(--ui-text-muted)'}"
							>
								{model}
							</button>
						{/each}
					</div>
				{/if}

				<div class="grid gap-3 sm:grid-cols-2">
					<label class="block space-y-1" for="ai-temperature">
						<span class="text-[12px] font-medium">
							{t('ai.temperature')} ({ai.custom.temperature.toFixed(1)})
						</span>
						<input
							id="ai-temperature"
							type="range"
							min="0"
							max="1"
							step="0.1"
							value={ai.custom.temperature}
							oninput={(e) => aiSettings.setCustom({ temperature: Number(e.currentTarget.value) })}
							class="w-full accent-primary-500"
						/>
					</label>
					<label class="block space-y-1" for="ai-max-tokens">
						<span class="text-[12px] font-medium">{t('ai.maxTokens')}</span>
						<Input
							id="ai-max-tokens"
							type="number"
							min="256"
							max="8192"
							step="256"
							value={ai.custom.maxOutputTokens}
							oninput={(e) =>
								aiSettings.setCustom({
									maxOutputTokens: Math.max(256, Number(e.currentTarget.value) || 2048)
								})}
						/>
					</label>
				</div>

				<div class="flex flex-wrap items-center gap-2">
					<Button
						color="neutral"
						variant="subtle"
						size="sm"
						icon={testing ? 'lucide:loader-circle' : 'lucide:plug-zap'}
						disabled={testing}
						onclick={testConnection}
					>
						{testing ? t('ai.testing') : t('ai.test')}
					</Button>
					{#if testResult}
						<Badge color={testResult.ok ? 'success' : 'error'}>{testResult.message}</Badge>
					{/if}
				</div>
			</div>
		{/if}
	</SettingsSection>

	<SettingsSection
		title={t('ai.privacy')}
		description={t('ai.privacyDesc')}
		icon="lucide:shield-check"
	>
		<div class="flex flex-wrap items-center gap-2 px-5 py-3">
			<span class="text-[11px] font-medium text-(--ui-text-dimmed)">{t('ai.preset.label')}</span>
			{#each privacyPresets as item (item.id)}
				<button
					type="button"
					onclick={() => aiSettings.setPrivacyPreset(item.id)}
					class="rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors {ai
						.privacy.preset === item.id
						? 'border-primary-500 bg-primary-500/10 text-(--ui-text)'
						: 'border-(--ui-border) bg-(--ui-bg-muted) text-(--ui-text-muted)'}"
				>
					{item.label}
				</button>
			{/each}
			<span class="ml-auto text-[11px] text-(--ui-text-dimmed)">
				{t('ai.preset.gated')}
			</span>
		</div>
		{#each scopes as scope (scope.key)}
			<SettingRow title={scope.label} description={scope.desc}>
				<Switch
					checked={ai.privacy[scope.key]}
					label={scope.label}
					onCheckedChange={(v) => aiSettings.setPrivacy({ [scope.key]: v })}
				/>
			</SettingRow>
		{/each}
	</SettingsSection>

	<SettingsSection title={t('ai.safety')} description={t('ai.safetyDesc')} icon="lucide:lock">
		<SettingRow title={t('ai.allowReadTools')} description={t('ai.allowReadToolsDesc')}>
			<Switch
				checked={ai.safety.allowLocalReadTools}
				label={t('ai.allowReadTools')}
				onCheckedChange={(v) => aiSettings.setSafety({ allowLocalReadTools: v })}
			/>
		</SettingRow>
		<SettingRow title={t('ai.showContext')} description={t('ai.showContextDesc')}>
			<Switch
				checked={ai.safety.showContextDetails}
				label={t('ai.showContext')}
				onCheckedChange={(v) => aiSettings.setSafety({ showContextDetails: v })}
			/>
		</SettingRow>
		<SettingRow title={t('ai.allowActions')} description={t('ai.allowActionsDesc')}>
			<Switch
				checked={ai.safety.allowAiActions}
				label={t('ai.allowActions')}
				onCheckedChange={(v) => aiSettings.setSafety({ allowAiActions: v })}
			/>
		</SettingRow>
	</SettingsSection>
</div>
