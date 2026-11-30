<script lang="ts">
	import { browser } from '$app/environment';
	import { t } from '$lib/i18n/i18n.svelte';
	import Dialog from '$lib/components/ui/Dialog.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import QrCode from '$lib/components/ui/QrCode.svelte';
	import Icon from '$lib/components/ui/Icon.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { buildTableOrderUrl } from '$lib/restaurant/table-qr';
	import { ensureTableQrToken, rotateTableQrToken } from '$lib/restaurant/store';
	import type { RestaurantTable } from '$lib/restaurant/types';

	let {
		open = $bindable(false),
		table,
		merchantPubkey,
		branchId
	}: {
		open?: boolean;
		table: RestaurantTable | null;
		merchantPubkey: string;
		branchId: string;
	} = $props();

	let token = $state('');
	let busy = $state(false);

	$effect(() => {
		if (!open || !table) return;
		if (table.qrToken) {
			token = table.qrToken;
			return;
		}
		void ensureTableQrToken(table.id).then((value) => (token = value));
	});

	const url = $derived(
		table && token && browser
			? buildTableOrderUrl(window.location.origin, {
					merchantPubkey,
					branchId,
					tableId: table.id,
					tableName: table.name,
					sessionToken: token,
					sessionId: table.activeSessionId
				})
			: ''
	);

	async function copyLink() {
		if (!url) return;
		try {
			await navigator.clipboard.writeText(url);
			toast.success(t('restaurant.qrLinkCopied'));
		} catch {
			toast.error(t('restaurant.qrCopyFailed'));
		}
	}

	async function regenerate() {
		if (!table) return;
		busy = true;
		try {
			token = await rotateTableQrToken(table.id);
			toast.warning(t('restaurant.qrRegenerated'), t('restaurant.qrRegeneratedDesc'));
		} finally {
			busy = false;
		}
	}
</script>

<Dialog bind:open title={t('restaurant.tableQrTitle')} size="md">
	{#if table}
		<div class="space-y-4">
			<div class="flex items-center justify-between gap-2 rounded-xl bg-(--ui-bg-muted) px-3 py-2">
				<div>
					<div class="font-display text-[15px] font-bold">{table.name}</div>
					<div class="text-[11.5px] text-(--ui-text-muted)">
						{t('restaurant.area')}: {table.area} · {table.seats}
						{t('restaurant.seats')}
					</div>
				</div>
				<span
					class="rounded-md bg-primary-500/10 px-2 py-1 text-[10px] font-bold tracking-wider text-primary-600 uppercase dark:text-primary-400"
					>{t('restaurant.guestOrdering')}</span
				>
			</div>

			{#if url}
				<div class="flex flex-col items-center gap-2">
					<div class="rounded-2xl border border-(--ui-border) bg-white p-3 shadow-sm">
						<QrCode value={url} size={220} badge="store" />
					</div>
					<p class="text-center text-[11.5px] text-(--ui-text-muted)">
						{t('restaurant.scanToOrder')}
					</p>
				</div>

				<div class="rounded-lg border border-(--ui-border) bg-(--ui-bg-muted) p-2">
					<p class="font-mono text-[10.5px] break-all text-(--ui-text-muted)">{url}</p>
				</div>
			{:else}
				<div class="py-6 text-center text-[12px] text-(--ui-text-muted)">
					{t('restaurant.qrGenerating')}
				</div>
			{/if}

			<div class="grid grid-cols-2 gap-2">
				<Button variant="subtle" icon="lucide:copy" onclick={copyLink} disabled={!url}>
					{t('restaurant.copyLink')}
				</Button>
				{#if url}
					<Button
						color="primary"
						variant="solid"
						icon="lucide:external-link"
						href={url}
						target="_blank"
						rel="noreferrer"
					>
						{t('restaurant.openGuestView')}
					</Button>
				{/if}
			</div>

			<div class="flex items-center justify-between gap-2 border-t border-(--ui-border-muted) pt-3">
				<p class="max-w-[60%] text-[11px] text-(--ui-text-muted)">
					{t('restaurant.qrRotateHint')}
				</p>
				<Button
					size="sm"
					variant="ghost"
					icon="lucide:refresh-cw"
					onclick={regenerate}
					disabled={busy}
				>
					{t('restaurant.rotateQr')}
				</Button>
			</div>
		</div>
	{:else}
		<div class="flex items-center gap-2 py-6 text-[12px] text-(--ui-text-muted)">
			<Icon name="lucide:armchair" class="size-4" />
			{t('restaurant.selectTable')}
		</div>
	{/if}
</Dialog>
