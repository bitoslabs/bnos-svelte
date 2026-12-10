/**
 * AI copilot state + transport router.
 *
 * - `bdgo` mode → built-in service via `bdgoAi.chat` (live SSE streaming).
 * - `custom` mode → third-party provider (BYOK) called directly, with the key
 *   read from the device-local secret store.
 *
 * Answers are advisory only: the copilot never mutates orders, inventory,
 * customers, or finance. It reads aggregate, privacy-scoped context built by
 * `context.ts` and falls back to a local summary when no provider is reachable.
 */
import { browser } from '$app/environment';
import { aiSettings } from './settings.svelte';
import { aiSecrets, CUSTOM_PROVIDER_PRESETS, type CustomAiProvider } from './secrets.svelte';
import {
	bdgoAi,
	type BdgoChatMessage,
	type BdgoContentPart,
	type BdgoToolTurn
} from './bdgo-client.svelte';
import { AI_TOOLS, actionsFromToolResults, executeAiTool } from './tools';
import {
	buildScopedBusinessContext,
	type AiContextTrace,
	type ScopedBusinessContext
} from './context';
import { applyProposal, parseActions, type AiActionProposal } from './actions';

export type AiSource = 'bdgo' | 'custom' | 'local-offline';

export interface AiAttachment {
	id: string;
	kind: 'image';
	name: string;
	mimeType: string;
	sizeBytes: number;
	dataUrl: string;
}

export interface AiChatMessage {
	id: string;
	role: 'user' | 'assistant';
	content: string;
	createdAt: string;
	source?: AiSource;
	streaming?: boolean;
	attachments?: AiAttachment[];
	traces?: AiContextTrace[];
	actions?: AiActionProposal[];
}

export interface AiSession {
	id: string;
	title: string;
	createdAt: string;
	updatedAt: string;
	pinned?: boolean;
	messages: AiChatMessage[];
}

export interface ConnectionTestResult {
	ok: boolean;
	status: 'connected' | 'invalid_key' | 'cors_blocked' | 'unreachable' | 'missing_key';
	message: string;
	latencyMs?: number;
}

const SESSIONS_KEY = 'bnos-os:ai-sessions';
const PROMPTS_KEY = 'bnos-os:ai-prompts';
const MAX_SESSIONS = 100;
const MAX_PROMPTS = 50;
const UNTITLED = 'New chat';

function deriveTitle(text: string): string {
	const clean = text.replace(/\s+/g, ' ').trim();
	return clean.length > 48 ? `${clean.slice(0, 48).trimEnd()}…` : clean || UNTITLED;
}

function isSession(value: unknown): value is AiSession {
	if (!value || typeof value !== 'object') return false;
	const session = value as Record<string, unknown>;
	return (
		typeof session.id === 'string' &&
		typeof session.title === 'string' &&
		Array.isArray(session.messages)
	);
}

const SYSTEM_HINT =
	'You are BNOS AI, a concise commerce copilot for a point-of-sale and retail business. ' +
	'Answer using only the provided aggregate context; never invent sales, stock, or customer data. ' +
	'Format replies with short Markdown headings, tables, and bullet lists.';

