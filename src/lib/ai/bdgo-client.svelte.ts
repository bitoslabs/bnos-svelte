/**
 * bdgo-ai-service client — the zero-setup "Option 1" AI backend.
 *
 * Auth follows the multi-app registry contract: `X-App-Id: bnos`, an optional
 * `X-Workspace-Id`, and a NIP-42 style `kind: 22242` challenge signed with the
 * user's Nostr identity, exchanged for an access/refresh token pair. Chat uses
 * `POST /v1/ai/chat` with live SSE streaming. Billing exposes the daily free
 * tier plus Lightning / bank-QR credit top-ups.
 */
import { browser } from '$app/environment';
import type { EventTemplate } from 'nostr-tools/pure';
import { session } from '$nostr/session.svelte';
import { tenant } from '$nostr/tenant.svelte';
import { i18n } from '$lib/i18n/i18n.svelte';
import { aiSettings } from './settings.svelte';
import {
	clearWorkspaceMap,
	isValidWorkspaceId,
	readWorkspaceMap,
	writeWorkspaceMap,
	type BdgoWorkspace
} from './workspace';

const BDGO_SESSION_KEY = 'bnos:bdgo-session';
const BDGO_APP_ID = 'bnos';
const CHALLENGE_KIND = 22242;
const TOKEN_SKEW_MS = 60_000;

export type BdgoConnectionState =
	'disconnected' | 'connecting' | 'connected' | 'auth-required' | 'offline' | 'error';

export interface BdgoSession {
	pubkey: string;
	accessToken: string;
	refreshToken: string;
	accessExpiresAt: number;
	refreshExpiresAt: number;
}

export interface BdgoModelInfo {
	key: string;
	id: string;
	provider: string;
	label: string;
}

export interface BdgoFreeTierInfo {
	used?: number;
	limit?: number;
	remaining?: number;
	resetsAt?: string;
}

export interface BdgoCreditPack {
	id: string;
	label?: string;
	name?: string;
	credits: string;
	prices?: { SAT?: string; LAK?: string; THB?: string };
}

export interface BdgoPaymentMethods {
	rails: ('lightning' | 'bank_qr')[];
	lightning: { enabled: boolean; provider?: string; currency?: string };
	bankQr: {
		enabled: boolean;
		currencies: ('LAK' | 'THB')[];
		schemes?: { LAK?: 'laoqr' | 'mock' | null; THB?: 'promptpay' | 'mock' | null };
	};
}

export interface BdgoFxRates {
	source?: string;
	updatedAt?: string;
	btcPriceMinor?: { LAK?: string; THB?: string };
}

export interface BdgoPaymentOrder {
	id: string;
	rail: 'lightning' | 'bank_qr' | string;
	provider?: string;
	status: 'pending' | 'paid' | 'expired' | 'failed' | 'manual_review' | string;
	currency: string;
	amountMinor: string;
	creditsToGrant: string;
	externalRef?: string | null;
	qrOrInvoice?: string | null;
	expiresAt?: string | null;
	paidAt?: string | null;
	createdAt?: string | null;
}

export interface BdgoLedgerEntry {
	id: string;
	kind?: string;
	deltaUnits: string;
	balanceAfter?: string;
	reason?: string;
	createdAt?: string;
}

export type BdgoContentPart =
	{ type: 'text'; text: string } | { type: 'image'; imageUrl: string; mimeType?: string };

export interface BdgoChatMessage {
	role: 'user' | 'assistant';
	content: string | BdgoContentPart[];
}

export interface BdgoToolDefinition {
	name: string;
	description: string;
	parameters: Record<string, unknown>;
}

export interface BdgoToolCall {
	id: string;
	name: string;
	arguments: string;
}

export interface BdgoToolTurn {
	role: 'system' | 'user' | 'assistant' | 'tool';
	content: string;
	toolCalls?: BdgoToolCall[];
	toolCallId?: string;
	name?: string;
}

export interface BdgoToolOutcome {
	text: string;
	results: { name: string; result: unknown }[];
}

function normalizeUrl(raw: string): string {
	const trimmed = raw.trim().replace(/\/+$/, '');
	if (!trimmed) return '';
	try {
		const url = new URL(trimmed);
		if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
		return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
	} catch {
		return '';
	}
}

