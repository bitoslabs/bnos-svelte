<script lang="ts">
	import { cn } from '$lib/utils/cn';
	import Icon from '$lib/components/ui/Icon.svelte';
	import AiArtifactCard from './AiArtifactCard.svelte';
	import { t } from '$lib/i18n/i18n.svelte';
	import type { AiArtifact } from '$lib/ai/artifacts';

	let {
		artifacts,
		class: className,
		onJump,
		flush = false
	}: {
		artifacts: AiArtifact[];
		class?: string;
		onJump?: (messageId: string) => void;
		flush?: boolean;
	} = $props();
</script>

<div
	class={cn(
		'flex min-h-0 flex-col overflow-hidden',
		flush ? 'bg-transparent' : 'rounded-2xl border border-(--ui-border) bg-(--ui-bg-elevated)',
		className
	)}
>
	{#if flush}
		<div
			class="flex items-center justify-between gap-2 border-b border-(--ui-border-muted) px-4 py-2.5"
		>
			<span class="text-[12.5px] font-semibold text-(--ui-text)">{t('ai.artifacts')}</span>
			<span class="text-[11px] text-(--ui-text-dimmed)">
				{t('ai.artifactsCount', { count: artifacts.length })}
			</span>
		</div>
	{:else}
		<div
			class="flex items-center justify-between gap-2 border-b border-(--ui-border-muted) px-4 py-3"
		>
			<div class="flex items-center gap-2">
				<div class="grid size-7 place-items-center rounded-lg bg-primary-500/10">
					<Icon name="lucide:sparkles" class="size-3.5 text-primary-500" />
				</div>
				<div>
					<h2 class="text-sm font-semibold text-(--ui-text)">{t('ai.artifacts')}</h2>
					<div class="text-[10px] text-(--ui-text-muted)">
						{t('ai.artifactsCount', { count: artifacts.length })}
					</div>
				</div>
			</div>
		</div>
	{/if}

	<div class="min-h-0 flex-1 space-y-2.5 overflow-y-auto {flush ? 'px-4 py-3' : 'p-3'}">
		{#if artifacts.length === 0}
			<div class="flex flex-col items-center justify-center px-4 py-12 text-center">
				<div class="mb-3 grid size-12 place-items-center rounded-2xl bg-primary-500/10">
					<Icon name="lucide:layers" class="size-[18px] text-primary-500" />
				</div>
				<h3 class="text-sm font-semibold text-(--ui-text)">{t('ai.artifactsEmptyTitle')}</h3>
				<p class="mt-1 max-w-[220px] text-[11px] leading-relaxed text-(--ui-text-muted)">
					{t('ai.artifactsEmptyDesc')}
				</p>
			</div>
		{:else}
			{#each artifacts as artifact (artifact.id)}
				<AiArtifactCard {artifact} {onJump} />
			{/each}
		{/if}
	</div>
</div>
