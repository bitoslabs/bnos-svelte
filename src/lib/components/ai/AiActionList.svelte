<script lang="ts">
	import AiActionCard from './AiActionCard.svelte';
	import Icon from '$lib/components/ui/Icon.svelte';
	import { t } from '$lib/i18n/i18n.svelte';
	import { aiAssistant } from '$lib/ai/assistant.svelte';
	import type { AiActionProposal } from '$lib/ai/actions';

	let { messageId, actions }: { messageId: string; actions: AiActionProposal[] } = $props();

	let working = $state(false);
	const pending = $derived(actions.filter((action) => action.status === 'pending'));
	const approvable = $derived(pending.filter((action) => !action.kind.endsWith('.delete')));

	async function approveAll() {
		if (working || approvable.length === 0) return;
		working = true;
		for (const action of approvable) {
			await aiAssistant.approveAction(messageId, action.id);
		}
		working = false;
	}

	function rejectAll() {
		if (working) return;
		for (const action of actions) {
			if (action.status === 'pending') aiAssistant.rejectAction(messageId, action.id);
		}
	}
</script>

<div class="mt-2 space-y-2">
	{#if pending.length > 1}
		<div
			class="flex items-center justify-between gap-2 rounded-xl border border-(--ui-border) bg-(--ui-bg-muted)/60 px-2.5 py-1.5"
		>
			<span class="text-[11px] text-(--ui-text-muted)">
				{t('ai.action.bulkCount', { count: pending.length })}
			</span>
			<div class="flex items-center gap-1.5">
				{#if approvable.length}
					<button
						type="button"
						class="inline-flex items-center gap-1 rounded-lg bg-primary-500 px-2.5 py-1 text-[11px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
						disabled={working}
						onclick={approveAll}
					>
						<Icon name="lucide:check-check" class="size-3.5" />
						{t('ai.action.approveAll')}
					</button>
				{/if}
				<button
					type="button"
					class="inline-flex items-center gap-1 rounded-lg border border-(--ui-border) bg-(--ui-bg-elevated) px-2.5 py-1 text-[11px] font-medium text-(--ui-text) transition-colors hover:text-red-500 disabled:opacity-50"
					disabled={working}
					onclick={rejectAll}
				>
					<Icon name="lucide:x" class="size-3.5" />
					{t('ai.action.rejectAll')}
				</button>
			</div>
		</div>
	{/if}

	{#each actions as action (action.id)}
		<AiActionCard
			proposal={action}
			onApprove={() => void aiAssistant.approveAction(messageId, action.id)}
			onReject={() => aiAssistant.rejectAction(messageId, action.id)}
		/>
	{/each}
</div>
