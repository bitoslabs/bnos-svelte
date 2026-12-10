<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { resolve } from '$app/paths';
	import BnosMark from '$lib/components/BnosMark.svelte';
	import AiMessage from '$lib/components/ai/AiMessage.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import Icon from '$lib/components/ui/Icon.svelte';
	import Select from '$lib/components/ui/Select.svelte';
	import { aiAssistant, type AiAttachment } from '$lib/ai/assistant.svelte';
	import { aiSettings } from '$lib/ai/settings.svelte';
	import { aiSecrets, CUSTOM_PROVIDER_PRESETS } from '$lib/ai/secrets.svelte';
	import { bdgoAi } from '$lib/ai/bdgo-client.svelte';
	import { session } from '$nostr/session.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { t } from '$lib/i18n/i18n.svelte';

	let prompt = $state('');
	let chatEl = $state<HTMLDivElement | null>(null);
	let resultEl = $state<HTMLDivElement | null>(null);
	let composerEl = $state<HTMLTextAreaElement | null>(null);
	let selectedArtifactId = $state<string | null>(null);
	let mobileView = $state<'result' | 'chat'>('result');
	let attachments = $state<AiAttachment[]>([]);
	let fileInput = $state<HTMLInputElement | null>(null);
	let cameraInput = $state<HTMLInputElement | null>(null);

	const mode = $derived(aiSettings.state.mode);
	const providerLabel = $derived(
		mode === 'bdgo'
			? t('ai.modeBdgo')
			: CUSTOM_PROVIDER_PRESETS[aiSettings.state.custom.provider].label
	);
	const statusText = $derived.by(() => {
		if (mode === 'custom') {
			return aiSecrets.hasKey(aiSettings.state.custom.provider)
				? t('ai.status.customReady')
				: t('ai.status.customNoKey');
		}
		if (bdgoAi.status === 'connected') return t('ai.status.connected');
		if (bdgoAi.status === 'connecting') return t('ai.status.connecting');
		if (bdgoAi.status === 'auth-required') return t('ai.status.authRequired');
		if (bdgoAi.status === 'offline' || bdgoAi.status === 'error') return t('ai.status.offline');
		return t('ai.status.local');
	});

	const artifacts = $derived(
		aiAssistant.messages.filter((m) => m.role === 'assistant' && m.content.trim().length > 0)
	);
	const latestArtifact = $derived(artifacts.length ? artifacts[artifacts.length - 1] : null);
	const activeArtifact = $derived(
		selectedArtifactId
			? (artifacts.find((artifact) => artifact.id === selectedArtifactId) ?? latestArtifact)
			: latestArtifact
	);
	const artifactOptions = $derived(
		artifacts.map((artifact, index) => ({
			value: artifact.id,
			label: t('ai.full.resultN', { n: index + 1 })
		}))
	);
	const activeQuestion = $derived.by(() => {
		if (!activeArtifact) return '';
		const index = aiAssistant.messages.findIndex((m) => m.id === activeArtifact.id);
		for (let i = index - 1; i >= 0; i -= 1) {
			const message = aiAssistant.messages[i];
			if (message.role === 'user') return message.content;
		}
		return '';
	});
	const quickPrompts = $derived([
		{ icon: 'lucide:bar-chart-3', label: t('ai.quick.sales'), prompt: t('ai.suggest.summary') },
		{
			icon: 'lucide:package-search',
			label: t('ai.quick.restock'),
			prompt: t('ai.suggest.restock')
		},
		{ icon: 'lucide:trophy', label: t('ai.quick.top'), prompt: t('ai.suggest.topSellers') },
		{ icon: 'lucide:badge-percent', label: t('ai.quick.promo'), prompt: t('ai.suggest.promo') }
	]);

	onMount(() => {
		aiAssistant.toggleDrawer(false);
		aiSecrets.load(aiSettings.state.custom.storagePolicy);
		if (aiSettings.state.mode === 'bdgo' && aiSettings.enabled && session.isAuthenticated) {
			void bdgoAi.autoConnect();
		}
		void tick().then(() => composerEl?.focus());
	});

	$effect(() => {
		void aiAssistant.messages.length;
		void aiAssistant.busy;
		void aiAssistant.messages.reduce((total, message) => total + message.content.length, 0);
		void tick().then(() => {
			if (chatEl) chatEl.scrollTop = chatEl.scrollHeight;
		});
	});

	$effect(() => {
		const streaming = activeArtifact?.streaming === true;
		void activeArtifact?.content;
		void tick().then(() => {
			if (streaming && resultEl) resultEl.scrollTop = resultEl.scrollHeight;
		});
	});

	function statusDot(): string {
		if (mode === 'custom') {
			return aiSecrets.hasKey(aiSettings.state.custom.provider) ? 'bg-emerald-500' : 'bg-amber-500';
		}
		if (bdgoAi.status === 'connected') return 'bg-emerald-500';
		if (bdgoAi.status === 'connecting') return 'bg-amber-500';
		if (bdgoAi.status === 'auth-required') return 'bg-amber-500';
		if (bdgoAi.status === 'offline' || bdgoAi.status === 'error') return 'bg-red-500';
		return 'bg-(--ui-text-dimmed)';
	}

	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter' && !event.shiftKey) {
			event.preventDefault();
			void send();
		}
	}

	async function send(text?: string) {
		const value = (text ?? prompt).trim();
		if (!value && attachments.length === 0) return;
		const files = attachments;
		attachments = [];
		if (!text) prompt = '';
		// Follow the fresh answer instead of keeping an older artifact pinned.
		selectedArtifactId = null;
		// On phones the two panes are tabs; surface the streaming result.
		if (typeof window !== 'undefined' && window.innerWidth < 1024) mobileView = 'result';
		await aiAssistant.sendMessage(value, files);
	}

	async function onFiles(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const files = Array.from(input.files ?? []);
		input.value = '';
		for (const file of files.slice(0, 3)) {
			if (!file.type.startsWith('image/')) {
				toast.warning(t('ai.attach.imageOnly'));
				continue;
			}
			if (file.size > 6 * 1024 * 1024) {
				toast.warning(t('ai.attach.tooLarge', { name: file.name }));
				continue;
			}
			const dataUrl = await readDataUrl(file);
			attachments = [
				...attachments,
				{
					id: `att_${Date.now().toString(36)}_${attachments.length}`,
					kind: 'image',
					name: file.name,
					mimeType: file.type || 'image/jpeg',
					sizeBytes: file.size,
					dataUrl
				}
			];
		}
	}

	function readDataUrl(file: File): Promise<string> {
		return new Promise((resolveFile, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolveFile(String(reader.result ?? ''));
			reader.onerror = () => reject(reader.error);
			reader.readAsDataURL(file);
		});
	}

	function removeAttachment(id: string) {
		attachments = attachments.filter((attachment) => attachment.id !== id);
	}

	function setMobileView(view: 'result' | 'chat') {
		mobileView = view;
		if (view === 'chat') void tick().then(() => composerEl?.focus());
	}

	function newChat() {
		aiAssistant.clearChat();
		selectedArtifactId = null;
		prompt = '';
		setMobileView('result');
		void tick().then(() => composerEl?.focus());
	}

	function selectArtifact(id: string) {
		selectedArtifactId = id === latestArtifact?.id ? null : id;
	}

	async function copyArtifact() {
		if (!activeArtifact) return;
		try {
			await navigator.clipboard.writeText(activeArtifact.content);
			toast.success(t('ai.full.copied'));
		} catch {
			/* clipboard unavailable */
		}
	}

	function downloadArtifact() {
		if (!activeArtifact) return;
		const blob = new Blob([activeArtifact.content], { type: 'text/markdown;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const anchor = document.createElement('a');
		anchor.href = url;
		anchor.download = 'bnos-ai-result.md';
		anchor.click();
		URL.revokeObjectURL(url);
	}

	async function connectBdgo() {
		const ok = await bdgoAi.autoConnect(true);
		if (!ok) toast.error(bdgoAi.lastError ?? t('ai.toast.connectFailed'));
	}
</script>

<svelte:head><title>{t('common.appName')} · {t('ai.full.title')}</title></svelte:head>

<div class="space-y-4">
	<header class="page-header flex flex-wrap items-center gap-3">
		<div
			class="page-header-icon grid size-10 shrink-0 place-items-center rounded-xl bg-primary-500/10"
		>
			<BnosMark class="size-6" />
		</div>
		<div class="min-w-0 flex-1">
			<h2 class="font-display text-[16px] font-semibold tracking-tight">{t('ai.full.title')}</h2>
			<p class="mt-0.5 flex items-center gap-1.5 text-[12px] text-(--ui-text-muted)">
				<span class="size-1.5 shrink-0 rounded-full {statusDot()}"></span>
				<span class="truncate">{statusText} · {providerLabel}</span>
			</p>
		</div>
		<div class="flex flex-wrap items-center justify-end gap-2">
			{#if mode === 'bdgo' && bdgoAi.balanceUnits !== null}
				<Badge color="neutral">
					{Number(bdgoAi.balanceUnits).toLocaleString()}
					{t('ai.credits')}
				</Badge>
			{/if}
			{#if mode === 'bdgo' && bdgoAi.status !== 'connected'}
				<Button
					color="primary"
					variant="subtle"
					size="sm"
					icon="lucide:plug-zap"
					onclick={connectBdgo}
				>
					{t('ai.connect')}
				</Button>
			{/if}
			<Button color="neutral" variant="subtle" size="sm" icon="lucide:plus" onclick={newChat}>
				{t('ai.full.newChat')}
			</Button>
			<Button
				color="neutral"
				variant="ghost"
				size="sm"
				icon="lucide:settings"
				href={resolve('/settings/ai')}
			>
				{t('common.settings')}
			</Button>
		</div>
	</header>

	<div class="flex gap-1 rounded-xl border border-(--ui-border) bg-(--ui-bg-muted) p-1 lg:hidden">
		<button
			type="button"
			class="flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-semibold transition-colors {mobileView ===
			'result'
				? 'bg-(--ui-bg-elevated) text-(--ui-text) shadow-sm'
				: 'text-(--ui-text-muted)'}"
			onclick={() => setMobileView('result')}
		>
			<Icon name="lucide:panel-left" class="size-3.5" />
			{t('ai.full.result')}
			{#if latestArtifact?.streaming}
				<span class="size-1.5 animate-pulse rounded-full bg-primary-500"></span>
			{/if}
		</button>
		<button
			type="button"
			class="flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-semibold transition-colors {mobileView ===
			'chat'
				? 'bg-(--ui-bg-elevated) text-(--ui-text) shadow-sm'
				: 'text-(--ui-text-muted)'}"
			onclick={() => setMobileView('chat')}
		>
			<Icon name="lucide:message-square" class="size-3.5" />
			{t('ai.full.chat')}
		</button>
	</div>

	<div
		class="surface-card grid min-h-0 overflow-hidden lg:h-[calc(100dvh-11rem)] lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_minmax(0,1fr)]"
	>
		<!-- Shared desktop toolbar: one clean border-bottom across both panes -->
		<div
			class="hidden border-b border-(--ui-border-muted) lg:col-span-2 lg:grid lg:grid-cols-[minmax(0,1fr)_22rem]"
		>
			<div class="flex min-w-0 flex-wrap items-center gap-2 px-4 py-2.5">
				<div class="flex min-w-0 flex-1 items-center gap-2">
					<span class="text-[12.5px] font-semibold text-(--ui-text)">
						{t('ai.full.result')}
					</span>
					{#if activeQuestion}
						<span class="max-w-[46ch] truncate text-[11px] text-(--ui-text-dimmed)">
							· {activeQuestion}
						</span>
					{/if}
				</div>
				{#if latestArtifact?.streaming}
					<Badge color="info">{t('ai.full.streaming')}</Badge>
				{/if}
				{#if selectedArtifactId && selectedArtifactId !== latestArtifact?.id}
					<button
						type="button"
						class="rounded-full border border-primary-500/30 bg-primary-500/10 px-2 py-0.5 text-[10.5px] font-semibold text-primary-600 dark:text-primary-400"
						onclick={() => (selectedArtifactId = null)}
					>
						{t('ai.full.latest')}
					</button>
				{/if}
				<div class="ml-auto flex shrink-0 items-center gap-1.5">
					{#if artifacts.length > 1}
						<Select
							class="w-36"
							size="sm"
							value={selectedArtifactId ?? latestArtifact?.id ?? ''}
							options={artifactOptions}
							onchange={(e) => selectArtifact(e.currentTarget.value)}
						/>
					{/if}
					<button
						type="button"
						class="grid size-8 place-items-center rounded-lg text-(--ui-text-dimmed) transition-colors hover:bg-(--ui-bg-accented) hover:text-(--ui-text) disabled:opacity-40"
						aria-label={t('ai.full.copy')}
						title={t('ai.full.copy')}
						disabled={!activeArtifact}
						onclick={copyArtifact}
					>
						<Icon name="lucide:copy" class="size-4" />
					</button>
					<button
						type="button"
						class="grid size-8 place-items-center rounded-lg text-(--ui-text-dimmed) transition-colors hover:bg-(--ui-bg-accented) hover:text-(--ui-text) disabled:opacity-40"
						aria-label={t('ai.full.download')}
						title={t('ai.full.download')}
						disabled={!activeArtifact}
						onclick={downloadArtifact}
					>
						<Icon name="lucide:download" class="size-4" />
					</button>
				</div>
			</div>
			<div
				class="flex items-center justify-between gap-2 border-l border-(--ui-border-muted) px-4 py-2.5"
			>
				<span class="text-[12.5px] font-semibold text-(--ui-text)">{t('ai.full.chat')}</span>
				<div class="flex items-center gap-1.5">
					<span class="size-2 shrink-0 rounded-full {statusDot()}"></span>
					<span class="truncate text-[11px] text-(--ui-text-dimmed)">{statusText}</span>
				</div>
			</div>
		</div>

		<!-- Main result / artifact -->
		<section
			class="min-h-[22rem] min-w-0 flex-col lg:flex lg:min-h-0 {mobileView === 'result'
				? 'flex'
				: 'hidden'}"
		>
			<div
				class="flex flex-wrap items-center gap-2 border-b border-(--ui-border-muted) px-4 py-2.5 lg:hidden"
			>
				<div class="min-w-0">
					<div class="flex items-center gap-2">
						<span class="text-[12.5px] font-semibold text-(--ui-text)">
							{t('ai.full.result')}
						</span>
						{#if activeQuestion}
							<span
								class="hidden max-w-[36ch] truncate text-[11px] text-(--ui-text-dimmed) sm:inline"
							>
								· {activeQuestion}
							</span>
						{/if}
					</div>
				</div>
				{#if latestArtifact?.streaming}
					<Badge color="info">{t('ai.full.streaming')}</Badge>
				{/if}
				{#if selectedArtifactId && selectedArtifactId !== latestArtifact?.id}
					<button
						type="button"
						class="rounded-full border border-primary-500/30 bg-primary-500/10 px-2 py-0.5 text-[10.5px] font-semibold text-primary-600 dark:text-primary-400"
						onclick={() => (selectedArtifactId = null)}
					>
						{t('ai.full.latest')}
					</button>
				{/if}
				<div class="ml-auto flex items-center gap-1.5">
					{#if artifacts.length > 1}
						<Select
							class="w-36"
							size="sm"
							value={selectedArtifactId ?? latestArtifact?.id ?? ''}
							options={artifactOptions}
							onchange={(e) => selectArtifact(e.currentTarget.value)}
						/>
					{/if}
					<button
						type="button"
						class="grid size-8 place-items-center rounded-lg text-(--ui-text-dimmed) transition-colors hover:bg-(--ui-bg-accented) hover:text-(--ui-text) disabled:opacity-40"
						aria-label={t('ai.full.copy')}
						title={t('ai.full.copy')}
						disabled={!activeArtifact}
						onclick={copyArtifact}
					>
						<Icon name="lucide:copy" class="size-4" />
					</button>
					<button
						type="button"
						class="grid size-8 place-items-center rounded-lg text-(--ui-text-dimmed) transition-colors hover:bg-(--ui-bg-accented) hover:text-(--ui-text) disabled:opacity-40"
						aria-label={t('ai.full.download')}
						title={t('ai.full.download')}
						disabled={!activeArtifact}
						onclick={downloadArtifact}
					>
						<Icon name="lucide:download" class="size-4" />
					</button>
				</div>
			</div>

			<div bind:this={resultEl} class="min-h-0 flex-1 overflow-y-auto p-5">
				{#if activeArtifact}
					<div class="mx-auto max-w-3xl">
						<AiMessage content={activeArtifact.content} size="lg" />
						{#if latestArtifact?.streaming && activeArtifact.id === latestArtifact.id}
							<span class="mt-1 inline-block h-4 w-0.5 animate-pulse bg-primary-500 align-middle"
							></span>
						{/if}
					</div>
				{:else}
					<div class="flex h-full flex-col items-center justify-center text-center">
						<div class="mb-3 grid size-14 place-items-center rounded-2xl bg-primary-500/10">
							<BnosMark class="size-8" />
						</div>
						<h3 class="font-display text-[15px] font-semibold">{t('ai.full.emptyTitle')}</h3>
						<p class="mt-1 max-w-sm text-[12px] text-(--ui-text-muted)">
							{t('ai.full.emptyDesc')}
						</p>
						<div class="mt-4 grid w-full max-w-md grid-cols-2 gap-2">
							{#each quickPrompts as item (item.label)}
								<button
									type="button"
									class="flex min-h-9 items-center gap-2 rounded-xl border border-(--ui-border) bg-(--ui-bg-muted) px-2.5 py-2 text-left text-[11.5px] leading-snug font-medium text-(--ui-text-muted) transition-colors hover:border-primary-500/40 hover:text-(--ui-text)"
									onclick={() => void send(item.prompt)}
								>
									<Icon name={item.icon} class="size-3.5 shrink-0 text-primary-500" />
									<span class="min-w-0">{item.label}</span>
								</button>
							{/each}
						</div>
					</div>
				{/if}
			</div>
		</section>

		<!-- Streaming chat side panel -->
		<aside
			class="min-h-[26rem] min-w-0 flex-col border-t border-(--ui-border-muted) lg:flex lg:min-h-0 lg:border-t-0 lg:border-l {mobileView ===
			'chat'
				? 'flex'
				: 'hidden'}"
		>
			<div
				class="flex items-center justify-between gap-2 border-b border-(--ui-border-muted) px-4 py-2.5 lg:hidden"
			>
				<span class="text-[12.5px] font-semibold text-(--ui-text)">{t('ai.full.chat')}</span>
				<div class="flex items-center gap-1.5">
					<span class="size-2 shrink-0 rounded-full {statusDot()}"></span>
					<span class="truncate text-[11px] text-(--ui-text-dimmed)">{statusText}</span>
				</div>
			</div>

			<div bind:this={chatEl} class="min-h-0 flex-1 overflow-y-auto px-4 py-3">
				{#if aiAssistant.messages.length === 0}
					<div class="flex h-full flex-col items-center justify-center px-2 text-center">
						<div class="mb-2 grid size-10 place-items-center rounded-xl bg-primary-500/10">
							<BnosMark class="size-6" />
						</div>
						<p class="text-[12px] font-semibold text-(--ui-text)">
							{t('ai.full.chatEmptyTitle')}
						</p>
						<p class="mt-1 text-[11px] text-(--ui-text-dimmed)">{t('ai.full.chatEmpty')}</p>
					</div>
				{:else}
					<div class="space-y-3.5">
						{#each aiAssistant.messages as message (message.id)}
							{#if message.role === 'user'}
								<div class="flex justify-end">
									<div
										class="max-w-[88%] rounded-2xl rounded-br-md bg-primary-500 px-3 py-2 text-[12.5px] text-white"
									>
										{#if message.attachments?.length}
											<div class="mb-1.5 flex flex-wrap gap-1.5">
												{#each message.attachments as image (image.id)}
													<img
														src={image.dataUrl}
														alt={image.name}
														class="size-14 rounded-lg border border-white/30 object-cover"
													/>
												{/each}
											</div>
										{/if}
										<p class="whitespace-pre-line">{message.content}</p>
									</div>
								</div>
							{:else}
								<div class="flex gap-2">
									<div
										class="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-primary-500/10"
									>
										<BnosMark class="size-4" />
									</div>
									<div class="min-w-0 flex-1">
										{#if message.content}
											<AiMessage content={message.content} size="sm" />
										{:else}
											<div
												class="flex items-center gap-1.5 py-1 text-[11px] text-(--ui-text-dimmed)"
											>
												<span class="size-1.5 animate-pulse rounded-full bg-primary-500"></span>
												<span
													class="size-1.5 animate-pulse rounded-full bg-primary-500 [animation-delay:120ms]"
												></span>
												<span
													class="size-1.5 animate-pulse rounded-full bg-primary-500 [animation-delay:240ms]"
												></span>
											</div>
										{/if}
										{#if message.streaming && message.content}
											<span
												class="ml-0.5 inline-block h-3 w-0.5 animate-pulse bg-primary-500 align-middle"
											></span>
										{/if}
									</div>
								</div>
							{/if}
						{/each}
						{#if aiAssistant.busy && aiAssistant.messages[aiAssistant.messages.length - 1]?.role === 'user'}
							<div class="flex gap-2">
								<div
									class="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-primary-500/10"
								>
									<BnosMark class="size-4" />
								</div>
								<div class="flex items-center gap-1.5 py-1">
									<span class="size-1.5 animate-pulse rounded-full bg-primary-500"></span>
									<span
										class="size-1.5 animate-pulse rounded-full bg-primary-500 [animation-delay:120ms]"
									></span>
									<span
										class="size-1.5 animate-pulse rounded-full bg-primary-500 [animation-delay:240ms]"
									></span>
								</div>
							</div>
						{/if}
					</div>
				{/if}
			</div>

			<div class="border-t border-(--ui-border-muted) p-3">
				{#if attachments.length}
					<div class="mb-2 flex flex-wrap gap-2">
						{#each attachments as image (image.id)}
							<div class="relative">
								<img
									src={image.dataUrl}
									alt={image.name}
									class="size-14 rounded-lg border border-(--ui-border) object-cover"
								/>
								<button
									type="button"
									class="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full bg-(--tone-error-text) text-white"
									aria-label={t('common.remove')}
									onclick={() => removeAttachment(image.id)}
								>
									<Icon name="lucide:x" class="size-3" />
								</button>
							</div>
						{/each}
					</div>
				{/if}
				<div
					class="rounded-2xl border border-(--ui-border) bg-(--ui-bg-muted) transition-colors focus-within:border-primary-500/50"
				>
					<textarea
						bind:this={composerEl}
						bind:value={prompt}
						onkeydown={onKeydown}
						rows="2"
						aria-label={t('ai.placeholder')}
						placeholder={t('ai.placeholder')}
						class="block max-h-28 w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-[13px] text-(--ui-text) placeholder:text-(--ui-text-dimmed) focus:outline-none"
					></textarea>
					<div class="flex items-center gap-1 px-1.5 pb-1.5">
						<button
							type="button"
							class="grid size-8 shrink-0 place-items-center rounded-lg text-(--ui-text-dimmed) transition-colors hover:bg-(--ui-bg-accented) hover:text-(--ui-text)"
							aria-label={t('ai.attach.image')}
							title={t('ai.attach.image')}
							onclick={() => fileInput?.click()}
						>
							<Icon name="lucide:image" class="size-4" />
						</button>
						<button
							type="button"
							class="grid size-8 shrink-0 place-items-center rounded-lg text-(--ui-text-dimmed) transition-colors hover:bg-(--ui-bg-accented) hover:text-(--ui-text)"
							aria-label={t('ai.camera')}
							title={t('ai.camera')}
							onclick={() => cameraInput?.click()}
						>
							<Icon name="lucide:camera" class="size-4" />
						</button>
						<span class="ml-1 min-w-0 flex-1 truncate text-[10px] text-(--ui-text-dimmed)">
							{t('ai.disclaimer')}
						</span>
						<button
							type="button"
							class="grid size-8 shrink-0 place-items-center rounded-full bg-primary-500 text-white transition-opacity hover:opacity-90 disabled:opacity-40"
							aria-label={t('ai.send')}
							disabled={aiAssistant.busy || (!prompt.trim() && attachments.length === 0)}
							onclick={() => void send()}
						>
							<Icon
								name={aiAssistant.busy ? 'lucide:loader-circle' : 'lucide:arrow-up'}
								class="size-3.5 {aiAssistant.busy ? 'animate-spin' : ''}"
							/>
						</button>
					</div>
				</div>
				<input
					bind:this={fileInput}
					type="file"
					accept="image/*"
					class="hidden"
					aria-label={t('ai.attach.image')}
					onchange={onFiles}
				/>
				<input
					bind:this={cameraInput}
					type="file"
					accept="image/*"
					capture="environment"
					class="hidden"
					aria-label={t('ai.camera')}
					onchange={onFiles}
				/>
			</div>
		</aside>
	</div>
</div>