function parseTokens(raw: unknown, now = Date.now()): Omit<BdgoSession, 'pubkey'> | null {
	if (!raw || typeof raw !== 'object') return null;
	const root = raw as Record<string, unknown>;
	const tokens =
		root.tokens && typeof root.tokens === 'object'
			? (root.tokens as Record<string, unknown>)
			: root;

	const accessToken = typeof tokens.accessToken === 'string' ? tokens.accessToken : '';
	const refreshToken = typeof tokens.refreshToken === 'string' ? tokens.refreshToken : '';
	if (!accessToken || !refreshToken) return null;

	const accessExpiresIn = Number(tokens.accessExpiresIn ?? 900);
	const refreshExpiresIn = Number(tokens.refreshExpiresIn ?? 604800);
	return {
		accessToken,
		refreshToken,
		accessExpiresAt:
			typeof tokens.accessExpiresAt === 'number'
				? tokens.accessExpiresAt
				: now + accessExpiresIn * 1000,
		refreshExpiresAt:
			typeof tokens.refreshExpiresAt === 'number'
				? tokens.refreshExpiresAt
				: now + refreshExpiresIn * 1000
	};
}

function langCode(): 'en' | 'lo' | 'th' {
	const locale = i18n.locale;
	return locale === 'lo' || locale === 'th' ? locale : 'en';
}

class BdgoAiClient {
	status = $state<BdgoConnectionState>('disconnected');
	lastError = $state<string | null>(null);
	models = $state<BdgoModelInfo[]>([]);
	balanceUnits = $state<string | null>(null);
	freeTier = $state<BdgoFreeTierInfo | null>(null);
	packs = $state<BdgoCreditPack[]>([]);
	paymentMethods = $state<BdgoPaymentMethods | null>(null);
	fxRates = $state<BdgoFxRates | null>(null);
	orders = $state<BdgoPaymentOrder[]>([]);
	ledger = $state<BdgoLedgerEntry[]>([]);
	workspaces = $state<BdgoWorkspace[]>([]);
	loadingMe = $state(false);
	topupOpen = $state(false);
	session = $state<BdgoSession | null>(null);

	private connectInFlight: Promise<boolean> | null = null;

	private loadStoredSession(pubkey: string): BdgoSession | null {
		if (!browser) return null;
		try {
			const raw = window.localStorage.getItem(BDGO_SESSION_KEY);
			if (!raw) return null;
			const parsed = JSON.parse(raw) as BdgoSession;
			if (parsed?.pubkey?.toLowerCase() !== pubkey.toLowerCase()) return null;
			return parsed;
		} catch {
			return null;
		}
	}

	private saveSession(next: BdgoSession | null) {
		this.session = next;
		if (!browser) return;
		try {
			if (!next) window.localStorage.removeItem(BDGO_SESSION_KEY);
			else window.localStorage.setItem(BDGO_SESSION_KEY, JSON.stringify(next));
		} catch {
			/* ignore */
		}
	}

	private canSignNostr(): boolean {
		return session.isAuthenticated && Boolean(session.pubkey);
	}

	private headers(
		token?: string,
		hasBody = false,
		includeWorkspace = true
	): Record<string, string> {
		const h: Record<string, string> = { Accept: 'application/json', 'X-App-Id': BDGO_APP_ID };
		if (hasBody) h['Content-Type'] = 'application/json';
		if (token) h['Authorization'] = `Bearer ${token}`;
		const workspace = includeWorkspace ? aiSettings.state.bdgo.workspaceId?.trim() : undefined;
		if (workspace && isValidWorkspaceId(workspace)) h['X-Workspace-Id'] = workspace;
		return h;
	}

