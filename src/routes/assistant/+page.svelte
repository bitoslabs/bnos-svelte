<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { resolve } from '$app/paths';
	import BnosMark from '$lib/components/BnosMark.svelte';
	import AiMessage from '$lib/components/ai/AiMessage.svelte';
	import AiArtifactsPanel from '$lib/components/ai/AiArtifactsPanel.svelte';
	import AiSessionList from '$lib/components/ai/AiSessionList.svelte';
	import AiActionList from '$lib/components/ai/AiActionList.svelte';
	import { extractAiArtifacts } from '$lib/ai/artifacts';
	import Button from '$lib/components/ui/Button.svelte';
	import Badge from '$lib/components/ui/Badge.svelte';
	import Icon from '$lib/components/ui/Icon.svelte';
	import { aiAssistant, type AiAttachment } from '$lib/ai/assistant.svelte';
	import { aiSettings } from '$lib/ai/settings.svelte';
	import { aiSecrets, CUSTOM_PROVIDER_PRESETS } from '$lib/ai/secrets.svelte';
	import { bdgoAi } from '$lib/ai/bdgo-client.svelte';
	import { session } from '$nostr/session.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { formatChatTime, formatDateTime } from '$lib/utils/format';
	import { t } from '$lib/i18n/i18n.svelte';

	let prompt = $state('');
	let chatEl = $state<HTMLDivElement | null>(null);
	let composerEl = $state<HTMLTextAreaElement | null>(null);
	let gridEl = $state<HTMLDivElement | null>(null);
	let mobileView = $state<'artifacts' | 'chat'>('chat');
	let attachments = $state<AiAttachment[]>([]);
	let fileInput = $state<HTMLInputElement | null>(null);
	let cameraInput = $state<HTMLInputElement | null>(null);

	const CHAT_W_KEY = 'bnos.ai.chatWidth';
	const CHAT_W_MIN = 280;
	const ARTIFACTS_W_MIN = 320;
	let chatWidth = $state(352);
	let resizing = $state(false);
	let historyOpen = $state(false);
	let copiedId = $state<string | null>(null);
	let recallIndex = -1;
	let draftBeforeRecall = '';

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

	const viewArtifacts = $derived(extractAiArtifacts(aiAssistant.messages));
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
		aiAssistant.init();
		aiAssistant.toggleDrawer(false);
		const saved = Number(localStorage.getItem(CHAT_W_KEY));
		if (Number.isFinite(saved) && saved >= CHAT_W_MIN) chatWidth = saved;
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

	function navHistory(event: KeyboardEvent): boolean {
		if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false;
		const history = aiAssistant.promptHistory;
		if (!history.length) return false;
		const textarea = event.currentTarget as HTMLTextAreaElement | null;
		const inRecall = recallIndex >= 0 && prompt === history[recallIndex];
		const atStart =
			inRecall || !prompt || (textarea?.selectionStart === 0 && textarea?.selectionEnd === 0);
		if (event.key === 'ArrowUp') {
			if (recallIndex === -1 && !atStart) return false;
			if (recallIndex === -1) draftBeforeRecall = prompt;
			if (recallIndex >= history.length - 1) return false;
			recallIndex += 1;
			prompt = history[recallIndex];
		} else {
			if (recallIndex === -1) return false;
			recallIndex -= 1;
			prompt = recallIndex === -1 ? draftBeforeRecall : history[recallIndex];
		}
		void tick().then(() => {
			if (composerEl) composerEl.setSelectionRange(prompt.length, prompt.length);
		});
		return true;
	}

	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter' && !event.shiftKey) {
			event.preventDefault();
			recallIndex = -1;
			void send();
		} else if (navHistory(event)) {
			event.preventDefault();
		}
	}

	async function send(text?: string) {
		const value = (text ?? prompt).trim();
		if (!value && attachments.length === 0) return;
		const files = attachments;
		attachments = [];
		recallIndex = -1;
		draftBeforeRecall = '';
		if (!text) prompt = '';
		// On phones the two panes are tabs; keep the streaming chat in view.
		if (typeof window !== 'undefined' && window.innerWidth < 1024) mobileView = 'chat';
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

	function setMobileView(view: 'artifacts' | 'chat') {
		mobileView = view;
		if (view === 'chat') void tick().then(() => composerEl?.focus());
	}

	function newChat() {
		aiAssistant.clearChat();
		prompt = '';
		recallIndex = -1;
		historyOpen = false;
		setMobileView('chat');
		void tick().then(() => composerEl?.focus());
	}

	async function copyMessage(id: string, content: string) {
		if (!content) return;
		try {
			await navigator.clipboard.writeText(content);
			copiedId = id;
			setTimeout(() => {
				if (copiedId === id) copiedId = null;
			}, 1600);
		} catch {
			/* clipboard unavailable */
		}
	}

	function jumpToMessage(id: string) {
		setMobileView('chat');
		void tick().then(() =>
			document
				.getElementById(`ai-msg-${id}`)
				?.scrollIntoView({ behavior: 'smooth', block: 'center' })
		);
	}

	function clampChatWidth(next: number, containerWidth: number): number {
		const max = Math.max(CHAT_W_MIN, containerWidth - ARTIFACTS_W_MIN);
		return Math.round(Math.min(Math.max(next, CHAT_W_MIN), max));
	}

	function saveChatWidth() {
		try {
			localStorage.setItem(CHAT_W_KEY, String(chatWidth));
		} catch {
			/* storage unavailable */
		}
	}

	function startResize(event: PointerEvent) {
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		const rect = gridEl?.getBoundingClientRect();
		if (!rect) return;
		event.preventDefault();
		const target = event.currentTarget as HTMLElement;
		resizing = true;
		target.setPointerCapture(event.pointerId);

		const onMove = (moveEvent: PointerEvent) => {
			chatWidth = clampChatWidth(rect.right - moveEvent.clientX, rect.width);
		};
		const onUp = () => {
			resizing = false;
			target.releasePointerCapture(event.pointerId);
			target.removeEventListener('pointermove', onMove);
			target.removeEventListener('pointerup', onUp);
			target.removeEventListener('pointercancel', onUp);
			saveChatWidth();
		};

		target.addEventListener('pointermove', onMove);
		target.addEventListener('pointerup', onUp);
		target.addEventListener('pointercancel', onUp);
	}

	function resizeKeydown(event: KeyboardEvent) {
		const step = event.shiftKey ? 48 : 16;
		const rect = gridEl?.getBoundingClientRect();
		const width = rect?.width ?? chatWidth + ARTIFACTS_W_MIN;
		if (event.key === 'ArrowLeft') {
			event.preventDefault();
			chatWidth = clampChatWidth(chatWidth + step, width);
		} else if (event.key === 'ArrowRight') {
			event.preventDefault();
			chatWidth = clampChatWidth(chatWidth - step, width);
		} else {
			return;
		}
		saveChatWidth();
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
			<Button
				color="neutral"
				variant="subtle"
				size="sm"
				icon="lucide:history"
				onclick={() => (historyOpen = !historyOpen)}
			>
				{t('ai.sessions.title')}
			</Button>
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
			'artifacts'
				? 'bg-(--ui-bg-elevated) text-(--ui-text) shadow-sm'
				: 'text-(--ui-text-muted)'}"
			onclick={() => setMobileView('artifacts')}
		>
			<Icon name="lucide:layers" class="size-3.5" />
			{t('ai.artifacts')}
			{#if viewArtifacts.length}
				<span
					class="rounded-full bg-primary-500/15 px-1.5 text-[9px] font-bold text-primary-600 dark:text-primary-400"
					>{viewArtifacts.length}</span
				>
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
		bind:this={gridEl}
		class="surface-card relative grid min-h-0 overflow-hidden lg:h-[calc(100dvh-11rem)] lg:grid-cols-[minmax(0,1fr)_var(--chat-w,22rem)] {resizing
			? 'select-none'
			: ''}"
		style="--chat-w: {chatWidth}px"
	>
		<!-- Artifacts (charts & tables extracted from answers) -->
		<section
			class="min-h-[22rem] min-w-0 flex-col lg:flex lg:min-h-0 {mobileView === 'artifacts'
				? 'flex'
				: 'hidden'}"
		>
			<AiArtifactsPanel
				artifacts={viewArtifacts}
				class="min-h-0 flex-1"
				flush
				onJump={jumpToMessage}
			/>
		</section>

		<!-- Chat -->
		<aside
			class="min-h-[26rem] min-w-0 flex-col border-t border-(--ui-border-muted) lg:flex lg:min-h-0 lg:border-t-0 lg:border-l {mobileView ===
			'chat'
				? 'flex'
				: 'hidden'}"
		>
			<div
				class="flex items-center justify-between gap-2 border-b border-(--ui-border-muted) px-4 py-2.5"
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
						{#if aiAssistant.promptHistory.length}
							<div class="mt-4 w-full max-w-md">
								<p
									class="mb-1.5 text-left text-[10px] font-semibold tracking-wide text-(--ui-text-dimmed) uppercase"
								>
									{t('ai.recent')}
								</p>
								<div class="flex flex-col gap-1.5">
									{#each aiAssistant.promptHistory.slice(0, 3) as item, i (i)}
										<button
											type="button"
											class="truncate rounded-lg border border-(--ui-border) bg-(--ui-bg-muted) px-2.5 py-1.5 text-left text-[11.5px] text-(--ui-text-muted) transition-colors hover:border-primary-500/40 hover:text-(--ui-text)"
											onclick={() => {
												prompt = item;
												recallIndex = -1;
												void tick().then(() => composerEl?.focus());
											}}
										>
											{item}
										</button>
									{/each}
								</div>
							</div>
						{/if}
					</div>
				{:else}
					<div class="space-y-3.5">
						{#each aiAssistant.messages as message (message.id)}
							{#if message.role === 'user'}
								<div id={`ai-msg-${message.id}`} class="flex scroll-mt-24 justify-end">
									<div
										class="max-w-[88%] rounded-2xl rounded-br-md bg-primary-500 px-3 py-2 text-[12.5px] text-white"
									>
										{#if message.attachments?.length}
											<div class="mb-1.5 flex flex-wrap gap-1.5">
												{#each message.attachments as image (image.id)}
													{#if image.dataUrl}
														<img
															src={image.dataUrl}
															alt={image.name}
															class="size-14 rounded-lg border border-white/30 object-cover"
														/>
													{:else}
														<span
															class="inline-flex items-center gap-1 rounded-lg bg-black/20 px-2 py-1 text-[10px]"
														>
															<Icon name="lucide:image" class="size-3" />
															{image.name}
														</span>
													{/if}
												{/each}
											</div>
										{/if}
										<p class="whitespace-pre-line">{message.content}</p>
										<div class="mt-1 flex items-center justify-end gap-2">
											<button
												type="button"
												class="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-[10px] text-white/70 transition-colors hover:bg-white/15 hover:text-white"
												aria-label={copiedId === message.id ? t('common.copied') : t('common.copy')}
												title={copiedId === message.id ? t('common.copied') : t('common.copy')}
												onclick={() => void copyMessage(message.id, message.content)}
											>
												<Icon
													name={copiedId === message.id ? 'lucide:check' : 'lucide:copy'}
													class="size-3"
												/>
												{copiedId === message.id ? t('common.copied') : t('common.copy')}
											</button>
											<time
												class="text-[10px] text-white/70"
												datetime={message.createdAt}
												title={formatDateTime(message.createdAt)}
												>{formatChatTime(message.createdAt)}</time
											>
										</div>
									</div>
								</div>
							{:else}
								<div id={`ai-msg-${message.id}`} class="flex scroll-mt-24 gap-2">
									<div
										class="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-primary-500/10"
									>
										<BnosMark class="size-4" />
									</div>
									<div class="min-w-0 flex-1">
										{#if message.content}
											<AiMessage content={message.content} size="sm" />
										{:else if message.streaming}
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
										{#if message.actions?.length}
											<AiActionList messageId={message.id} actions={message.actions} />
										{/if}
										{#if message.streaming && message.content}
											<span
												class="ml-0.5 inline-block h-3 w-0.5 animate-pulse bg-primary-500 align-middle"
											></span>
										{/if}
										{#if message.content && !message.streaming}
											<div class="mt-1 flex items-center gap-2">
												<time
													class="text-[10px] text-(--ui-text-dimmed)"
													datetime={message.createdAt}
													title={formatDateTime(message.createdAt)}
													>{formatChatTime(message.createdAt)}</time
												>
												<button
													type="button"
													class="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-[10px] text-(--ui-text-dimmed) transition-colors hover:bg-(--ui-bg-accented) hover:text-(--ui-text)"
													aria-label={copiedId === message.id
														? t('common.copied')
														: t('common.copy')}
													title={copiedId === message.id ? t('common.copied') : t('common.copy')}
													onclick={() => void copyMessage(message.id, message.content)}
												>
													<Icon
														name={copiedId === message.id ? 'lucide:check' : 'lucide:copy'}
														class="size-3"
													/>
													{copiedId === message.id ? t('common.copied') : t('common.copy')}
												</button>
											</div>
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
						{#if aiAssistant.busy}
							<button
								type="button"
								class="grid size-8 shrink-0 place-items-center rounded-full bg-primary-500 text-white transition-opacity hover:opacity-90"
								aria-label={t('ai.stop')}
								title={t('ai.stop')}
								onclick={() => aiAssistant.cancel()}
							>
								<Icon name="lucide:square" class="size-3.5 fill-current" />
							</button>
						{:else}
							<button
								type="button"
								class="grid size-8 shrink-0 place-items-center rounded-full bg-primary-500 text-white transition-opacity hover:opacity-90 disabled:opacity-40"
								aria-label={t('ai.send')}
								disabled={!prompt.trim() && attachments.length === 0}
								onclick={() => void send()}
							>
								<Icon name="lucide:arrow-up" class="size-3.5" />
							</button>
						{/if}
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

		{#if historyOpen}
			<button
				type="button"
				class="absolute inset-0 z-20 bg-black/20"
				aria-label={t('common.close')}
				onclick={() => (historyOpen = false)}
			></button>
			<div
				class="absolute inset-y-0 left-0 z-30 w-72 max-w-[85%] border-r border-(--ui-border) bg-(--ui-bg-elevated) shadow-2xl"
			>
				<AiSessionList
					class="h-full"
					onSelect={() => {
						historyOpen = false;
						setMobileView('chat');
					}}
					onClose={() => (historyOpen = false)}
				/>
			</div>
		{/if}

		<!-- Drag to resize the chat / artifacts split -->
		<button
			type="button"
			aria-label={t('ai.resizePanels')}
			title={t('ai.resizePanels')}
			class="absolute inset-y-0 z-10 hidden w-2 cursor-col-resize touch-none appearance-none items-center justify-center border-0 bg-transparent p-0 focus-visible:outline-none lg:flex"
			style="right: {chatWidth}px; transform: translateX(50%);"
			onpointerdown={startResize}
			onkeydown={resizeKeydown}
		>
			<span
				class="h-10 w-1 rounded-full transition-colors {resizing
					? 'bg-primary-500'
					: 'bg-(--ui-border) hover:bg-primary-500/60'}"
			></span>
		</button>
	</div>
</div>
