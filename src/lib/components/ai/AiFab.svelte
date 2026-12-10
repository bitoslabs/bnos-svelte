<script lang="ts">
	import Icon from '$lib/components/ui/Icon.svelte';
	import BnosMark from '$lib/components/BnosMark.svelte';
	import { aiAssistant } from '$lib/ai/assistant.svelte';
	import { aiSettings } from '$lib/ai/settings.svelte';
	import { session } from '$nostr/session.svelte';
	import { t } from '$lib/i18n/i18n.svelte';
</script>

{#if aiSettings.enabled && session.isAuthenticated && !aiAssistant.open}
	<div
		class="fixed right-4 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-40 lg:right-8 lg:bottom-8"
	>
		<div
			class="flex items-center rounded-full border border-(--ui-border) bg-(--ui-bg-elevated) shadow-xl shadow-black/10"
		>
			<button
				type="button"
				class="grid size-11 place-items-center rounded-l-full text-(--ui-text-muted) transition-colors hover:bg-(--ui-bg-accented) hover:text-(--ui-text)"
				aria-label={t('ai.fab.newChat')}
				title={t('ai.fab.newChat')}
				onclick={() => {
					aiAssistant.clearChat();
					aiAssistant.toggleDrawer(true);
				}}
			>
				<Icon name="lucide:plus" class="size-4" />
			</button>
			<span class="h-5 w-px bg-(--ui-border)"></span>
			<button
				type="button"
				class="flex h-11 items-center gap-2 rounded-r-full pr-4 pl-3 transition-colors hover:bg-(--ui-bg-accented)"
				aria-label={t('ai.fab.ask')}
				title={t('ai.fab.ask')}
				onclick={() => aiAssistant.toggleDrawer(true)}
			>
				<BnosMark class="size-4 text-(--ui-text)" />
				<span class="text-[12.5px] font-semibold text-(--ui-text)">{t('ai.fab.ask')}</span>
			</button>
		</div>
	</div>
{/if}
