/**
 * Small, dependency-free Markdown subset for AI replies. Emits a token tree —
 * never raw HTML — so model output cannot inject markup. Supports headings,
 * paragraphs, lists, quotes, fenced code, rules, pipe tables, plus inline bold,
 * italic, code, and links restricted to http(s) or same-origin paths.
 */

export type AiInline =
	| { type: 'text'; value: string }
	| { type: 'strong'; value: string }
	| { type: 'em'; value: string }
	| { type: 'code'; value: string }
	| { type: 'link'; value: string; href: string; external: boolean };

export type AiBlock =
	| { type: 'heading'; level: number; text: string }
	| { type: 'paragraph'; text: string }
	| { type: 'list'; ordered: boolean; items: string[] }
	| { type: 'quote'; text: string }
	| { type: 'code'; lang?: string; code: string }
	| { type: 'table'; header: string[]; rows: string[][] }
	| { type: 'hr' };

function safeHref(raw: string): string | null {
	const url = raw.trim();
	if (!url) return null;
	if (url.startsWith('/') && !url.startsWith('//')) return url;
	if (/^https?:\/\//i.test(url)) return url;
	return null;
}

export function parseAiInline(text: string): AiInline[] {
	const nodes: AiInline[] = [];
	const pattern =
		/(`[^`]+`)|(\*\*[^*]+\*\*)|(__[^_]+__)|(\*[^*]+\*)|(_[^_]+_)|(\[[^\]]+\]\([^)\s]+\))/g;
	let last = 0;
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(text))) {
		if (match.index > last) nodes.push({ type: 'text', value: text.slice(last, match.index) });
		const token = match[0];
		if (token.startsWith('`')) {
			nodes.push({ type: 'code', value: token.slice(1, -1) });
		} else if (token.startsWith('**') || token.startsWith('__')) {
			nodes.push({ type: 'strong', value: token.slice(2, -2) });
		} else if (token.startsWith('*') || token.startsWith('_')) {
			nodes.push({ type: 'em', value: token.slice(1, -1) });
		} else {
			const link = token.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
			const href = link ? safeHref(link[2]) : null;
			if (link && href) {
				nodes.push({
					type: 'link',
					value: link[1],
					href,
					external: !href.startsWith('/')
				});
			} else {
				nodes.push({ type: 'text', value: token });
			}
		}
		last = pattern.lastIndex;
	}
	if (last < text.length) nodes.push({ type: 'text', value: text.slice(last) });
	return nodes;
}

function splitRow(line: string): string[] {
	return line
		.trim()
		.replace(/^\|/, '')
		.replace(/\|$/, '')
		.split('|')
		.map((cell) => cell.trim());
}

function isSeparator(line: string): boolean {
	return /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(line) && line.includes('-');
}

export function parseAiMarkdown(content: string): AiBlock[] {
	const src = content.replace(/\r\n?/g, '\n').trim();
	if (!src) return [];
	const lines = src.split('\n');
	const blocks: AiBlock[] = [];
	let paragraph: string[] = [];

	const flush = () => {
		if (paragraph.length) {
			blocks.push({ type: 'paragraph', text: paragraph.join('\n') });
			paragraph = [];
		}
	};

	let i = 0;
	while (i < lines.length) {
		const line = lines[i];

		const fence = line.match(/^```(\w+)?\s*$/);
		if (fence) {
			flush();
			const buf: string[] = [];
			i += 1;
			while (i < lines.length && !/^```\s*$/.test(lines[i])) {
				buf.push(lines[i]);
				i += 1;
			}
			i += 1;
			blocks.push({ type: 'code', lang: fence[1], code: buf.join('\n') });
			continue;
		}

		const heading = line.match(/^(#{1,6})\s+(.*)$/);
		if (heading) {
			flush();
			blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() });
			i += 1;
			continue;
		}

		if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
			flush();
			blocks.push({ type: 'hr' });
			i += 1;
			continue;
		}

		if (/^>\s?/.test(line)) {
			flush();
			const buf: string[] = [];
			while (i < lines.length && /^>\s?/.test(lines[i])) {
				buf.push(lines[i].replace(/^>\s?/, ''));
				i += 1;
			}
			blocks.push({ type: 'quote', text: buf.join('\n') });
			continue;
		}

		if (line.includes('|') && i + 1 < lines.length && isSeparator(lines[i + 1])) {
			flush();
			const header = splitRow(line);
			i += 2;
			const rows: string[][] = [];
			while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
				rows.push(splitRow(lines[i]));
				i += 1;
			}
			blocks.push({ type: 'table', header, rows });
			continue;
		}

		const ul = line.match(/^\s*[-*+]\s+(.*)$/);
		const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
		if (ul || ol) {
			flush();
			const ordered = Boolean(ol);
			const items: string[] = [];
			while (i < lines.length) {
				const match = ordered
					? lines[i].match(/^\s*\d+[.)]\s+(.*)$/)
					: lines[i].match(/^\s*[-*+]\s+(.*)$/);
				if (!match) break;
				items.push(match[1]);
				i += 1;
			}
			blocks.push({ type: 'list', ordered, items });
			continue;
		}

		if (line.trim() === '') {
			flush();
			i += 1;
			continue;
		}

		paragraph.push(line);
		i += 1;
	}
	flush();
	return blocks;
}