const ACTION_HINT =
	' Always reply in the same language the user wrote in (Lao, Thai, or English) and use the store currency. ' +
	'Prefer the provided tools: call products_list/categories_list/units_list to read data, and propose_categories_create, propose_products_create, or propose_action to change records. Only use a fenced action block if tools are unavailable. ' +
	'You may PROPOSE creating, updating, or deleting records only when the user explicitly asks. Never claim a record is saved — the user must approve it first. ' +
	'Use kind "<entity>.<op>", where entity is one of product, category, unit, modifierGroup, customer, supplier, expense, income, promotion, membership, staff and op is create, update, or delete. ' +
	'You may emit MULTIPLE fenced blocks (one per record or batch); a block may hold one action object or a JSON array. ' +
	'BULK: category.create may use {"names":["Food","Drinks"]}; product.create may use {"items":[{...},{...}]} (up to 100). ' +
	'Product categories are matched by name and auto-created when missing. Prices may be written as number or text ("15,000₭", "K15,000", "15000"); they are parsed to the store currency automatically. ' +
	'For update set target (record name/number) and only changed fields; for delete set target and an empty payload. ' +
	'Example — build a café catalog in one reply:\n' +
	'```action\n{"kind":"category.create","payload":{"names":["Cafe","Drinks"]}}\n```\n' +
	'```action\n{"kind":"product.create","payload":{"items":[{"name":"Espresso","price":15000,"category":"Cafe"},{"name":"Latte","price":25000,"category":"Cafe"},{"name":"Iced Tea","price":20000,"category":"Drinks"}]}}\n```\n' +
	'Payloads use plain field names (name, price, amount, category, type, value, period, role, email, phone, address, description, sku, payee, payer, contactName, status). ' +
	'Products also accept image (URL), images, barcode, costPrice, compareAtPrice, tags, available, isPublic, trackInventory, unitId, stockLevel, lowStockThreshold, sortOrder, prepTime, minimumPrice, taxRate, taxInclusive, taxable; status active|inactive|archived|draft. ' +
	'Categories accept icon, color, sortOrder, parent (name), status; units accept symbol, precision, type, baseUnit (name), conversionFactor; modifier groups accept selectionType, required, minSelections, maxSelections, modifiers. ' +
	'Omit unknown fields and never invent IDs. Never create or modify orders, payments, or stock movements.';

function systemHint(): string {
	const base = aiSettings.state.safety.allowAiActions
		? SYSTEM_HINT.replace('You cannot change records', 'You can propose new catalog records')
		: `${SYSTEM_HINT} You cannot change records — give clear recommendations the cashier or owner can apply themselves.`;
	return aiSettings.state.safety.allowAiActions ? `${base}${ACTION_HINT}` : base;
}

let seq = 0;
const makeId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${(seq++).toString(36)}`;

function offlineReply(prompt: string, scoped: ScopedBusinessContext, reason?: string): string {
	const { counts } = scoped;
	const parts: string[] = [];
	if (reason) parts.push(`*Local assistant — ${reason}*`);

	if (/\b(summary|overview|status|how|sales|revenue|stock|inventory|today)\b/i.test(prompt)) {
		const rows = [
			`| Orders | ${counts.orders} |`,
			`| Revenue today | ${counts.todaysRevenue.toFixed(2)} |`,
			`| Revenue this month | ${counts.monthRevenue.toFixed(2)} |`,
			`| Products | ${counts.products} |`,
			`| Low stock | ${counts.lowStock} |`,
			`| Out of stock | ${counts.outOfStock} |`,
			`| Customers | ${counts.customers} |`
		].join('\n');
		parts.push(`## Business snapshot\n| Metric | Value |\n| :--- | ---: |\n${rows}`);
	} else {
		parts.push(`## Scoped context\n${scoped.contextText}`);
	}

	parts.push(
		'> Connect the built-in AI service or a custom provider key in **Settings → AI** for full answers.'
	);
	return parts.join('\n\n');
}

class AiAssistantStore {
	open = $state(false);
	busy = $state(false);
	messages = $state<AiChatMessage[]>([]);
	lastTraces = $state<AiContextTrace[]>([]);
	sessions = $state<AiSession[]>([]);
	activeSessionId = $state<string | null>(null);
	promptHistory = $state<string[]>([]);
	#abortController: AbortController | null = null;
	#loaded = false;