	async ensureSession(): Promise<BdgoSession> {
		const baseUrl = normalizeUrl(aiSettings.state.bdgo.baseUrl);
		if (!baseUrl) throw new Error('Invalid bdgo AI service URL');

		const pubkey = session.pubkey;
		if (!pubkey || !this.canSignNostr()) {
			this.status = 'auth-required';
			throw new Error('Sign in with your Nostr identity to use the built-in AI service.');
		}

		const current = this.session ?? this.loadStoredSession(pubkey);
		if (current && current.accessExpiresAt - TOKEN_SKEW_MS > Date.now()) {
			this.session = current;
			return current;
		}

		if (current && current.refreshExpiresAt > Date.now()) {
			try {
				const res = await fetch(`${baseUrl}/v1/auth/refresh`, {
					method: 'POST',
					headers: this.headers(undefined, true),
					body: JSON.stringify({ refreshToken: current.refreshToken }),
					credentials: 'omit',
					cache: 'no-store'
				});
				if (res.ok) {
					const tokens = parseTokens(await res.json());
					if (tokens) {
						const refreshed: BdgoSession = { ...tokens, pubkey: pubkey.toLowerCase() };
						this.saveSession(refreshed);
						return refreshed;
					}
				}
			} catch {
				/* fall through to a fresh challenge login */
			}
		}

		const challengeRes = await fetch(`${baseUrl}/v1/auth/challenge`, {
			method: 'POST',
			headers: this.headers(undefined, true),
			body: JSON.stringify({ pubkey, appId: BDGO_APP_ID }),
			credentials: 'omit',
			cache: 'no-store'
		});
		if (!challengeRes.ok) throw new Error(`Auth challenge failed (HTTP ${challengeRes.status})`);
		const challengeData = (await challengeRes.json()) as Record<string, unknown>;
		const challenge = String(
			challengeData.challenge ?? challengeData.nonce ?? challengeData.challengeId ?? ''
		);
		if (!challenge) throw new Error('Missing challenge from the AI service');

		const domain = new URL(baseUrl).host;
		const template: EventTemplate = {
			kind: CHALLENGE_KIND,
			created_at: Math.floor(Date.now() / 1000),
			tags: [
				['challenge', challenge],
				['domain', domain]
			],
			content: ''
		};
		const event = await session.signEvent(template);

		const verifyRes = await fetch(`${baseUrl}/v1/auth/verify`, {
			method: 'POST',
			headers: this.headers(undefined, true),
			body: JSON.stringify({ event, challenge, appId: BDGO_APP_ID, domain }),
			credentials: 'omit',
			cache: 'no-store'
		});
		if (!verifyRes.ok) throw new Error(`Auth verify failed (HTTP ${verifyRes.status})`);
		const verifyPayload = (await verifyRes.json()) as Record<string, unknown>;
		const tokens = parseTokens(verifyPayload);
		if (!tokens) throw new Error('Invalid tokens returned by the AI service');

		const user = verifyPayload.user as Record<string, unknown> | undefined;
		if (user) {
			if (user.balanceUnits !== undefined) this.balanceUnits = String(user.balanceUnits);
			if (user.freeTier && typeof user.freeTier === 'object') {
				this.freeTier = user.freeTier as BdgoFreeTierInfo;
			}
		}

		const next: BdgoSession = { ...tokens, pubkey: pubkey.toLowerCase() };
		this.saveSession(next);
		return next;
	}

	async autoConnect(force = false): Promise<boolean> {
		if (!browser) return false;
		if (!aiSettings.enabled || aiSettings.state.mode !== 'bdgo') return false;

		if (!this.canSignNostr()) {
			this.status = 'auth-required';
			this.lastError = 'Connect a Nostr identity to use the built-in AI service.';
			return false;
		}
		if (
			!force &&
			(this.status === 'connected' || this.status === 'offline' || this.status === 'error')
		) {
			return this.status === 'connected';
		}
		if (this.connectInFlight) return this.connectInFlight;

		this.connectInFlight = (async () => {
			const baseUrl = normalizeUrl(aiSettings.state.bdgo.baseUrl);
			if (!baseUrl) {
				this.status = 'error';
				this.lastError = 'Invalid bdgo AI service URL';
				return false;
			}

			this.status = 'connecting';
			this.lastError = null;

			try {
				const healthRes = await fetch(`${baseUrl}/health`, {
					method: 'GET',
					credentials: 'omit',
					cache: 'no-store'
				});
				if (!healthRes.ok) {
					this.status = 'offline';
					this.lastError = `AI service health check returned HTTP ${healthRes.status}`;
					return false;
				}

				const sess = await this.ensureSession();

				const [modelsRes, balRes, meRes] = await Promise.allSettled([
					fetch(`${baseUrl}/v1/ai/models`, {
						method: 'GET',
						headers: this.headers(sess.accessToken),
						credentials: 'omit',
						cache: 'no-store'
					}),
					fetch(`${baseUrl}/v1/billing/balance`, {
						method: 'GET',
						headers: this.headers(sess.accessToken),
						credentials: 'omit',
						cache: 'no-store'
					}),
					fetch(`${baseUrl}/v1/auth/me`, {
						method: 'GET',
						headers: this.headers(sess.accessToken, false, false),
						credentials: 'omit',
						cache: 'no-store'
					})
				]);

				if (modelsRes.status === 'fulfilled' && modelsRes.value.ok) {
					const data = (await modelsRes.value.json()) as { models?: BdgoModelInfo[] };
					if (Array.isArray(data?.models)) this.models = data.models;
				}
				if (balRes.status === 'fulfilled' && balRes.value.ok) {
					this.applyBalance((await balRes.value.json()) as Record<string, unknown>);
				}
				if (meRes.status === 'fulfilled' && meRes.value.ok) {
					this.applyMe((await meRes.value.json()) as Record<string, unknown>);
				}

				this.status = 'connected';
				this.lastError = null;
				return true;
			} catch (err) {
				const msg = err instanceof Error ? err.message : 'AI service unreachable';
				this.lastError = msg;
				this.status = msg.toLowerCase().includes('sign in') ? 'auth-required' : 'offline';
				return false;
			} finally {
				this.connectInFlight = null;
			}
		})();

		return this.connectInFlight;
	}

