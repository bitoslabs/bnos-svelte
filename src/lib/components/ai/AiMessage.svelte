<script lang="ts">
	import { resolve } from '$app/paths';
	import { cn } from '$lib/utils/cn';
	import { parseAiMarkdown, parseAiInline, type AiInline } from '$lib/ai/markdown';

	let {
		content,
		class: cls,
		size = 'md'
	}: { content: string; class?: string; size?: 'sm' | 'md' | 'lg' } = $props();

	const blocks = $derived(parseAiMarkdown(content));
	const sizeClass = $derived(
		size === 'lg' ? 'text-[15px] leading-relaxed' : size === 'sm' ? 'text-[12px]' : 'text-[13px]'
	);
	const headingSize = [
		'',
		'text-[15px]',
		'text-[14px]',
		'text-[13.5px]',
		'text-[13px]',
		'text-[13px]'
	];
</script>

<!-- eslint-disable svelte/no-navigation-without-resolve -- links come from model output -->
{#snippet inline(nodes: AiInline[])}
	{#each nodes as node, i (i)}
		{#if node.type === 'text'}{node.value}
		{:else if node.type === 'strong'}<strong class="font-semibold text-(--ui-text)"
				>{node.value}</strong
			>
		{:else if node.type === 'em'}<em>{node.value}</em>
		{:else if node.type === 'code'}<code
				class="rounded bg-(--ui-bg-accented) px-1 py-0.5 font-mono text-[0.85em] text-(--ui-text)"
				>{node.value}</code
			>
		{:else if node.type === 'link'}<a
				href={node.external ? node.href : resolve(node.href as '/')}
				target={node.external ? '_blank' : undefined}
				rel={node.external ? 'noopener noreferrer nofollow' : undefined}
				class="text-primary-600 underline decoration-primary-500/40 underline-offset-2 hover:decoration-primary-500 dark:text-primary-400"
				>{node.value}</a
			>
		{/if}
	{/each}
{/snippet}
<!-- eslint-enable svelte/no-navigation-without-resolve -->

<div class={cn('space-y-2 leading-relaxed text-(--ui-text-muted)', sizeClass, cls)}>
	{#each blocks as block, i (i)}
		{#if block.type === 'heading'}
			<svelte:element
				this={'h' + Math.min(block.level + 2, 6)}
				class={cn(
					'font-display font-semibold text-(--ui-text)',
					headingSize[block.level] ?? 'text-[13px]',
					i > 0 && 'mt-3'
				)}
			>
				{@render inline(parseAiInline(block.text))}
			</svelte:element>
		{:else if block.type === 'paragraph'}
			<p class="whitespace-pre-line">{@render inline(parseAiInline(block.text))}</p>
		{:else if block.type === 'list'}
			{#if block.ordered}
				<ol class="list-decimal space-y-1 pl-5">
					{#each block.items as item, j (j)}<li>{@render inline(parseAiInline(item))}</li>{/each}
				</ol>
			{:else}
				<ul class="list-disc space-y-1 pl-5">
					{#each block.items as item, j (j)}<li>{@render inline(parseAiInline(item))}</li>{/each}
				</ul>
			{/if}
		{:else if block.type === 'quote'}
			<blockquote
				class="border-l-2 border-(--ui-border-accented) pl-3 text-(--ui-text-dimmed) italic"
			>
				{@render inline(parseAiInline(block.text))}
			</blockquote>
		{:else if block.type === 'code'}
			<pre
				class="overflow-x-auto rounded-lg border border-(--ui-border) bg-(--ui-bg-muted) p-2.5 text-[11.5px]"><code
					class="font-mono text-(--ui-text)">{block.code}</code
				></pre>
		{:else if block.type === 'table'}
			<div class="overflow-x-auto rounded-lg border border-(--ui-border)">
				<table class="w-full border-collapse text-[12px]">
					<thead>
						<tr class="bg-(--ui-bg-muted)">
							{#each block.header as cell, j (j)}
								<th
									class="border-b border-(--ui-border) px-2.5 py-1.5 text-left font-semibold text-(--ui-text)"
								>
									{@render inline(parseAiInline(cell))}
								</th>
							{/each}
						</tr>
					</thead>
					<tbody>
						{#each block.rows as row, r (r)}
							<tr>
								{#each row as cell, c (c)}
									<td class="border-b border-(--ui-border-muted) px-2.5 py-1.5 align-top">
										{@render inline(parseAiInline(cell))}
									</td>
								{/each}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else if block.type === 'hr'}
			<hr class="border-(--ui-border-muted)" />
		{/if}
	{/each}
</div>
