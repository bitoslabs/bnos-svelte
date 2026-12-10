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
import { bdgoAi, type BdgoChatMessage, type BdgoContentPart } from './bdgo-client.svelte';
import {
	buildScopedBusinessContext,
	type AiContextTrace,
	type ScopedBusinessContext
} from './context';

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
}

export interface ConnectionTestResult {
	ok: boolean;
	status: 'connected' | 'invalid_key' | 'cors_blocked' | 'unreachable' | 'missing_key';
	message: string;
	latencyMs?: number;
}

const SYSTEM_HINT =
	'You are BNOS AI, a concise commerce copilot for a point-of-sale and retail business. ' +
	'Answer using only the provided aggregate context; never invent sales, stock, or customer data. ' +
	'You cannot change records — give clear recommendations the cashier or owner can apply themselves. ' +
	'Format replies with short Markdown headings, tables, and bullet lists.';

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
	#abortController: AbortController | null = null;

	toggleDrawer(next?: boolean) {
		this.open = next ?? !this.open;
	}

	cancel() {
		this.#abortController?.abort();
	}

	clearChat() {
		this.#abortController?.abort();
		this.messages = [];
		this.lastTraces = [];
	}

	async sendMessage(rawPrompt: string, attachments: AiAttachment[] = []) {
		const prompt = rawPrompt.trim();
		if ((!prompt && attachments.length === 0) || this.busy) return;

		const displayPrompt =
			prompt ||
			(attachments.length
				? 'Analyze the attached image and suggest next steps.'
				: 'Give me a business summary.');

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
					const content = await this.callBdgo(
						scoped,
						(fullText) => {
							this.messages = this.messages.map((m) =>
								m.id === streamId ? { ...m, content: fullText } : m
							);
						},
						signal
					);
					this.messages = this.messages.map((m) =>
						m.id === streamId ? { ...m, content, streaming: false } : m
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
		}
	}

	private finishStoppedStream(streamId: string) {
		this.messages = this.messages
			.filter((m) => m.id !== streamId || m.content.trim().length > 0)
			.map((m) => (m.id === streamId ? { ...m, streaming: false } : m));
	}

	private pushAssistant(content: string, source: AiSource, scoped: ScopedBusinessContext) {
		this.messages = [
			...this.messages,
			{
				id: makeId('msg'),
				role: 'assistant',
				content,
				createdAt: new Date().toISOString(),
				source,
				traces: scoped.traces
			}
		];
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

	private async callBdgo(
		scoped: ScopedBusinessContext,
		onDelta: (fullText: string) => void,
		signal?: AbortSignal
	): Promise<string> {
		return bdgoAi.chat({
			context: `${SYSTEM_HINT}\n\n${scoped.contextText}`,
			messages: this.chatMessages(),
			onDelta: (_delta, fullText) => onDelta(fullText),
			signal
		});
	}

	private async callCustomProvider(
		apiKey: string,
		scoped: ScopedBusinessContext,
		signal?: AbortSignal
	): Promise<string> {
		const custom = aiSettings.state.custom;
		const base = custom.baseUrl.trim().replace(/\/+$/, '');
		const systemPrompt = `${SYSTEM_HINT}\n\n${scoped.contextText}`;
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