	init() {
		if (this.#loaded || !browser) return;
		this.#loaded = true;
		try {
			const raw = localStorage.getItem(SESSIONS_KEY);
			if (raw) {
				const parsed = JSON.parse(raw) as unknown;
				if (Array.isArray(parsed)) {
					this.sessions = parsed
						.filter(isSession)
						.filter((session) => session.messages.length > 0)
						.slice(0, MAX_SESSIONS);
				}
			}
		} catch {
			/* ignore malformed storage */
		}
		try {
			const raw = localStorage.getItem(PROMPTS_KEY);
			if (raw) {
				const parsed = JSON.parse(raw) as unknown;
				if (Array.isArray(parsed)) {
					this.promptHistory = parsed
						.filter((prompt): prompt is string => typeof prompt === 'string')
						.slice(0, MAX_PROMPTS);
				}
			}
		} catch {
			/* ignore malformed storage */
		}
		if (this.sessions.length) {
			const latest = [...this.sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
			this.activate(latest.id);
		}
	}

	toggleDrawer(next?: boolean) {
		this.open = next ?? !this.open;
	}

	cancel() {
		this.#abortController?.abort();
	}

	newSession(): string {
		const active = this.findSession(this.activeSessionId);
		if (active && active.messages.length === 0) {
			this.messages = [];
			this.lastTraces = [];
			return active.id;
		}
		this.syncActive();
		const id = makeId('chat');
		const now = new Date().toISOString();
		const session: AiSession = {
			id,
			title: '',
			createdAt: now,
			updatedAt: now,
			messages: []
		};
		this.sessions = [session, ...this.sessions].slice(0, MAX_SESSIONS);
		this.activeSessionId = id;
		this.messages = [];
		this.lastTraces = [];
		this.persist();
		return id;
	}

	clearChat() {
		this.#abortController?.abort();
		this.newSession();
	}

	switchSession(id: string) {
		if (id === this.activeSessionId) return;
		if (!this.findSession(id)) return;
		if (this.busy) this.cancel();
		this.syncActive();
		this.activate(id);
	}

	renameSession(id: string, title: string) {
		const session = this.findSession(id);
		if (!session) return;
		session.title = title.trim().slice(0, 80);
		session.updatedAt = new Date().toISOString();
		this.persist();
	}

	togglePin(id: string) {
		const session = this.findSession(id);
		if (!session) return;
		session.pinned = !session.pinned;
		this.persist();
	}

	deleteSession(id: string) {
		const wasActive = id === this.activeSessionId;
		this.sessions = this.sessions.filter((session) => session.id !== id);
		if (wasActive) {
			this.activeSessionId = null;
			this.messages = [];
			this.lastTraces = [];
			const next = this.mostRecentSession();
			if (next) this.activate(next.id);
		}
		this.persist();
	}

	private findSession(id: string | null): AiSession | undefined {
		if (!id) return undefined;
		return this.sessions.find((session) => session.id === id);
	}

	private mostRecentSession(): AiSession | null {
		if (!this.sessions.length) return null;
		return [...this.sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
	}

	private activate(id: string) {
		const session = this.findSession(id);
		if (!session) return;
		this.activeSessionId = id;
		this.messages = session.messages.slice();
		this.lastTraces = [];
	}

	private syncActive() {
		const session = this.findSession(this.activeSessionId);
		if (!session) return;
		session.messages = this.messages.slice();
		session.updatedAt = new Date().toISOString();
		if (!session.title.trim()) {
			const firstUser = this.messages.find(
				(message) => message.role === 'user' && message.content.trim().length > 0
			);
			if (firstUser) session.title = deriveTitle(firstUser.content);
		}
		this.persist();
	}

	private recordPrompt(text: string) {
		const clean = text.trim();
		if (!clean) return;
		this.promptHistory = [clean, ...this.promptHistory.filter((prompt) => prompt !== clean)].slice(
			0,
			MAX_PROMPTS
		);
		try {
			localStorage.setItem(PROMPTS_KEY, JSON.stringify(this.promptHistory));
		} catch {
			/* storage unavailable */
		}
	}

	private persist() {
		try {
			localStorage.setItem(SESSIONS_KEY, JSON.stringify(this.sessions));
			return;
		} catch {
			/* likely quota exceeded — retry without image payloads below */
		}
		try {
			const slim = this.sessions.map((session) => ({
				...session,
				messages: session.messages.map((message) => ({
					...message,
					attachments: message.attachments?.map((attachment) => ({
						...attachment,
						dataUrl: ''
					}))
				}))
			}));
			localStorage.setItem(SESSIONS_KEY, JSON.stringify(slim));
		} catch {
			/* storage unavailable */
		}
	}

	async sendMessage(rawPrompt: string, attachments: AiAttachment[] = []) {
		const prompt = rawPrompt.trim();
		if ((!prompt && attachments.length === 0) || this.busy) return;

		const displayPrompt =
			prompt ||
			(attachments.length
				? 'Analyze the attached image and suggest next steps.'
				: 'Give me a business summary.');

		if (!this.findSession(this.activeSessionId)) this.newSession();
		this.recordPrompt(displayPrompt);

		this.messages = [
			...this.messages,
			{
				id: makeId('msg'),
				role: 'user',
				content: displayPrompt,
				createdAt: new Date().toISOString(),
				attachments: attachments.length ? attachments : undefined
			}
		];
		this.busy = true;
		const controller = new AbortController();
		this.#abortController = controller;
		const { signal } = controller;

		try {
			const scoped = await buildScopedBusinessContext();
			if (signal.aborted) return;
			this.lastTraces = scoped.traces;
			const mode = aiSettings.state.mode;

			if (mode === 'bdgo') {
				const base = aiSettings.state.bdgo.baseUrl.trim();
				if (!base) {
					this.pushAssistant(offlineReply(displayPrompt, scoped), 'local-offline', scoped);
					return;
				}

				const streamId = makeId('msg');
				this.messages = [
					...this.messages,
					{
						id: streamId,
						role: 'assistant',
						content: '',
						createdAt: new Date().toISOString(),
						source: 'bdgo',
						streaming: true,
						traces: scoped.traces
					}
				];

				try {
					const result = await this.callBdgo(
						scoped,
						(fullText) => {
							this.messages = this.messages.map((m) =>
								m.id === streamId ? { ...m, content: fullText } : m
							);
						},
						signal
					);
					const actions = result.actions.map((action, index) => ({
						...action,
						id: `${streamId}::action::${index}`
					}));
					this.messages = this.messages.map((m) =>
						m.id === streamId
							? {
									...m,
									content: result.text,
									streaming: false,
									actions: actions.length ? actions : undefined
								}
							: m
					);
				} catch (err) {
					if (signal.aborted) {
						this.finishStoppedStream(streamId);
						return;
					}
					const reason = err instanceof Error ? err.message : 'AI service unreachable';
					this.messages = this.messages.map((m) =>
						m.id === streamId
							? {
									...m,
									content: offlineReply(displayPrompt, scoped, reason),
									source: 'local-offline',
									streaming: false
								}
							: m
					);
				}
				return;
			}

			const preset = CUSTOM_PROVIDER_PRESETS[aiSettings.state.custom.provider];
			const apiKey = aiSecrets.getKey(aiSettings.state.custom.provider);
			const base = aiSettings.state.custom.baseUrl.trim().replace(/\/+$/, '');
			if (!base || (preset.requiresKey && !apiKey)) {
				const reason = preset.requiresKey && !apiKey ? `No ${preset.label} API key set` : undefined;
				this.pushAssistant(offlineReply(displayPrompt, scoped, reason), 'local-offline', scoped);
				return;
			}

			try {
				const content = await this.callCustomProvider(apiKey, scoped, signal);
				if (signal.aborted) return;
				this.pushAssistant(content, 'custom', scoped);
			} catch {
				if (signal.aborted) return;
				this.pushAssistant(
					offlineReply(displayPrompt, scoped, `${preset.label} unreachable or CORS-blocked`),
					'local-offline',
					scoped
				);
			}
		} finally {
			this.busy = false;
			if (this.#abortController === controller) this.#abortController = null;
			this.syncActive();
		}
	}

	private finishStoppedStream(streamId: string) {
		this.messages = this.messages
			.filter((m) => m.id !== streamId || m.content.trim().length > 0)
			.map((m) => (m.id === streamId ? { ...m, streaming: false } : m));
	}

	private parseForMessage(id: string, content: string) {
		if (!aiSettings.state.safety.allowAiActions) {
			return { content, actions: [] as AiActionProposal[] };
		}
		return parseActions(id, content);
	}

	private pushAssistant(content: string, source: AiSource, scoped: ScopedBusinessContext) {
		const id = makeId('msg');
		const parsed = this.parseForMessage(id, content);
		this.messages = [
			...this.messages,
			{
				id,
				role: 'assistant',
				content: parsed.content,
				createdAt: new Date().toISOString(),
				source,
				traces: scoped.traces,
				actions: parsed.actions.length ? parsed.actions : undefined
			}
		];
	}

	async approveAction(messageId: string, actionId: string) {
		if (!aiSettings.state.safety.allowAiActions) return;
		const action = this.messages
			.find((message) => message.id === messageId)
			?.actions?.find((item) => item.id === actionId);
		if (!action || action.status !== 'pending') return;
		try {
			await applyProposal(action);
			action.status = 'approved';
		} catch (error) {
			action.status = 'error';
			action.error = error instanceof Error ? error.message : 'Could not apply this action.';
		}
		this.syncActive();
	}

	rejectAction(messageId: string, actionId: string) {
		const action = this.messages
			.find((message) => message.id === messageId)
			?.actions?.find((item) => item.id === actionId);
		if (!action) return;
		action.status = 'rejected';
		this.syncActive();
	}

	private chatMessages(): BdgoChatMessage[] {
		return this.messages
			.filter((m) => !m.streaming && m.content.trim().length > 0)
			.slice(-8)
			.map((m) => {
				const images = (m.attachments ?? []).filter((a) => a.dataUrl);
				if (m.role === 'user' && images.length > 0) {
					const parts: BdgoContentPart[] = [
						{ type: 'text', text: m.content },
						...images.map((img) => ({
							type: 'image' as const,
							imageUrl: img.dataUrl,
							mimeType: img.mimeType
						}))
					];
					return { role: 'user', content: parts };
				}
				return { role: m.role, content: m.content };
			});
	}

	private toolMessages(): BdgoToolTurn[] {
		return this.messages
			.filter((m) => !m.streaming && m.content.trim().length > 0)
			.slice(-10)
			.map((m) => ({ role: m.role, content: m.content }));
	}

	private async callBdgo(
		scoped: ScopedBusinessContext,
		onDelta: (fullText: string) => void,
		signal?: AbortSignal
	): Promise<{ text: string; actions: AiActionProposal[] }> {
		const context = `${systemHint()}\n\n${scoped.contextText}`;

		if (aiSettings.state.safety.allowAiActions) {
			try {
				const outcome = await bdgoAi.chatWithTools({
					context,
					messages: this.toolMessages(),
					tools: AI_TOOLS,
					toolNames: AI_TOOLS.map((tool) => tool.name),
					executeTool: ({ name, args }) => executeAiTool(name, args),
					onDelta: (_delta, fullText) => onDelta(fullText),
					signal
				});
				const actions = actionsFromToolResults(outcome.results);
				const legacy = parseActions('tools', outcome.text);
				return {
					text: legacy.content,
					actions: [...actions, ...legacy.actions]
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : '';
				const toolsUnsupported = /HTTP (400|404|405|422|501)/.test(message);
				if (!toolsUnsupported) throw error;
				// Fall back to the prompt-based action protocol below.
			}
		}

		const text = await bdgoAi.chat({
			context,
			messages: this.chatMessages(),
			onDelta: (_delta, fullText) => onDelta(fullText),
			signal
		});
		if (!aiSettings.state.safety.allowAiActions) return { text, actions: [] };
		const parsed = parseActions('chat', text);
		return { text: parsed.content, actions: parsed.actions };
	}

	private async callCustomProvider(
		apiKey: string,
		scoped: ScopedBusinessContext,
		signal?: AbortSignal
	): Promise<string> {
		const custom = aiSettings.state.custom;
		const base = custom.baseUrl.trim().replace(/\/+$/, '');
		const systemPrompt = `${systemHint()}\n\n${scoped.contextText}`;
		const recent = this.messages.filter((m) => m.content.trim()).slice(-8);

		if (custom.provider === 'anthropic') {
			const messages = recent.map((m) => {
				const images = (m.attachments ?? []).filter((a) => a.dataUrl);
				if (m.role === 'user' && images.length > 0) {
					return {
						role: 'user',
						content: [
							...images.map((img) => ({
								type: 'image',
								source: {
									type: 'base64',
									media_type: img.mimeType || 'image/jpeg',
									data: img.dataUrl.split(',')[1] ?? ''
								}
							})),
							{ type: 'text', text: m.content }
						]
					};
				}
				return { role: m.role, content: m.content };
			});

			const res = await fetch(`${base}/messages`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'x-api-key': apiKey,
					'anthropic-version': '2023-06-01',
					'anthropic-dangerous-direct-browser-access': 'true'
				},
				body: JSON.stringify({
					model: custom.model || 'claude-sonnet-4-20250514',
					max_tokens: custom.maxOutputTokens || 2048,
					temperature: custom.temperature ?? 0.3,
					system: systemPrompt,
					messages
				}),
				signal
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const data = (await res.json()) as { content?: { text?: string }[] };
			return data.content?.[0]?.text ?? 'Received an empty response from Claude.';
		}

		const messages = recent.map((m) => {
			const images = (m.attachments ?? []).filter((a) => a.dataUrl);
			if (m.role === 'user' && images.length > 0) {
				return {
					role: 'user',
					content: [
						{ type: 'text', text: m.content },
						...images.map((img) => ({ type: 'image_url', image_url: { url: img.dataUrl } }))
					]
				};
			}
			return { role: m.role, content: m.content };
		});

		const headers: Record<string, string> = { 'Content-Type': 'application/json' };
		if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

		const res = await fetch(`${base}/chat/completions`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				model: custom.model,
				temperature: custom.temperature ?? 0.3,
				max_tokens: custom.maxOutputTokens || 2048,
				messages: [{ role: 'system', content: systemPrompt }, ...messages]
			}),
			signal
		});
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const data = (await res.json()) as {
			choices?: { message?: { content?: string } }[];
		};
		return data.choices?.[0]?.message?.content ?? 'Received an empty response from the provider.';
	}

	async testConnection(): Promise<ConnectionTestResult> {
		const started = performance.now();

		if (aiSettings.state.mode === 'bdgo') {
			const ok = await bdgoAi.autoConnect(true);
			const latencyMs = Math.round(performance.now() - started);
			if (ok) {
				const models = bdgoAi.models.length ? ` · ${bdgoAi.models.length} models` : '';
				const balance = bdgoAi.balanceUnits !== null ? ` · ${bdgoAi.balanceUnits} credits` : '';
				return {
					ok: true,
					status: 'connected',
					message: `Connected to the built-in AI service (${latencyMs} ms${models}${balance})`,
					latencyMs
				};
			}
			return {
				ok: false,
				status: bdgoAi.status === 'auth-required' ? 'invalid_key' : 'unreachable',
				message: bdgoAi.lastError ?? 'Could not reach the built-in AI service.',
				latencyMs
			};
		}

		const provider: CustomAiProvider = aiSettings.state.custom.provider;
		const preset = CUSTOM_PROVIDER_PRESETS[provider];
		const apiKey = aiSecrets.getKey(provider);
		const base = aiSettings.state.custom.baseUrl.trim().replace(/\/+$/, '');

		if (preset.requiresKey && !apiKey) {
			return {
				ok: false,
				status: 'missing_key',
				message: `Enter your ${preset.label} API key first (stored on this device only).`
			};
		}
		if (!base) {
			return { ok: false, status: 'unreachable', message: 'Enter a base URL for this provider.' };
		}

		try {
			let res: Response;
			if (provider === 'anthropic') {
				res = await fetch(`${base}/messages`, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'x-api-key': apiKey,
						'anthropic-version': '2023-06-01',
						'anthropic-dangerous-direct-browser-access': 'true'
					},
					body: JSON.stringify({
						model: aiSettings.state.custom.model || preset.defaultModel,
						max_tokens: 1,
						messages: [{ role: 'user', content: 'ping' }]
					})
				});
			} else {
				const headers: Record<string, string> = {};
				if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
				res = await fetch(`${base}/models`, { method: 'GET', headers });
			}

			const latencyMs = Math.round(performance.now() - started);
			if (res.ok) {
				return {
					ok: true,
					status: 'connected',
					message: `Connected to ${preset.label} (${latencyMs} ms)`,
					latencyMs
				};
			}
			if (res.status === 401 || res.status === 403) {
				return {
					ok: false,
					status: 'invalid_key',
					message: `Invalid API key for ${preset.label} (HTTP ${res.status}).`,
					latencyMs
				};
			}
			return {
				ok: false,
				status: 'unreachable',
				message: `${preset.label} returned HTTP ${res.status}.`,
				latencyMs
			};
		} catch {
			return {
				ok: false,
				status: 'cors_blocked',
				message:
					provider === 'ollama'
						? 'CORS blocked or Ollama not running. Start it with OLLAMA_ORIGINS=*.'
						: 'Request blocked by browser CORS or network unreachable.'
			};
		}
	}
}

export const aiAssistant = new AiAssistantStore();

export function aiAvailable(): boolean {
	return browser && aiSettings.enabled;
}