	private applyBalance(b: Record<string, unknown>) {
		const acct = (b.account as Record<string, unknown>) ?? b;
		const units = acct.balanceUnits ?? b.balanceUnits ?? b.balance;
		if (units !== undefined) this.balanceUnits = String(units);
		if (b.freeTier && typeof b.freeTier === 'object') {
			this.freeTier = b.freeTier as BdgoFreeTierInfo;
		}
		if (Array.isArray(b.ledger)) this.ledger = b.ledger as BdgoLedgerEntry[];
	}

	private activeOrgId(): string {
		return tenant.state.organizationId || 'local';
	}

	private applyMe(me: Record<string, unknown>) {
		const list = Array.isArray(me.workspaces) ? (me.workspaces as BdgoWorkspace[]) : [];
		// Only workspaces provisioned for this app are usable with our JWT.
		const next = list.filter((w) => !w.appId || w.appId === BDGO_APP_ID);

		// Assign only when the list actually changed: the settings page reacts
		// to `workspaces`, and reassigning an equal array re-triggers the
		// profile fetch in a loop.
		const same =
			next.length === this.workspaces.length &&
			next.every(
				(workspace, index) =>
					workspace.workspaceId === this.workspaces[index]?.workspaceId &&
					workspace.name === this.workspaces[index]?.name &&
					workspace.role === this.workspaces[index]?.role
			);
		if (!same) this.workspaces = next;
		this.reconcileWorkspaceMap();
	}

	/** Mirrors bdgo-os: adopt a saved mapping, clear stale ones, auto-map a single workspace. */
	private reconcileWorkspaceMap() {
		const orgId = this.activeOrgId();
		const current = aiSettings.state.bdgo.workspaceId;

		if (current && !this.workspaces.some((workspace) => workspace.workspaceId === current)) {
			clearWorkspaceMap(orgId);
			aiSettings.setBdgo({ workspaceId: undefined });
			return;
		}

		if (current) {
			const workspace = this.workspaces.find((entry) => entry.workspaceId === current);
			writeWorkspaceMap(orgId, {
				workspaceId: current,
				workspaceName: workspace?.name ?? current
			});
			return;
		}

		const saved = readWorkspaceMap(orgId);
		if (saved && this.workspaces.some((entry) => entry.workspaceId === saved.workspaceId)) {
			aiSettings.setBdgo({ workspaceId: saved.workspaceId });
			return;
		}
		if (saved) clearWorkspaceMap(orgId);

		// Auto-select only when there is exactly one usable workspace, like bdgo-os.
		if (this.workspaces.length === 1) {
			const only = this.workspaces[0];
			if (only) {
				aiSettings.setBdgo({ workspaceId: only.workspaceId });
				writeWorkspaceMap(orgId, {
					workspaceId: only.workspaceId,
					workspaceName: only.name ?? only.workspaceId
				});
			}
		}
	}

	/** Persist the active organization → AI workspace mapping. `null` = personal. */
	mapWorkspace(workspaceId: string | null) {
		const orgId = this.activeOrgId();
		const workspace =
			workspaceId && isValidWorkspaceId(workspaceId)
				? this.workspaces.find((entry) => entry.workspaceId === workspaceId)
				: undefined;

		if (workspace) {
			aiSettings.setBdgo({ workspaceId: workspace.workspaceId });
			writeWorkspaceMap(orgId, {
				workspaceId: workspace.workspaceId,
				workspaceName: workspace.name ?? workspace.workspaceId
			});
			if (this.status === 'connected') void this.refreshBalance().catch(() => undefined);
			return;
		}

		clearWorkspaceMap(orgId);
		aiSettings.setBdgo({ workspaceId: undefined });
		if (this.status === 'connected') void this.refreshBalance().catch(() => undefined);
	}

	/** Restore the mapping for the active local organization after a switch. */
	syncWorkspaceForOrg(orgId: string | null | undefined) {
		if (!orgId) return;
		const mapped = readWorkspaceMap(orgId);
		const current = aiSettings.state.bdgo.workspaceId;

		if (mapped) {
			if (current !== mapped.workspaceId) aiSettings.setBdgo({ workspaceId: mapped.workspaceId });
			if (this.status === 'connected') void this.fetchMe().catch(() => undefined);
			return;
		}

		if (current) aiSettings.setBdgo({ workspaceId: undefined });
		if (this.status === 'connected') void this.fetchMe().catch(() => undefined);
	}

