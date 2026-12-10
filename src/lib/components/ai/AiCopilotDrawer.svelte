<script lang="ts">
	import { untrack, tick, onMount } from 'svelte';
	import { fly } from 'svelte/transition';
	import { resolve } from '$app/paths';
	import Icon from '$lib/components/ui/Icon.svelte';
	import AiMessage from './AiMessage.svelte';
	import AiArtifactsPanel from './AiArtifactsPanel.svelte';
	import AiSessionList from './AiSessionList.svelte';
	import AiActionList from './AiActionList.svelte';
	import { extractAiArtifacts } from '$lib/ai/artifacts';
	import { aiAssistant, type AiAttachment } from '$lib/ai/assistant.svelte';
	import { aiSettings } from '$lib/ai/settings.svelte';
	import { aiSecrets, CUSTOM_PROVIDER_PRESETS } from '$lib/ai/secrets.svelte';
	import { bdgoAi } from '$lib/ai/bdgo-client.svelte';
	import { session } from '$nostr/session.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { formatChatTime, formatDateTime } from '$lib/utils/format';
	import { i18n, t } from '$lib/i18n/i18n.svelte';

	interface SpeechResult {
		results: ArrayLike<ArrayLike<{ transcript: string }>>;
		resultIndex: number;
	}
	interface SpeechRecognitionLike {
		lang: string;
		interimResults: boolean;
		continuous: boolean;
		onresult: ((event: SpeechResult) => void) | null;
		onend: (() => void) | null;
		onerror: (() => void) | null;
		start: () => void;
		stop: () => void;
	}
	type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

	let prompt = $state('');
	let attachments = $state<AiAttachment[]>([]);
	let fileInput = $state<HTMLInputElement | null>(null);
	let cameraInput = $state<HTMLInputElement | null>(null);
	let messagesEl = $state<HTMLDivElement | null>(null);
	let composerEl = $state<HTMLTextAreaElement | null>(null);
	let expanded = $state(false);
	let showArtifacts = $state(false);
	let showHistory = $state(false);
	let copiedId = $state<string | null>(null);
	let recallIndex = -1;
	let draftBeforeRecall = '';
	let recording = $state(false);
	let speech: SpeechRecognitionLike | null = null;

	const viewArtifacts = $derived(extractAiArtifacts(aiAssistant.messages));

	onMount(() => aiAssistant.init());

	const mode = $derived(aiSettings.state.mode);
	const isBdgo = $derived(mode === 'bdgo');
	const providerLabel = $derived(
		isBdgo ? t('ai.modeBdgo') : CUSTOM_PROVIDER_PRESETS[aiSettings.state.custom.provider].label
	);
	const panelWidth = $derived(
		expanded ? 'sm:w-[min(42rem,calc(100vw-2rem))]' : 'sm:w-[min(26rem,calc(100vw-2rem))]'
	);
	const sharedScopes = $derived(
		Object.entries(aiSettings.state.privacy).filter(
			([key, value]) => key !== 'preset' && value === true
		).length
	);
	const totalScopes = 10;

	const statusText = $derived.by(() => {
		if (mode === 'custom') {
			const keyed = aiSecrets.hasKey(aiSettings.state.custom.provider);
			return keyed ? t('ai.status.customReady') : t('ai.status.customNoKey');
		}
		if (bdgoAi.status === 'connected') return t('ai.status.connected');
		if (bdgoAi.status === 'connecting') return t('ai.status.connecting');
		if (bdgoAi.status === 'auth-required') return t('ai.status.authRequired');
		if (bdgoAi.status === 'offline' || bdgoAi.status === 'error') return t('ai.status.offline');
		return t('ai.status.local');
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

	const speechCtor = $derived.by((): SpeechRecognitionCtor | null => {
		if (typeof window === 'undefined') return null;
		const w = window as unknown as {
			SpeechRecognition?: SpeechRecognitionCtor;
			webkitSpeechRecognition?: SpeechRecognitionCtor;
		};
		return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
	});

	$effect(() => {
		if (!aiAssistant.open) return;
		untrack(() => {
			aiSecrets.load(aiSettings.state.custom.storagePolicy);
			if (aiSettings.state.mode === 'bdgo' && aiSettings.enabled && session.isAuthenticated) {
				void bdgoAi.autoConnect();
			}
		});
	});

	$effect(() => {
		void aiAssistant.messages.length;
		void aiAssistant.busy;
		void aiAssistant.messages.reduce((total, message) => total + message.content.length, 0);
		void tick().then(() => {
			if (messagesEl) messagesEl.scrollTop = messagesEl.scrollHeight;
		});
	});

	// Focus the composer as soon as the panel opens so users can type
	// immediately (the FAB/header button is always an explicit user action).
	$effect(() => {
		if (!aiAssistant.open) return;
		untrack(() => {
			void tick().then(() => composerEl?.focus());
		});
	});

	function statusDot(): string {
		if (mode === 'custom') {
			return aiSecrets.hasKey(aiSettings.state.custom.provider) ? 'bg-emerald-500' : 'bg-amber-500';
		}
		if (bdgoAi.status === 'connected') return 'bg-emerald-500';
		if (bdgoAi.status === 'connecting') return 'animate-pulse bg-amber-500';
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

	function onWindowKey(event: KeyboardEvent) {
		if (event.key === 'Escape' && aiAssistant.open) aiAssistant.toggleDrawer(false);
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

	async function send() {
		if (aiAssistant.busy) return;
		const text = prompt;
		if (!text.trim() && attachments.length === 0) return;
		prompt = '';
		recallIndex = -1;
		draftBeforeRecall = '';
		showArtifacts = false;
		showHistory = false;
		const files = attachments;
		attachments = [];
		await aiAssistant.sendMessage(text, files);
	}

	async function connectBdgo() {
		const ok = await bdgoAi.autoConnect(true);
		if (!ok) toast.error(bdgoAi.lastError ?? t('ai.toast.connectFailed'));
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
		attachments = attachments.filter((a) => a.id !== id);
	}

	function toggleMic() {
		if (!speechCtor) {
			toast.info(t('ai.micUnsupported'));
			return;
		}
		if (recording) {
			speech?.stop();
			recording = false;
			return;
		}
		const recognition = new speechCtor();
		recognition.lang = i18n.locale === 'lo' ? 'lo-LA' : i18n.locale === 'th' ? 'th-TH' : 'en-US';
		recognition.interimResults = false;
		recognition.continuous = false;
		recognition.onresult = (event) => {
			let text = '';
			for (let i = event.resultIndex; i < event.results.length; i++) {
				text += event.results[i]?.[0]?.transcript ?? '';
			}
			if (text.trim()) prompt = `${prompt}${prompt ? ' ' : ''}${text.trim()}`;
		};
		recognition.onend = () => {
			recording = false;
			speech = null;
		};
		recognition.onerror = () => {
			recording = false;
			speech = null;
		};
		speech = recognition;
		recording = true;
		try {
			recognition.start();
		} catch {
			recording = false;
			speech = null;
		}
	}
</script>

<svelte:window onkeydown={onWindowKey} />

{#if aiAssistant.open}
	<aside
		in:fly={{ y: 16, duration: 180 }}
		out:fly={{ y: 16, duration: 140 }}
		class="fixed inset-x-3 top-16 bottom-20 z-40 flex flex-col overflow-hidden rounded-2xl border border-(--ui-border) bg-(--ui-bg-elevated) shadow-2xl shadow-black/25 sm:inset-x-auto sm:top-20 sm:right-4 lg:bottom-4 {panelWidth}"
		aria-label="{t('common.appName')} {t('ai.title')}"
	>
		<header class="flex items-start gap-2.5 border-b border-(--ui-border-muted) px-4 py-3">
			<div
				class="grid size-9 shrink-0 place-items-center rounded-xl bg-primary-500/10 text-primary-500"
			>
				<Icon name="lucide:sparkles" class="size-5" />
			</div>
			<div class="min-w-0 flex-1">
				<div class="flex min-w-0 items-center gap-1.5">
					<h2
						class="min-w-0 truncate font-display text-[14px] font-semibold tracking-tight"
						title={`${t('common.appName')} ${t('ai.title')}`}
					>
						{t('common.appName')}
						{t('ai.title')}
					</h2>
					{#if isBdgo && bdgoAi.balanceUnits !== null}
						<button
							type="button"
							class="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary-500/10 px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap text-primary-600 transition-colors hover:bg-primary-500/15 dark:text-primary-400"
							title={`${Number(bdgoAi.balanceUnits).toLocaleString()} ${t('ai.credits')} · ${t('ai.topup.short')}`}
							onclick={() => bdgoAi.openTopup()}
						>
							<Icon name="lucide:zap" class="size-3" />
							{Number(bdgoAi.balanceUnits).toLocaleString()}
						</button>
					{/if}
				</div>
				<p class="truncate text-[11px] text-(--ui-text-dimmed)">
					{sharedScopes}/{totalScopes}
					{t('ai.scopes')} · {providerLabel}
				</p>
			</div>
			<button
				type="button"
				class="grid size-7 place-items-center rounded-lg transition-colors {showHistory
					? 'bg-(--ui-bg-accented) text-(--ui-text)'
					: 'text-(--ui-text-dimmed) hover:bg-(--ui-bg-accented) hover:text-(--ui-text)'}"
				aria-label={t('ai.sessions.title')}
				title={t('ai.sessions.title')}
				aria-pressed={showHistory}
				onclick={() => {
					showHistory = !showHistory;
					if (showHistory) showArtifacts = false;
				}}
			>
				<Icon name="lucide:history" class="size-4" />
			</button>
			<button
				type="button"
				class="relative grid size-7 place-items-center rounded-lg transition-colors {showArtifacts
					? 'bg-(--ui-bg-accented) text-(--ui-text)'
					: 'text-(--ui-text-dimmed) hover:bg-(--ui-bg-accented) hover:text-(--ui-text)'}"
				aria-label={t('ai.artifacts')}
				title={t('ai.artifacts')}
				aria-pressed={showArtifacts}
				onclick={() => {
					showArtifacts = !showArtifacts;
					if (showArtifacts) showHistory = false;
				}}
			>
				<Icon name="lucide:layers" class="size-4" />
				{#if viewArtifacts.length}
					<span
						class="absolute -top-0.5 -right-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-primary-500 px-1 text-[8px] font-bold text-white"
					>
						{viewArtifacts.length}
					</span>
				{/if}
			</button>
			<button
				type="button"
				class="grid size-7 place-items-center rounded-lg text-(--ui-text-dimmed) transition-colors hover:bg-(--ui-bg-accented) hover:text-(--ui-text)"
				aria-label={expanded ? t('ai.collapse') : t('ai.expand')}
				title={expanded ? t('ai.collapse') : t('ai.expand')}
				onclick={() => (expanded = !expanded)}
			>
				<Icon name={expanded ? 'lucide:minimize-2' : 'lucide:maximize-2'} class="size-4" />
			</button>
			<a
				href={resolve('/assistant')}
				onclick={() => aiAssistant.toggleDrawer(false)}
				class="grid size-7 place-items-center rounded-lg text-(--ui-text-dimmed) transition-colors hover:bg-(--ui-bg-accented) hover:text-(--ui-text)"
				aria-label={t('ai.openFull')}
				title={t('ai.openFull')}
			>
				<Icon name="lucide:external-link" class="size-4" />
			</a>
			<a
				href={resolve('/settings/ai')}
				class="grid size-7 place-items-center rounded-lg text-(--ui-text-dimmed) transition-colors hover:bg-(--ui-bg-accented) hover:text-(--ui-text)"
				aria-label={t('ai.settings')}
				title={t('ai.settings')}
			>
				<Icon name="lucide:settings" class="size-4" />
			</a>
			<button
				type="button"
				class="grid size-7 place-items-center rounded-lg text-(--ui-text-dimmed) transition-colors hover:bg-(--ui-bg-accented) hover:text-(--ui-text)"
				aria-label={t('common.close')}
				onclick={() => aiAssistant.toggleDrawer(false)}
			>
				<Icon name="lucide:x" class="size-4" />
			</button>
		</header>

		<div
			class="flex flex-wrap items-center gap-1.5 border-b border-(--ui-border-muted) px-4 py-2.5"
		>
			{#if isBdgo}
				<span
					class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium {aiSettings
						.state.bdgo.zeroRetention
						? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
						: 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400'}"
				>
					<Icon name="lucide:shield-check" class="size-3" />
					{aiSettings.state.bdgo.zeroRetention ? t('ai.zeroRetentionOn') : t('ai.zeroRetentionOff')}
				</span>
			{:else}
				<span
					class="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10.5px] font-medium text-sky-600 dark:text-sky-400"
				>
					<Icon name="lucide:key-round" class="size-3" />
					{providerLabel}
				</span>
			{/if}
			{#if aiSettings.state.safety.allowLocalReadTools}
				<span
					class="inline-flex items-center gap-1 rounded-full border border-(--ui-border) bg-(--ui-bg-muted) px-2 py-0.5 text-[10.5px] font-medium text-(--ui-text-muted)"
				>
					<Icon name="lucide:database" class="size-3" />
					{t('ai.localTools')}
				</span>
			{/if}
			<span
				class="inline-flex items-center gap-1 rounded-full border border-(--ui-border) bg-(--ui-bg-muted) px-2 py-0.5 text-[10.5px] font-medium text-(--ui-text-muted)"
			>
				<Icon
					name={aiSettings.state.safety.allowAiActions ? 'lucide:shield-check' : 'lucide:lock'}
					class="size-3"
				/>
				{aiSettings.state.safety.allowAiActions ? t('ai.approvalRequired') : t('ai.readOnly')}
			</span>
			{#if isBdgo && bdgoAi.freeTier && typeof bdgoAi.freeTier.remaining === 'number'}
				<span
					class="inline-flex items-center gap-1 rounded-full border border-(--ui-border) bg-(--ui-bg-muted) px-2 py-0.5 text-[10.5px] font-medium text-(--ui-text-muted)"
				>
					<Icon name="lucide:gift" class="size-3" />
					{t('ai.freeToday', {
						remaining: bdgoAi.freeTier.remaining,
						limit: bdgoAi.freeTier.limit ?? 5
					})}
				</span>
			{/if}
			{#if isBdgo && bdgoAi.workspaces.length > 1 && !aiSettings.state.bdgo.workspaceId}
				<a
					href={resolve('/settings/ai')}
					class="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10.5px] font-medium text-amber-600 dark:text-amber-400"
				>
					<Icon name="lucide:users" class="size-3" />
					{t('ai.workspaceChooseShort')}
				</a>
			{/if}
		</div>

		<div class="flex items-center gap-2 px-4 pt-2.5">
			<span class="size-2 shrink-0 rounded-full {statusDot()}"></span>
			<span class="min-w-0 flex-1 truncate text-[11px] text-(--ui-text-dimmed)">{statusText}</span>
			{#if isBdgo && bdgoAi.status !== 'connected'}
				<button
					type="button"
					class="inline-flex items-center gap-1 rounded-full border border-primary-500/30 bg-primary-500/10 px-2.5 py-0.5 text-[10.5px] font-semibold text-primary-600 transition-colors hover:bg-primary-500/15 dark:text-primary-400"
					onclick={connectBdgo}
				>
					<Icon name="lucide:plug-zap" class="size-3" />
					{t('ai.connectBdgo')}
				</button>
			{:else if isBdgo}
				<button
					type="button"
					class="inline-flex items-center gap-1 rounded-full border border-(--ui-border) bg-(--ui-bg-muted) px-2.5 py-0.5 text-[10.5px] font-semibold text-(--ui-text-muted) transition-colors hover:text-(--ui-text)"
					onclick={() => bdgoAi.openTopup()}
				>
					<Icon name="lucide:zap" class="size-3" />
					{t('ai.topup.short')}
				</button>
			{/if}
		</div>

		<div
			bind:this={messagesEl}
			class="min-h-0 flex-1 {showHistory
				? 'flex flex-col overflow-hidden'
				: showArtifacts
					? 'flex flex-col overflow-hidden px-4 py-3'
					: 'overflow-y-auto px-4 py-3'}"
		>
			{#if showHistory}
				<AiSessionList class="h-full" onSelect={() => (showHistory = false)} />
			{:else if showArtifacts}
				<AiArtifactsPanel
					artifacts={viewArtifacts}
					class="h-full"
					onJump={(id) => {
						showArtifacts = false;
						void tick().then(() =>
							document
								.getElementById(`ai-msg-${id}`)
								?.scrollIntoView({ behavior: 'smooth', block: 'center' })
						);
					}}
				/>
			{:else if aiAssistant.messages.length === 0}
				<div class="rounded-xl border border-(--ui-border) bg-(--ui-bg-muted)/60 p-4">
					<h3 class="font-display text-[14px] font-semibold">{t('ai.welcomeTitle')}</h3>
					<p class="mt-1 text-[12px] leading-relaxed text-(--ui-text-muted)">
						{t('ai.welcomeDesc')}
					</p>
				</div>
				<div class="mt-3">
					<p class="text-[10.5px] font-semibold tracking-wide text-(--ui-text-dimmed) uppercase">
						{t('ai.quickPrompts')}
					</p>
					<div class="mt-2 grid grid-cols-2 gap-2">
						{#each quickPrompts as item (item.label)}
							<button
								type="button"
								class="flex min-h-9 items-center gap-2 rounded-xl border border-(--ui-border) bg-(--ui-bg-muted) px-2.5 py-2 text-left text-[11.5px] leading-snug font-medium text-(--ui-text-muted) transition-colors hover:border-primary-500/40 hover:text-(--ui-text)"
								onclick={() => {
									prompt = item.prompt;
									void send();
								}}
							>
								<Icon name={item.icon} class="size-3.5 shrink-0 text-primary-500" />
								<span class="min-w-0">{item.label}</span>
							</button>
						{/each}
					</div>
				</div>
				{#if aiAssistant.promptHistory.length}
					<div class="mt-3">
						<p class="text-[10.5px] font-semibold tracking-wide text-(--ui-text-dimmed) uppercase">
							{t('ai.recent')}
						</p>
						<div class="mt-2 flex flex-col gap-1.5">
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
			{:else}
				<div class="space-y-4">
					{#each aiAssistant.messages as message (message.id)}
						{#if message.role === 'user'}
							<div id={`ai-msg-${message.id}`} class="flex scroll-mt-20 justify-end">
								<div
									class="max-w-[85%] rounded-2xl rounded-br-md bg-primary-500 px-3.5 py-2 text-[13px] text-white"
								>
									{#if message.attachments?.length}
										<div class="mb-1.5 flex flex-wrap gap-1.5">
											{#each message.attachments as image (image.id)}
												{#if image.dataUrl}
													<img
														src={image.dataUrl}
														alt={image.name}
														class="size-16 rounded-lg border border-white/30 object-cover"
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
							<div id={`ai-msg-${message.id}`} class="flex scroll-mt-20 gap-2">
								<div
									class="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-primary-500/10 text-primary-500"
								>
									<Icon name="lucide:sparkles" class="size-4" />
								</div>
								<div class="min-w-0 flex-1">
									{#if message.content}
										<AiMessage content={message.content} />
									{:else if message.streaming}
										<div class="flex items-center gap-1.5 py-1 text-[12px] text-(--ui-text-dimmed)">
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
											class="ml-0.5 inline-block h-3.5 w-0.5 animate-pulse bg-primary-500 align-middle"
										></span>
									{/if}
									{#if aiSettings.state.safety.showContextDetails && message.traces?.length}
										<div class="mt-1.5 flex flex-wrap gap-1">
											{#each message.traces as trace (trace.tool)}
												<span
													class="rounded bg-(--ui-bg-muted) px-1.5 py-0.5 text-[10px] text-(--ui-text-dimmed)"
													title={trace.summary}
												>
													{trace.tool}
												</span>
											{/each}
										</div>
									{/if}
									{#if message.source === 'local-offline'}
										<p class="mt-1 text-[10.5px] text-(--ui-text-dimmed)">{t('ai.status.local')}</p>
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
										</div>
									{/if}
								</div>
							</div>
						{/if}
					{/each}
					{#if aiAssistant.busy && aiAssistant.messages[aiAssistant.messages.length - 1]?.role === 'user'}
						<div class="flex gap-2">
							<div
								class="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-primary-500/10 text-primary-500"
							>
								<Icon name="lucide:sparkles" class="size-4" />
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

		{#if attachments.length}
			<div class="flex flex-wrap gap-2 border-t border-(--ui-border-muted) px-4 pt-3">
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

		<footer class="border-t border-(--ui-border-muted) p-3">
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
					class="block max-h-32 w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-[13px] text-(--ui-text) placeholder:text-(--ui-text-dimmed) focus:outline-none"
				></textarea>
				<div class="flex items-center gap-1 px-1.5 pb-1.5">
					<button
						type="button"
						class="grid size-8 place-items-center rounded-lg text-(--ui-text-dimmed) transition-colors hover:bg-(--ui-bg-accented) hover:text-(--ui-text)"
						aria-label={t('ai.attach.image')}
						title={t('ai.attach.image')}
						onclick={() => fileInput?.click()}
					>
						<Icon name="lucide:image" class="size-4" />
					</button>
					<button
						type="button"
						class="grid size-8 place-items-center rounded-lg text-(--ui-text-dimmed) transition-colors hover:bg-(--ui-bg-accented) hover:text-(--ui-text)"
						aria-label={t('ai.camera')}
						title={t('ai.camera')}
						onclick={() => cameraInput?.click()}
					>
						<Icon name="lucide:camera" class="size-4" />
					</button>
					<button
						type="button"
						class="grid size-8 place-items-center rounded-lg transition-colors {recording
							? 'bg-red-500/15 text-red-500'
							: 'text-(--ui-text-dimmed) hover:bg-(--ui-bg-accented) hover:text-(--ui-text)'}"
						aria-label={t('ai.mic')}
						title={t('ai.mic')}
						onclick={toggleMic}
					>
						<Icon name={recording ? 'lucide:mic-off' : 'lucide:mic'} class="size-4" />
					</button>
					<span class="ml-auto hidden text-[10px] text-(--ui-text-dimmed) sm:block">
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
							<Icon name="lucide:send" class="size-3.5" />
						</button>
					{/if}
				</div>
			</div>
			<div class="mt-1.5 flex items-center justify-between px-1">
				<button
					type="button"
					class="text-[10.5px] text-(--ui-text-dimmed) hover:text-(--ui-text)"
					onclick={() => aiAssistant.clearChat()}
				>
					{t('ai.clearChat')}
				</button>
				<span class="text-[10.5px] text-(--ui-text-dimmed) sm:hidden">{t('ai.disclaimer')}</span>
			</div>
		</footer>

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
	</aside>
{/if}
