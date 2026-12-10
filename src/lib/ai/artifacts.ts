/**
 * Extract viewable artifacts (charts + tables) from assistant replies.
 *
 * The copilot answers with Markdown, so richer results are embedded inline:
 * - fenced ```chart / ```json blocks whose JSON body is `{ type, title, unit, data }`
 * - GitHub-flavoured Markdown tables
 *
 * These are pulled out into cards so the drawer and the full AI page can show
 * the same artifact UX. Purely derived from message content — nothing is stored.
 */
import type { AiChatMessage } from './assistant.svelte';

export interface AiChartDatum {
	label: string;
	value: number;
	color?: string;
}

export type AiChartKind = 'bar' | 'line' | 'donut';

export interface AiChartArtifact {
	id: string;
	kind: 'chart';
	messageId: string;
	createdAt: string;
	title: string;
	chartType: AiChartKind;
	unit?: string;
	data: AiChartDatum[];
}

export interface AiTableArtifact {
	id: string;
	kind: 'table';
	messageId: string;
	createdAt: string;
	title: string;
	headers: string[];
	rows: string[][];
}

export type AiArtifact = AiChartArtifact | AiTableArtifact;

interface ParsedChart {
	chartType: AiChartKind;
	title: string;
	unit?: string;
	data: AiChartDatum[];
}

function parseChartSpec(raw: string): ParsedChart | null {
	try {
		const parsed = JSON.parse(raw.trim()) as Record<string, unknown>;
		if (!parsed || !Array.isArray(parsed.data) || parsed.data.length === 0) return null;

		const data = (parsed.data as unknown[])
			.filter((d): d is Record<string, unknown> => !!d && typeof d === 'object')
			.map((d) => ({
				label: String(d.label ?? ''),
				value: Number(d.value) || 0,
				color: typeof d.color === 'string' ? d.color : undefined
			}))
			.filter((d) => d.label.length > 0);

		if (data.length === 0) return null;

		const chartType: AiChartKind =
			parsed.type === 'line' || parsed.type === 'donut' || parsed.type === 'bar'
				? parsed.type
				: 'bar';

		return {
			chartType,
			title: typeof parsed.title === 'string' ? parsed.title : '',
			unit: typeof parsed.unit === 'string' ? parsed.unit : undefined,
			data
		};
	} catch {
		return null;
	}
}

function splitTableRow(line: string): string[] {
	return line
		.trim()
		.replace(/^\|/, '')
		.replace(/\|$/, '')
		.split('|')
		.map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
	return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(line.trim());
}

function extractCharts(message: AiChatMessage): AiChartArtifact[] {
	const artifacts: AiChartArtifact[] = [];
	const content = message.content.replace(/\r\n/g, '\n');
	const fence = /```(chart|json)?[ \t]*\n([\s\S]*?)```/gi;
	let match: RegExpExecArray | null;
	let index = 0;

	while ((match = fence.exec(content)) !== null) {
		const lang = (match[1] ?? '').toLowerCase();
		if (lang && lang !== 'chart' && lang !== 'json') continue;
		const spec = parseChartSpec(match[2]);
		if (!spec) continue;
		artifacts.push({
			id: `${message.id}::chart::${index++}`,
			kind: 'chart',
			messageId: message.id,
			createdAt: message.createdAt,
			...spec
		});
	}

	return artifacts;
}

function extractTables(message: AiChatMessage): AiTableArtifact[] {
	const text = message.content.replace(/\r\n/g, '\n').replace(/```[\s\S]*?```/g, '');
	const lines = text.split('\n');
	const artifacts: AiTableArtifact[] = [];
	let index = 0;
	let i = 0;

	while (i < lines.length - 1) {
		const line = lines[i].trim();
		if (line.includes('|') && isTableSeparator(lines[i + 1])) {
			const headers = splitTableRow(line);
			const rows: string[][] = [];
			i += 2;
			while (i < lines.length && lines[i].trim().includes('|')) {
				rows.push(splitTableRow(lines[i]));
				i++;
			}
			if (headers.length > 0 && rows.length > 0) {
				artifacts.push({
					id: `${message.id}::table::${index++}`,
					kind: 'table',
					messageId: message.id,
					createdAt: message.createdAt,
					title: headers.slice(0, 2).join(' · '),
					headers,
					rows
				});
			}
			continue;
		}
		i++;
	}

	return artifacts;
}

/** Extract charts and tables from finished assistant messages. */
export function extractAiArtifacts(messages: AiChatMessage[]): AiArtifact[] {
	const artifacts: AiArtifact[] = [];
	for (const message of messages) {
		if (message.role !== 'assistant' || message.streaming) continue;
		artifacts.push(...extractCharts(message), ...extractTables(message));
	}
	return artifacts;
}