	/** GET /v1/auth/me — refreshes the workspace list for this identity. */
	async fetchMe(): Promise<BdgoWorkspace[]> {
		const baseUrl = normalizeUrl(aiSettings.state.bdgo.baseUrl);
		if (!baseUrl) throw new Error('Invalid bdgo AI service URL');
		this.loadingMe = true;
		try {
			const sess = await this.ensureSession();
			const res = await fetch(`${baseUrl}/v1/auth/me`, {
				method: 'GET',
				headers: this.headers(sess.accessToken, false, false),
				credentials: 'omit',
				cache: 'no-store'
			});
			if (!res.ok) throw new Error(`Profile check failed (HTTP ${res.status})`);
			this.applyMe((await res.json()) as Record<string, unknown>);
			return this.workspaces;
		} finally {
			this.loadingMe = false;
		}
	}

	disconnect() {
		this.saveSession(null);
		this.models = [];
		this.balanceUnits = null;
		this.freeTier = null;
		this.orders = [];
		this.ledger = [];
		this.workspaces = [];
		this.status = 'disconnected';
		this.lastError = null;
	}

	openTopup() {
		this.topupOpen = true;
	}

	async refreshBalance(): Promise<string | null> {
		const baseUrl = normalizeUrl(aiSettings.state.bdgo.baseUrl);
		if (!baseUrl) throw new Error('Invalid bdgo AI service URL');
		const sess = await this.ensureSession();
		const res = await fetch(`${baseUrl}/v1/billing/balance`, {
			method: 'GET',
			headers: this.headers(sess.accessToken),
			credentials: 'omit',
			cache: 'no-store'
		});
		if (!res.ok) throw new Error(`Balance check failed (HTTP ${res.status})`);
		this.applyBalance((await res.json()) as Record<string, unknown>);
		return this.balanceUnits;
	}

	async fetchPaymentMethods(): Promise<BdgoPaymentMethods | null> {
		const baseUrl = normalizeUrl(aiSettings.state.bdgo.baseUrl);
		if (!baseUrl) throw new Error('Invalid bdgo AI service URL');
		const sess = await this.ensureSession();
		const res = await fetch(`${baseUrl}/v1/billing/payment-methods`, {
			method: 'GET',
			headers: this.headers(sess.accessToken),
			credentials: 'omit',
			cache: 'no-store'
		});
		if (!res.ok) return this.paymentMethods;
		const data = (await res.json()) as { paymentMethods?: BdgoPaymentMethods };
		if (data.paymentMethods) this.paymentMethods = data.paymentMethods;
		return this.paymentMethods;
	}

	async fetchPacks(): Promise<{
		packs: BdgoCreditPack[];
		paymentMethods: BdgoPaymentMethods | null;
		fx: BdgoFxRates | null;
	}> {
		const baseUrl = normalizeUrl(aiSettings.state.bdgo.baseUrl);
		if (!baseUrl) throw new Error('Invalid bdgo AI service URL');
		const sess = await this.ensureSession();
		const res = await fetch(`${baseUrl}/v1/billing/packs`, {
			method: 'GET',
			headers: this.headers(sess.accessToken),
			credentials: 'omit',
			cache: 'no-store'
		});
		if (!res.ok) throw new Error(`Failed to load credit packs (HTTP ${res.status})`);
		const data = (await res.json()) as {
			packs?: BdgoCreditPack[];
			paymentMethods?: BdgoPaymentMethods;
			fx?: BdgoFxRates;
		};
		if (Array.isArray(data.packs)) this.packs = data.packs;
		if (data.paymentMethods) this.paymentMethods = data.paymentMethods;
		if (data.fx) this.fxRates = data.fx;
		return { packs: this.packs, paymentMethods: this.paymentMethods, fx: this.fxRates };
	}

	async createLightningTopup(opts: {
		packId?: string;
		amountSats?: number;
	}): Promise<{ order: BdgoPaymentOrder; invoice: string; provider: string }> {
		const baseUrl = normalizeUrl(aiSettings.state.bdgo.baseUrl);
		if (!baseUrl) throw new Error('Invalid bdgo AI service URL');
		const sess = await this.ensureSession();
		const res = await fetch(`${baseUrl}/v1/billing/topup/lightning`, {
			method: 'POST',
			headers: this.headers(sess.accessToken, true),
			body: JSON.stringify(opts),
			credentials: 'omit',
			cache: 'no-store'
		});
		if (!res.ok) {
			const txt = await res.text().catch(() => '');
			throw new Error(txt || `Lightning invoice failed (HTTP ${res.status})`);
		}
		return (await res.json()) as {
			order: BdgoPaymentOrder;
			invoice: string;
			provider: string;
		};
	}

