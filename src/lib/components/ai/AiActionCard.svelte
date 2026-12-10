<script lang="ts">
	import Icon from '$lib/components/ui/Icon.svelte';
	import { t } from '$lib/i18n/i18n.svelte';
	import type { AiActionEntity, AiActionOp, AiActionProposal } from '$lib/ai/actions';

	let {
		proposal,
		onApprove,
		onReject
	}: {
		proposal: AiActionProposal;
		onApprove: () => void;
		onReject: () => void;
	} = $props();

	const entity = $derived(proposal.kind.split('.')[0] as AiActionEntity);
	const op = $derived(proposal.kind.split('.')[1] as AiActionOp);
	const isDelete = $derived(op === 'delete');
	const title = $derived(`${t(`ai.action.verb.${op}`)} ${t(`ai.action.entity.${entity}`)}`);

	const heading = $derived(
		proposal.target ??
			(typeof proposal.payload.name === 'string' && proposal.payload.name.trim()
				? proposal.payload.name.trim()
				: t('ai.action.untitled'))
	);

	const tone = $derived(
		proposal.status === 'approved'
			? 'border-emerald-500/40 bg-emerald-500/5'
			: proposal.status === 'rejected'
				? 'border-(--ui-border) bg-(--ui-bg-muted)/50 opacity-80'
				: proposal.status === 'error'
					? 'border-red-500/40 bg-red-500/5'
					: isDelete
						? 'border-red-500/50 bg-red-500/5'
						: 'border-primary-500/40 bg-(--ui-bg-elevated)'
	);

	const actionIcon = $derived(
		op === 'delete' ? 'lucide:trash-2' : op === 'update' ? 'lucide:pencil' : 'lucide:circle-plus'
	);
	let confirming = $state(false);
	const actionWord = $derived(
		op === 'delete'
			? confirming
				? t('ai.action.confirmDelete')
				: t('ai.action.verb.delete')
			: op === 'update'
				? t('ai.action.save')
				: t('ai.action.approve')
	);

	function approve() {
		if (isDelete && !confirming) {
			confirming = true;
			return;
		}
		onApprove();
	}

	function humanize(key: string): string {
		return key
			.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
			.replace(/[_.]/g, ' ')
			.replace(/^\w/, (c) => c.toUpperCase());
	}

	function display(value: unknown): string {
		if (value === null || value === undefined || value === '') return '';
		if (Array.isArray(value)) {
			return value
				.map((item) => (typeof item === 'object' ? JSON.stringify(item) : String(item)))
				.join(', ');
		}
		if (typeof value === 'object') return JSON.stringify(value);
		return String(value);
	}

	const fields = $derived(
		Object.entries(proposal.payload)
			.filter(([key]) => !(op === 'create' && key === 'name'))
			.map(([key, value]) => ({ key, label: humanize(key), value: display(value) }))
			.filter((field) => field.value.length > 0)
	);
</script>

<article class="rounded-2xl border p-3 text-(--ui-text) {tone}">
	<div class="flex items-start justify-between gap-2">
		<span
			class="inline-flex items-center gap-1.5 text-[10px] font-semibold tracking-wide uppercase {isDelete
				? 'text-red-600 dark:text-red-400'
				: 'text-primary-600 dark:text-primary-400'}"
		>
			<Icon name={actionIcon} class="size-3.5" />
			{title}
		</span>
		{#if proposal.status === 'approved'}
			<span
				class="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400"
			>
				<Icon name="lucide:check" class="size-3" />
				{t('ai.action.approved')}
			</span>
		{:else if proposal.status === 'rejected'}
			<span
				class="inline-flex items-center gap-1 rounded-full bg-(--ui-bg-muted) px-2 py-0.5 text-[10px] font-semibold text-(--ui-text-dimmed)"
			>
				<Icon name="lucide:x" class="size-3" />
				{t('ai.action.rejected')}
			</span>
		{:else if proposal.status === 'error'}
			<span
				class="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-600 dark:text-red-400"
			>
				<Icon name="lucide:circle-alert" class="size-3" />
				{t('ai.action.failed')}
			</span>
		{:else}
			<span class="text-[10px] font-medium text-(--ui-text-dimmed)">
				{t('ai.action.pending')}
			</span>
		{/if}
	</div>

	<div class="mt-1.5 text-[13px] font-semibold text-(--ui-text)">{heading}</div>

	{#if fields.length}
		<div class="mt-1 space-y-0.5 text-[11px] text-(--ui-text-muted)">
			{#each fields as field (field.key)}
				<div class="flex gap-1.5">
					<span class="shrink-0 text-(--ui-text-dimmed)">{field.label}:</span>
					<span class="line-clamp-2 min-w-0">{field.value}</span>
				</div>
			{/each}
		</div>
	{/if}

	{#if isDelete && proposal.status === 'pending'}
		<p class="mt-2 text-[11px] text-red-600 dark:text-red-400">{t('ai.action.deleteWarning')}</p>
	{/if}

	{#if proposal.status === 'error' && proposal.error}
		<p class="mt-2 text-[11px] text-red-600 dark:text-red-400">{proposal.error}</p>
	{/if}

	{#if proposal.status === 'pending'}
		<div class="mt-2.5 flex items-center gap-2">
			<button
				type="button"
				class="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-1.5 text-[11.5px] font-semibold text-white transition-opacity hover:opacity-90 {isDelete
					? 'bg-red-500'
					: 'bg-primary-500'}"
				onclick={approve}
			>
				<Icon name={isDelete ? 'lucide:trash-2' : 'lucide:check'} class="size-3.5" />
				{actionWord}
			</button>
			<button
				type="button"
				class="inline-flex items-center justify-center gap-1.5 rounded-xl border border-(--ui-border) bg-(--ui-bg-elevated) px-3 py-1.5 text-[11.5px] font-medium text-(--ui-text) transition-colors hover:border-red-500/50 hover:text-red-500"
				onclick={onReject}
			>
				<Icon name="lucide:x" class="size-3.5" />
				{t('ai.action.reject')}
			</button>
		</div>
	{/if}
</article>
