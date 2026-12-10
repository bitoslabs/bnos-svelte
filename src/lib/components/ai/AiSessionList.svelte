<script lang="ts">
	import { tick } from 'svelte';
	import { cn } from '$lib/utils/cn';
	import Icon from '$lib/components/ui/Icon.svelte';
	import { aiAssistant, type AiSession } from '$lib/ai/assistant.svelte';
	import { formatDateTime } from '$lib/utils/format';
	import { t } from '$lib/i18n/i18n.svelte';

	let {
		class: className,
		onSelect,
		onClose
	}: { class?: string; onSelect?: () => void; onClose?: () => void } = $props();

	let query = $state('');
	let editingId = $state<string | null>(null);
	let editingValue = $state('');
	let confirmId = $state<string | null>(null);
	let renameInput = $state<HTMLInputElement | null>(null);

	const sorted = $derived(
		[...aiAssistant.sessions].sort(
			(a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt.localeCompare(a.updatedAt)
		)
	);

	const filtered = $derived.by(() => {
		const q = query.trim().toLowerCase();
		if (!q) return sorted;
		return sorted.filter(
			(session) =>
				(session.title || t('ai.sessions.sessionUntitled')).toLowerCase().includes(q) ||
				previewOf(session).toLowerCase().includes(q)
		);
	});

	const groups = $derived.by(() => {
		const buckets: { key: string; items: AiSession[] }[] = [];
		for (const session of filtered) {
			const key = bucketOf(session.updatedAt);
			let bucket = buckets.find((entry) => entry.key === key);
			if (!bucket) {
				bucket = { key, items: [] };
				buckets.push(bucket);
			}
			bucket.items.push(session);
		}
		return buckets.map((entry) => ({
			key: entry.key,
			label: bucketLabel(entry.key),
			items: entry.items
		}));
	});

	function previewOf(session: AiSession): string {
		const last = session.messages[session.messages.length - 1];
		return (last?.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
	}

	function bucketOf(iso: string): string {
		const date = new Date(iso);
		const now = new Date();
		const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
		const time = date.getTime();
		if (time >= startOfToday) return 'today';
		if (time >= startOfToday - 86_400_000) return 'yesterday';
		if (time >= startOfToday - 7 * 86_400_000) return 'week';
		return 'older';
	}

	function bucketLabel(key: string): string {
		if (key === 'today') return t('ai.sessions.today');
		if (key === 'yesterday') return t('ai.sessions.yesterday');
		if (key === 'week') return t('ai.sessions.week');
		return t('ai.sessions.older');
	}

	function relative(iso: string): string {
		const date = new Date(iso);
		const now = new Date();
		const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
		const time = date.getTime();
		if (time >= startOfToday) {
			const minutes = Math.floor((Date.now() - time) / 60_000);
			if (minutes < 1) return t('ai.sessions.now');
			return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
		}
		const days = Math.floor((startOfToday - time) / 86_400_000) + 1;
		if (days < 7) return `${days}d`;
		return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	}

	function selectSession(id: string) {
		aiAssistant.switchSession(id);
		onSelect?.();
	}

	function newChat() {
		aiAssistant.newSession();
		onSelect?.();
	}

	async function startRename(session: AiSession) {
		editingId = session.id;
		editingValue = session.title || t('ai.sessions.sessionUntitled');
		confirmId = null;
		await tick();
		renameInput?.focus();
		renameInput?.select();
	}

	function commitRename() {
		if (!editingId) return;
		aiAssistant.renameSession(editingId, editingValue || t('ai.sessions.sessionUntitled'));
		editingId = null;
	}

	function removeSession(id: string) {
		if (confirmId !== id) {
			confirmId = id;
			return;
		}
		aiAssistant.deleteSession(id);
		confirmId = null;
	}
</script>

<div class={cn('flex min-h-0 flex-col', className)}>
	<div class="flex items-center gap-2 border-b border-(--ui-border-muted) px-3 py-2.5">
		<button
			type="button"
			class="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-(--ui-border) bg-(--ui-bg-muted) px-2.5 py-1.5 text-[12px] font-semibold text-(--ui-text) transition-colors hover:border-primary-500/40"
			onclick={newChat}
		>
			<Icon name="lucide:plus" class="size-3.5 text-primary-500" />
			{t('ai.full.newChat')}
		</button>
		{#if onClose}
			<button
				type="button"
				class="grid size-8 place-items-center rounded-lg text-(--ui-text-dimmed) transition-colors hover:bg-(--ui-bg-accented) hover:text-(--ui-text)"
				aria-label={t('common.close')}
				title={t('common.close')}
				onclick={onClose}
			>
				<Icon name="lucide:x" class="size-4" />
			</button>
		{/if}
	</div>

	<div class="px-3 py-2">
		<div class="relative">
			<Icon
				name="lucide:search"
				class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-(--ui-text-dimmed)"
			/>
			<input
				bind:value={query}
				type="search"
				placeholder={t('ai.sessions.search')}
				aria-label={t('ai.sessions.search')}
				class="w-full rounded-lg border border-(--ui-border) bg-(--ui-bg-muted) py-1.5 pr-2.5 pl-8 text-[12px] text-(--ui-text) placeholder:text-(--ui-text-dimmed) focus:border-primary-500/50 focus:outline-none"
			/>
		</div>
	</div>

	<div class="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
		{#if filtered.length === 0}
			<div class="flex flex-col items-center justify-center px-4 py-12 text-center">
				<div class="mb-3 grid size-11 place-items-center rounded-2xl bg-primary-500/10">
					<Icon name="lucide:history" class="size-4 text-primary-500" />
				</div>
				<p class="text-[12px] font-semibold text-(--ui-text)">
					{query.trim() ? t('ai.sessions.noResults') : t('ai.sessions.emptyTitle')}
				</p>
				<p class="mt-1 max-w-[200px] text-[11px] leading-relaxed text-(--ui-text-dimmed)">
					{query.trim() ? t('ai.sessions.noResultsDesc') : t('ai.sessions.emptyDesc')}
				</p>
			</div>
		{:else}
			{#each groups as group (group.key)}
				<div
					class="px-2 pt-2 pb-1 text-[10px] font-semibold tracking-wider text-(--ui-text-dimmed) uppercase"
				>
					{group.label}
				</div>
				{#each group.items as session (session.id)}
					<div class="group/item relative">
						{#if editingId === session.id}
							<div class="px-1 py-1">
								<input
									bind:this={renameInput}
									bind:value={editingValue}
									class="w-full rounded-lg border border-primary-500/50 bg-(--ui-bg-muted) px-2 py-1.5 text-[12px] text-(--ui-text) focus:outline-none"
									onkeydown={(event) => {
										if (event.key === 'Enter') commitRename();
										else if (event.key === 'Escape') editingId = null;
									}}
									onblur={commitRename}
									aria-label={t('ai.sessions.rename')}
								/>
							</div>
						{:else}
							<button
								type="button"
								class="flex w-full flex-col gap-0.5 rounded-lg px-2 py-1.5 pr-16 text-left transition-colors {session.id ===
								aiAssistant.activeSessionId
									? 'bg-primary-500/10'
									: 'hover:bg-(--ui-bg-accented)'}"
								onclick={() => selectSession(session.id)}
							>
								<span class="flex min-w-0 items-center gap-1">
									{#if session.pinned}
										<Icon name="lucide:pin" class="size-3 shrink-0 text-primary-500" />
									{/if}
									<span
										class="truncate text-[12px] font-medium {session.id ===
										aiAssistant.activeSessionId
											? 'text-(--ui-text)'
											: 'text-(--ui-text-muted)'}"
									>
										{session.title || t('ai.sessions.sessionUntitled')}
									</span>
								</span>
								<span
									class="flex min-w-0 items-center justify-between gap-2 text-[10px] text-(--ui-text-dimmed)"
								>
									<span class="truncate">{previewOf(session) || t('ai.sessions.noPreview')}</span>
									<time
										class="shrink-0"
										datetime={session.updatedAt}
										title={formatDateTime(session.updatedAt)}>{relative(session.updatedAt)}</time
									>
								</span>
							</button>

							<div
								class="absolute top-1 right-1 flex items-center gap-0.5 opacity-100 transition-opacity sm:opacity-0 sm:group-hover/item:opacity-100"
							>
								{#if confirmId === session.id}
									<button
										type="button"
										class="rounded-md bg-(--tone-error-text) px-1.5 py-0.5 text-[9px] font-semibold text-white"
										onclick={() => removeSession(session.id)}
									>
										{t('ai.sessions.delete')}
									</button>
									<button
										type="button"
										class="grid size-6 place-items-center rounded-md text-(--ui-text-dimmed) hover:text-(--ui-text)"
										aria-label={t('common.cancel')}
										title={t('common.cancel')}
										onclick={() => (confirmId = null)}
									>
										<Icon name="lucide:x" class="size-3" />
									</button>
								{:else}
									<button
										type="button"
										class="grid size-6 place-items-center rounded-md text-(--ui-text-dimmed) hover:bg-(--ui-bg-accented) hover:text-(--ui-text)"
										aria-label={session.pinned ? t('ai.sessions.unpin') : t('ai.sessions.pin')}
										title={session.pinned ? t('ai.sessions.unpin') : t('ai.sessions.pin')}
										onclick={() => aiAssistant.togglePin(session.id)}
									>
										<Icon
											name="lucide:pin"
											class="size-3 {session.pinned ? 'text-primary-500' : ''}"
										/>
									</button>
									<button
										type="button"
										class="grid size-6 place-items-center rounded-md text-(--ui-text-dimmed) hover:bg-(--ui-bg-accented) hover:text-(--ui-text)"
										aria-label={t('ai.sessions.rename')}
										title={t('ai.sessions.rename')}
										onclick={() => startRename(session)}
									>
										<Icon name="lucide:pencil" class="size-3" />
									</button>
									<button
										type="button"
										class="grid size-6 place-items-center rounded-md text-(--ui-text-dimmed) hover:bg-red-500/15 hover:text-red-500"
										aria-label={t('ai.sessions.delete')}
										title={t('ai.sessions.delete')}
										onclick={() => removeSession(session.id)}
									>
										<Icon name="lucide:trash-2" class="size-3" />
									</button>
								{/if}
							</div>
						{/if}
					</div>
				{/each}
			{/each}
		{/if}
	</div>
</div>
