<script lang="ts">
	import Icon from '$lib/components/ui/Icon.svelte';
	import { t } from '$lib/i18n/i18n.svelte';
	import type { AiArtifact, AiChartDatum } from '$lib/ai/artifacts';

	let { artifact, onJump }: { artifact: AiArtifact; onJump?: (messageId: string) => void } =
		$props();

	const CHART_PALETTE = [
		'var(--ui-color-primary-500)',
		'#38bdf8',
		'#a78bfa',
		'#fbbf24',
		'#34d399',
		'#f87171'
	];

	const kindLabel = $derived(
		artifact.kind === 'chart' ? t('ai.artifactChart') : t('ai.artifactTable')
	);

	const kindIcon = $derived(artifact.kind === 'chart' ? 'lucide:bar-chart-3' : 'lucide:table');

	function formatValue(value: number, unit?: string): string {
		const num = Number.isInteger(value) ? String(value) : value.toFixed(1);
		return unit ? `${num} ${unit}` : num;
	}

	function plain(text: string): string {
		return text
			.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
			.replace(/\*\*([^*]+)\*\*/g, '$1')
			.replace(/\*([^*]+)\*/g, '$1')
			.replace(/`([^`]+)`/g, '$1');
	}

	function linePoints(data: AiChartDatum[]) {
		const w = 260;
		const h = 92;
		const padX = 16;
		const padY = 12;
		const maxVal = Math.max(...data.map((d) => d.value), 1);
		const stepX = data.length > 1 ? (w - padX * 2) / (data.length - 1) : 0;
		return data.map((d, idx) => ({
			x: data.length === 1 ? w / 2 : padX + idx * stepX,
			y: h - padY - (Math.max(0, d.value) / maxVal) * (h - padY * 2),
			label: d.label,
			value: d.value
		}));
	}

	function donutSegments(data: AiChartDatum[]) {
		const total = data.reduce((sum, d) => sum + Math.max(0, d.value), 0) || 1;
		const r = 34;
		const circ = 2 * Math.PI * r;
		let offset = 0;
		return data.map((d, idx) => {
			const frac = Math.max(0, d.value) / total;
			const len = frac * circ;
			const seg = {
				label: d.label,
				value: d.value,
				pct: Math.round(frac * 100),
				color: d.color ?? CHART_PALETTE[idx % CHART_PALETTE.length],
				dashArray: `${len} ${circ - len}`,
				dashOffset: -offset
			};
			offset += len;
			return seg;
		});
	}

	function jumpToMessage() {
		if (onJump) {
			onJump(artifact.messageId);
			return;
		}
		const el = document.getElementById(`ai-msg-${artifact.messageId}`);
		el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
	}
</script>

<article class="rounded-2xl border border-(--ui-border) bg-(--ui-bg-elevated) p-3">
	<div class="mb-2 flex items-center justify-between gap-2">
		<span
			class="inline-flex items-center gap-1 text-[10px] font-semibold tracking-wider text-(--ui-text-muted) uppercase"
		>
			<Icon name={kindIcon} class="size-3 text-primary-500" />
			{kindLabel}
		</span>
		<button
			type="button"
			onclick={jumpToMessage}
			title={t('ai.jumpToMessage')}
			aria-label={t('ai.jumpToMessage')}
			class="rounded-md p-1 text-(--ui-text-muted) transition-colors hover:bg-(--ui-bg-muted) hover:text-(--ui-text)"
		>
			<Icon name="lucide:corner-down-right" class="size-3" />
		</button>
	</div>

	{#if artifact.kind === 'chart'}
		{#if artifact.title}
			<div class="mb-2 text-xs font-semibold text-(--ui-text)">{plain(artifact.title)}</div>
		{/if}

		{#if artifact.chartType === 'bar'}
			{@const maxVal = Math.max(...artifact.data.map((d) => d.value), 1)}
			<div class="space-y-1.5">
				{#each artifact.data as d, di (di)}
					{@const pct = Math.max(2, Math.round((Math.max(0, d.value) / maxVal) * 100))}
					{@const color = d.color ?? CHART_PALETTE[di % CHART_PALETTE.length]}
					<div>
						<div class="mb-0.5 flex items-center justify-between text-[11px]">
							<span class="truncate text-(--ui-text)">{plain(d.label)}</span>
							<span class="font-mono font-semibold text-(--ui-text)">
								{formatValue(d.value, artifact.unit)}
							</span>
						</div>
						<div class="h-1.5 w-full overflow-hidden rounded-full bg-(--ui-bg-muted)">
							<div
								class="h-full rounded-full"
								style="width: {pct}%; background-color: {color};"
							></div>
						</div>
					</div>
				{/each}
			</div>
		{:else if artifact.chartType === 'line'}
			{@const pts = linePoints(artifact.data)}
			{@const polyline = pts.map((p) => `${p.x},${p.y}`).join(' ')}
			<div>
				<svg viewBox="0 0 260 96" class="h-24 w-full overflow-visible">
					<line x1="12" y1="82" x2="248" y2="82" stroke="var(--ui-border)" stroke-width="1" />
					<polyline
						fill="none"
						stroke="var(--ui-color-primary-500)"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						points={polyline}
					/>
					{#each pts as pt, pi (pi)}
						<circle cx={pt.x} cy={pt.y} r="3.2" fill="var(--ui-color-primary-500)">
							<title>{plain(pt.label)}: {formatValue(pt.value, artifact.unit)}</title>
						</circle>
					{/each}
				</svg>
				<div class="mt-1 flex justify-between gap-1 text-[10px] text-(--ui-text-muted)">
					{#each artifact.data as d, di (di)}
						<span class="truncate">{plain(d.label)}</span>
					{/each}
				</div>
			</div>
		{:else}
			{@const segs = donutSegments(artifact.data)}
			<div class="flex items-center gap-3">
				<svg viewBox="0 0 90 90" class="h-20 w-20 shrink-0 -rotate-90">
					{#each segs as seg, si (si)}
						<circle
							cx="45"
							cy="45"
							r="34"
							fill="none"
							stroke={seg.color}
							stroke-width="11"
							stroke-dasharray={seg.dashArray}
							stroke-dashoffset={seg.dashOffset}
						>
							<title>{plain(seg.label)}: {formatValue(seg.value, artifact.unit)} ({seg.pct}%)</title
							>
						</circle>
					{/each}
				</svg>
				<div class="min-w-0 flex-1 space-y-1">
					{#each segs as seg, si (si)}
						<div class="flex items-center justify-between gap-2 text-[11px]">
							<span class="flex min-w-0 items-center gap-1.5 truncate">
								<span class="size-2 shrink-0 rounded-full" style="background-color: {seg.color};"
								></span>
								<span class="truncate text-(--ui-text)">{plain(seg.label)}</span>
							</span>
							<span class="shrink-0 font-mono text-[10px] text-(--ui-text-muted)">
								{formatValue(seg.value, artifact.unit)} ({seg.pct}%)
							</span>
						</div>
					{/each}
				</div>
			</div>
		{/if}
	{:else}
		{#if artifact.title}
			<div class="mb-2 text-xs font-semibold text-(--ui-text)">{plain(artifact.title)}</div>
		{/if}
		<div
			class="max-h-56 overflow-auto rounded-xl border border-(--ui-border) bg-(--ui-bg-muted)/60"
		>
			<table class="w-full border-collapse text-left text-[11px]">
				<thead>
					<tr class="sticky top-0 border-b border-(--ui-border) bg-(--ui-bg-muted)">
						{#each artifact.headers as header, hi (hi)}
							<th class="px-2.5 py-1.5 font-semibold whitespace-nowrap text-(--ui-text)">
								{plain(header)}
							</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each artifact.rows as row, ri (ri)}
						<tr class="border-b border-(--ui-border-muted) last:border-b-0">
							{#each row as cell, ci (ci)}
								<td class="px-2.5 py-1.5 whitespace-nowrap text-(--ui-text-muted)">
									{plain(cell)}
								</td>
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
</article>