	async createBankQrTopup(opts: {
		currency: 'LAK' | 'THB';
		packId?: string;
		amountMinor?: number;
	}): Promise<{ order: BdgoPaymentOrder; qrString: string; provider: string }> {
		const baseUrl = normalizeUrl(aiSettings.state.bdgo.baseUrl);
		if (!baseUrl) throw new Error('Invalid bdgo AI service URL');
		const sess = await this.ensureSession();
		const res = await fetch(`${baseUrl}/v1/billing/topup/bank-qr`, {
			method: 'POST',
			headers: this.headers(sess.accessToken, true),
			body: JSON.stringify(opts),
			credentials: 'omit',
			cache: 'no-store'
		});
		if (!res.ok) {
			const txt = await res.text().catch(() => '');
			throw new Error(txt || `Bank QR order failed (HTTP ${res.status})`);
		}
		return (await res.json()) as {
			order: BdgoPaymentOrder;
			qrString: string;
			provider: string;
		};
	}

	async checkOrder(orderId: string): Promise<BdgoPaymentOrder> {
		const baseUrl = normalizeUrl(aiSettings.state.bdgo.baseUrl);
		if (!baseUrl) throw new Error('Invalid bdgo AI service URL');
		const sess = await this.ensureSession();
		const res = await fetch(`${baseUrl}/v1/billing/orders/${encodeURIComponent(orderId)}`, {
			method: 'GET',
			headers: this.headers(sess.accessToken),
			credentials: 'omit',
			cache: 'no-store'
		});
		if (!res.ok) throw new Error(`Order status check failed (HTTP ${res.status})`);
		const data = (await res.json()) as { order: BdgoPaymentOrder };
		if (data.order?.status === 'paid') void this.refreshBalance().catch(() => undefined);
		return data.order;
	}

	async fetchOrders(): Promise<BdgoPaymentOrder[]> {
		const baseUrl = normalizeUrl(aiSettings.state.bdgo.baseUrl);
		if (!baseUrl) throw new Error('Invalid bdgo AI service URL');
		const sess = await this.ensureSession();
		const res = await fetch(`${baseUrl}/v1/billing/orders`, {
			method: 'GET',
			headers: this.headers(sess.accessToken),
			credentials: 'omit',
			cache: 'no-store'
		});
		if (!res.ok) throw new Error(`Failed to load orders (HTTP ${res.status})`);
		const data = (await res.json()) as { orders?: BdgoPaymentOrder[] };
		if (Array.isArray(data.orders)) this.orders = data.orders;
		return this.orders;
	}

	async chat(params: {
		context: string;
		messages: BdgoChatMessage[];
		onDelta?: (delta: string, fullText: string) => void;
		signal?: AbortSignal;
	}): Promise<string> {
		const baseUrl = normalizeUrl(aiSettings.state.bdgo.baseUrl);
		if (!baseUrl) throw new Error('Invalid bdgo AI service URL');

		const sess = await this.ensureSession();
		const bdgo = aiSettings.state.bdgo;

		const res = await fetch(`${baseUrl}/v1/ai/chat`, {
			method: 'POST',
			headers: {
				...this.headers(sess.accessToken, true),
				Accept: 'text/event-stream, application/json'
			},
			body: JSON.stringify({
				tier: bdgo.tier,
				model: bdgo.modelOverride || undefined,
				lang: langCode(),
				zeroRetention: bdgo.zeroRetention,
				context: params.context.slice(0, 8000),
				messages: params.messages
			}),
			credentials: 'omit',
			cache: 'no-store',
			signal: params.signal
		});

		if (res.status === 401) {
			this.saveSession(null);
			throw new Error('AI service session expired — please reconnect.');
		}
		if (res.status === 402) {
			this.openTopup();
			throw new Error('Daily free requests used. Add AI credits to continue.');
		}
		if (!res.ok) throw new Error(`AI service HTTP ${res.status}`);

		const ftLimit = res.headers.get('x-ai-free-tier-limit');
		const ftRem = res.headers.get('x-ai-free-tier-remaining');
		const ftReset = res.headers.get('x-ai-free-tier-resets-at');
		if (ftLimit !== null && ftRem !== null) {
			const limitNum = Number(ftLimit);
			const remNum = Number(ftRem);
			this.freeTier = {
				limit: Number.isFinite(limitNum) ? limitNum : undefined,
				remaining: Number.isFinite(remNum) ? remNum : undefined,
				used:
					Number.isFinite(limitNum) && Number.isFinite(remNum)
						? Math.max(0, limitNum - remNum)
						: undefined,
				resetsAt: ftReset ?? this.freeTier?.resetsAt
			};
		}

		this.status = 'connected';
		const ctype = (res.headers.get('content-type') ?? '').toLowerCase();

		if (ctype.includes('text/event-stream') && res.body) {
			const reader = res.body.getReader();
			const decoder = new TextDecoder();
			let buffer = '';
			let fullText = '';

			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

				let boundary = buffer.indexOf('\n\n');
				while (boundary !== -1) {
					const block = buffer.slice(0, boundary);
					buffer = buffer.slice(boundary + 2);
					let eventName = 'message';
					const dataLines: string[] = [];
					for (const line of block.split('\n')) {
						if (line.startsWith('event:')) eventName = line.slice(6).trim();
						else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
					}
					const rawData = dataLines.join('\n');
					if (rawData) {
						try {
							const parsed = JSON.parse(rawData) as Record<string, unknown>;
							if (eventName === 'delta') {
								const chunk =
									typeof parsed.text === 'string'
										? parsed.text
										: typeof parsed.delta === 'string'
											? parsed.delta
											: '';
								fullText += chunk;
								if (chunk) params.onDelta?.(chunk, fullText);
							} else if (eventName === 'usage') {
								if (parsed.balanceUnits !== undefined) {
									this.balanceUnits = String(parsed.balanceUnits);
								}
								if (parsed.freeTier && typeof parsed.freeTier === 'object') {
									this.freeTier = parsed.freeTier as BdgoFreeTierInfo;
								}
							} else if (eventName === 'error') {
								throw new Error(String(parsed.message ?? 'AI stream error'));
							}
						} catch (e) {
							if (eventName === 'error') throw e;
						}
					}
					boundary = buffer.indexOf('\n\n');
				}
			}

			void this.refreshBalance().catch(() => undefined);
			return fullText.trim() || 'Received an empty response from the AI service.';
		}

		const data = (await res.json()) as Record<string, unknown>;
		const choices = data?.choices as Array<{ message?: { content?: string } }> | undefined;
		const reply = String(
			data?.reply ?? data?.content ?? choices?.[0]?.message?.content ?? ''
		).trim();
		if (reply) params.onDelta?.(reply, reply);
		void this.refreshBalance().catch(() => undefined);
		return reply || 'Received an empty response from the AI service.';
	}

	/**
	 * Tool-calling chat: the service ends a turn on `tool_call`; we run the
	 * local tool and re-send the full history, up to `maxIterations`.
	 */
	async chatWithTools(params: {
		context: string;
		messages: BdgoToolTurn[];
		tools: BdgoToolDefinition[];
		toolNames: string[];
		executeTool: (call: {
			name: string;
			args: Record<string, unknown>;
		}) => unknown | Promise<unknown>;
		onDelta?: (delta: string, fullText: string) => void;
		onTool?: (name: string) => void;
		signal?: AbortSignal;
		maxIterations?: number;
	}): Promise<BdgoToolOutcome> {
		const baseUrl = normalizeUrl(aiSettings.state.bdgo.baseUrl);
		if (!baseUrl) throw new Error('Invalid bdgo AI service URL');
		const sess = await this.ensureSession();
		const bdgo = aiSettings.state.bdgo;
		const history: BdgoToolTurn[] = [...params.messages];
		const results: { name: string; result: unknown }[] = [];
		let allText = '';
		const max = Math.max(1, Math.min(params.maxIterations ?? 4, 6));

		for (let iteration = 0; iteration < max; iteration += 1) {
			const res = await fetch(`${baseUrl}/v1/ai/chat`, {
				method: 'POST',
				headers: {
					...this.headers(sess.accessToken, true),
					Accept: 'text/event-stream, application/json'
				},
				body: JSON.stringify({
					tier: bdgo.tier,
					model: bdgo.modelOverride || undefined,
					lang: langCode(),
					zeroRetention: bdgo.zeroRetention,
					context: params.context.slice(0, 8000),
					messages: history,
					tools: params.tools,
					toolNames: params.toolNames
				}),
				credentials: 'omit',
				cache: 'no-store',
				signal: params.signal
			});

			if (res.status === 401) {
				this.saveSession(null);
				throw new Error('AI service session expired — please reconnect.');
			}
			if (res.status === 402) {
				this.openTopup();
				throw new Error('Daily free requests used. Add AI credits to continue.');
			}
			if (!res.ok) throw new Error(`AI service HTTP ${res.status}`);
			this.captureFreeTier(res);
			this.status = 'connected';

			const ctype = (res.headers.get('content-type') ?? '').toLowerCase();
			const turn = await this.readTurn(res, ctype, (delta, full) => {
				params.onDelta?.(delta, `${allText}${full}`);
			});
			allText += turn.text;
			if (!turn.calls.length) break;

			history.push({ role: 'assistant', content: turn.text, toolCalls: turn.calls });
			for (const call of turn.calls) {
				params.onTool?.(call.name);
				const args = parseToolArguments(call.arguments);
				let result: unknown;
				try {
					result = await params.executeTool({ name: call.name, args });
				} catch (error) {
					result = {
						ok: false,
						error: error instanceof Error ? error.message : 'Tool failed'
					};
				}
				results.push({ name: call.name, result });
				history.push({
					role: 'tool',
					content: JSON.stringify(result),
					toolCallId: call.id,
					name: call.name
				});
				if (params.signal?.aborted) break;
			}
			if (params.signal?.aborted) break;
		}

		void this.refreshBalance().catch(() => undefined);
		return { text: allText.trim(), results };
	}

	private captureFreeTier(res: Response) {
		const ftLimit = res.headers.get('x-ai-free-tier-limit');
		const ftRem = res.headers.get('x-ai-free-tier-remaining');
		const ftReset = res.headers.get('x-ai-free-tier-resets-at');
		if (ftLimit !== null && ftRem !== null) {
			const limitNum = Number(ftLimit);
			const remNum = Number(ftRem);
			this.freeTier = {
				limit: Number.isFinite(limitNum) ? limitNum : undefined,
				remaining: Number.isFinite(remNum) ? remNum : undefined,
				used:
					Number.isFinite(limitNum) && Number.isFinite(remNum)
						? Math.max(0, limitNum - remNum)
						: undefined,
				resetsAt: ftReset ?? this.freeTier?.resetsAt
			};
		}
	}

	private async readTurn(
		res: Response,
		ctype: string,
		onDelta: (delta: string, full: string) => void
	): Promise<{ text: string; calls: BdgoToolCall[] }> {
		const calls: BdgoToolCall[] = [];
		let fullText = '';

		if (ctype.includes('text/event-stream') && res.body) {
			const reader = res.body.getReader();
			const decoder = new TextDecoder();
			let buffer = '';
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
				let boundary = buffer.indexOf('\n\n');
				while (boundary !== -1) {
					const block = buffer.slice(0, boundary);
					buffer = buffer.slice(boundary + 2);
					let eventName = 'message';
					const dataLines: string[] = [];
					for (const line of block.split('\n')) {
						if (line.startsWith('event:')) eventName = line.slice(6).trim();
						else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
					}
					const rawData = dataLines.join('\n');
					if (rawData) {
						try {
							const parsed = JSON.parse(rawData) as Record<string, unknown>;
							if (eventName === 'delta') {
								const chunk =
									typeof parsed.text === 'string'
										? parsed.text
										: typeof parsed.delta === 'string'
											? parsed.delta
											: '';
								if (chunk) {
									fullText += chunk;
									onDelta(chunk, fullText);
								}
							} else if (eventName === 'tool_call') {
								const call = toToolCall(parsed);
								if (call) calls.push(call);
							} else if (eventName === 'usage') {
								this.applyUsage(parsed);
							} else if (eventName === 'error') {
								throw new Error(String(parsed.message ?? 'AI stream error'));
							}
						} catch (error) {
							if (eventName === 'error') throw error;
						}
					}
					boundary = buffer.indexOf('\n\n');
				}
			}
			return { text: fullText, calls };
		}

		const data = (await res.json()) as Record<string, unknown>;
		const choices = data?.choices as Array<{ message?: { content?: string } }> | undefined;
		fullText = String(data?.reply ?? data?.content ?? choices?.[0]?.message?.content ?? '').trim();
		if (fullText) onDelta(fullText, fullText);
		if (Array.isArray(data.toolCalls)) {
			for (const raw of data.toolCalls) {
				const call = toToolCall(raw);
				if (call) calls.push(call);
			}
		}
		return { text: fullText, calls };
	}

	private applyUsage(parsed: Record<string, unknown>) {
		if (parsed.balanceUnits !== undefined) this.balanceUnits = String(parsed.balanceUnits);
		if (parsed.freeTier && typeof parsed.freeTier === 'object') {
			this.freeTier = parsed.freeTier as BdgoFreeTierInfo;
		}
	}
}

function parseToolArguments(raw: unknown): Record<string, unknown> {
	if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
	if (typeof raw === 'string' && raw.trim()) {
		try {
			const parsed = JSON.parse(raw) as unknown;
			if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
		} catch {
			/* ignore */
		}
	}
	return {};
}

function toToolCall(raw: unknown): BdgoToolCall | null {
	if (!raw || typeof raw !== 'object') return null;
	const call = raw as Record<string, unknown>;
	const name = typeof call.name === 'string' ? call.name : '';
	if (!name) return null;
	const args = call.arguments;
	return {
		id: typeof call.id === 'string' ? call.id : `call_${Date.now().toString(36)}`,
		name,
		arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {})
	};
}

export const bdgoAi = new BdgoAiClient();
