import { browser } from '$app/environment';
import { env } from '$env/dynamic/public';
import { session } from '$nostr/session.svelte';
import { tenant } from '$nostr/tenant.svelte';
import { syncPaymentSettingsToNostr } from '$nostr/payment-settings';
import {
	cancelBitosPayIntent,
	createBitosPayPaymentLink,
	disableBitosPayPaymentLink,
	loadBitosPayBalances,
	loadBitosPayEntitlement,
	loadBitosPayMerchant,
	loadBitosPayPaymentLinks,
	loadBitosPayPayments,
	loadBitosPaySettlementSummary,
	reconcileBitosPaySettlement,
	syncBitosPayWorkspace,
	type PaySigner
} from './client';
import {
	BITOS_PAY_PROTOCOL_VERSION,
	normalizePayUrl,
	parsePayConnection,
	parseSelfHostedLiveConnection,
	type PayBalanceLine,
	type PayConnection,
	type PayEntitlement,
	type PayMerchantProfile,
	type PayPaymentIntent,
	type PayPaymentLink,
	type PaySettlementSummary,
	type SelfHostedLivePayConnection
} from './protocol';

const LIVE_CONNECTION_PREFIX = 'bnos-os:pay:live:';

export function readSelfHostedLiveConnection(
	workspaceId: string,
	target: Storage | null = typeof localStorage === 'undefined' ? null : localStorage
): SelfHostedLivePayConnection | null {
	if (!workspaceId || !target) return null;
	try {
		const raw = target.getItem(`${LIVE_CONNECTION_PREFIX}${workspaceId}`);
		return raw ? parseSelfHostedLiveConnection(JSON.parse(raw)) : null;
	} catch {
		return null;
	}
}

function writeSelfHostedLiveConnection(
	conn: SelfHostedLivePayConnection,
	target: Storage | null = typeof localStorage === 'undefined' ? null : localStorage
): void {
	if (!target) return;
	target.setItem(`${LIVE_CONNECTION_PREFIX}${conn.workspaceId}`, JSON.stringify(conn));
}

function clearSelfHostedLiveConnection(
	workspaceId: string,
	target: Storage | null = typeof localStorage === 'undefined' ? null : localStorage
): void {
	if (!target) return;
	target.removeItem(`${LIVE_CONNECTION_PREFIX}${workspaceId}`);
}

export interface LivePayStatus {
	configured: boolean;
	livemode?: boolean;
	baseUrl?: string;
	consoleUrl?: string;
	keyPrefix?: string;
	merchant?: PayMerchantProfile;
	entitlement?: PayEntitlement | null;
	balances?: PayBalanceLine[];
	payments?: PayPaymentIntent[];
	paymentLinks?: PayPaymentLink[];
	settlementSummary?: PaySettlementSummary | null;
}

async function fetchLiveJson<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await fetch(url, {
		...init,
		headers: {
			accept: 'application/json',
			...(init?.headers ?? {})
		}
	});
	const data = (await res.json().catch(() => null)) as
		(T & { error?: { message?: string } }) | null;
	if (!res.ok) {
		throw new Error(data?.error?.message ?? `Live BitOS Pay request failed (${res.status})`);
	}
	return data as T;
}

const CONNECTION_PREFIX = 'bnos-os:pay:connection:';

export const bitosPayUrl: string | null = (() => {
	const raw = env.PUBLIC_BITOS_PAY_URL?.trim();
	if (!raw) return null;
	try {
		return normalizePayUrl(raw);
	} catch {
		return null;
	}
})();

function storage(): Storage | null {
	return typeof localStorage === 'undefined' ? null : localStorage;
}

function connectionKey(workspaceId: string): string {
	return `${CONNECTION_PREFIX}${workspaceId}`;
}

export function readPayConnection(
	workspaceId: string,
	target: Storage | null = storage()
): PayConnection | null {
	if (!workspaceId || !target) return null;
	try {
		const raw = target.getItem(connectionKey(workspaceId));
		return raw ? parsePayConnection(JSON.parse(raw)) : null;
	} catch {
		return null;
	}
}

function writePayConnection(connection: PayConnection, target: Storage | null = storage()): void {
	if (!target) return;
	target.setItem(connectionKey(connection.workspaceId), JSON.stringify(connection));
}

function clearPayConnection(workspaceId: string, target: Storage | null = storage()): void {
	if (!target) return;
	target.removeItem(connectionKey(workspaceId));
}

function activeSigner(): PaySigner {
	const signer = session.activeSigner;
	if (!signer) throw new Error('Sign in with a Nostr signer before connecting BitOS Pay');
	return signer as unknown as PaySigner;
}

class BitosPayState {
	mode = $state<'sandbox' | 'live'>('sandbox');
	liveStatus = $state<LivePayStatus | null>(null);
	liveConnection = $state<SelfHostedLivePayConnection | null>(null);
	liveLoading = $state(false);
	connection = $state<PayConnection | null>(null);
	entitlement = $state<PayEntitlement | null>(null);
	balances = $state<PayBalanceLine[]>([]);
	payments = $state<PayPaymentIntent[]>([]);
	paymentLinks = $state<PayPaymentLink[]>([]);
	settlementSummary = $state<PaySettlementSummary | null>(null);
	liveBalances = $state<PayBalanceLine[]>([]);
	livePayments = $state<PayPaymentIntent[]>([]);
	livePaymentLinks = $state<PayPaymentLink[]>([]);
	liveSettlementSummary = $state<PaySettlementSummary | null>(null);
	activePosProvider = $state<string>('');
	lightningMethodEnabled = $state<boolean>(false);
	busy = $state(false);
	error = $state<string | null>(null);

	get configured() {
		return bitosPayUrl !== null;
	}

	get isLiveProxyActive(): boolean {
		return this.mode === 'live' && Boolean(this.liveStatus?.configured);
	}

	get isSelfHostedLiveActive(): boolean {
		return this.mode === 'live' && !this.liveStatus?.configured && Boolean(this.liveConnection);
	}

	get isLiveActive(): boolean {
		return this.isLiveProxyActive || this.isSelfHostedLiveActive;
	}

	get activeBalances(): PayBalanceLine[] {
		if (this.isLiveProxyActive) return this.liveStatus?.balances ?? [];
		if (this.isSelfHostedLiveActive) return this.liveBalances;
		return this.balances;
	}

	get activePayments(): PayPaymentIntent[] {
		if (this.isLiveProxyActive) return this.liveStatus?.payments ?? [];
		if (this.isSelfHostedLiveActive) return this.livePayments;
		return this.payments;
	}

	get activePaymentLinks(): PayPaymentLink[] {
		if (this.isLiveProxyActive) return this.liveStatus?.paymentLinks ?? [];
		if (this.isSelfHostedLiveActive) return this.livePaymentLinks;
		return this.paymentLinks;
	}

	get activeSettlementSummary(): PaySettlementSummary | null {
		if (this.isLiveProxyActive) return this.liveStatus?.settlementSummary ?? null;
		if (this.isSelfHostedLiveActive) return this.liveSettlementSummary;
		return this.settlementSummary;
	}

	get activeEntitlement(): PayEntitlement | null {
		return this.isLiveProxyActive ? (this.liveStatus?.entitlement ?? null) : this.entitlement;
	}

	get merchantBalanceSat(): number {
		const payable = this.activeBalances.find((b) => b.account_code === 'merchant_payable');
		if (!payable) return 0;
		const msat = Number(payable.balance_msat);
		return Number.isFinite(msat) ? Math.round(msat / 1000) : 0;
	}

	setMode(next: 'sandbox' | 'live'): void {
		this.mode = next;
		this.error = null;
		if (next === 'live') void this.refreshLiveStatus();
	}

	async refreshLiveStatus(): Promise<LivePayStatus | null> {
		if (!browser) return null;
		this.liveLoading = true;
		try {
			const status = await fetchLiveJson<LivePayStatus>('/api/bitos-pay/status');
			this.liveStatus = status;
			return status;
		} catch (error) {
			this.liveStatus = { configured: false };
			if (this.mode === 'live') {
				this.error =
					error instanceof Error ? error.message : 'Could not reach live BitOS Pay proxy';
			}
			return this.liveStatus;
		} finally {
			this.liveLoading = false;
		}
	}

	get isCurrentModeActiveInPos(): boolean {
		const expected = this.mode === 'live' ? 'bitos-pay-live' : 'bitos-pay';
		return this.activePosProvider === expected && this.lightningMethodEnabled;
	}

	refreshPosStatus(): void {
		if (!browser) return;
		try {
			const btc = JSON.parse(localStorage.getItem('bnos-os:settings-bitcoin') ?? '{}') as {
				lightningProvider?: string;
			};
			this.activePosProvider = btc.lightningProvider ?? '';
		} catch {
			this.activePosProvider = '';
		}
		try {
			const raw = localStorage.getItem('bnos-os:payment-methods');
			if (!raw) {
				this.lightningMethodEnabled = false;
			} else {
				const list = JSON.parse(raw) as Array<{ id?: string; enabled?: boolean }>;
				const ln = Array.isArray(list) ? list.find((m) => m.id === 'lightning') : undefined;
				this.lightningMethodEnabled = Boolean(ln?.enabled);
			}
		} catch {
			this.lightningMethodEnabled = false;
		}
	}

	async activateForPos(targetMode: 'sandbox' | 'live' = this.mode): Promise<void> {
		if (!browser) return;
		const providerId = targetMode === 'live' ? 'bitos-pay-live' : 'bitos-pay';
		const btc = (() => {
			try {
				return JSON.parse(localStorage.getItem('bnos-os:settings-bitcoin') ?? '{}') as Record<
					string,
					unknown
				>;
			} catch {
				return {};
			}
		})();
		const updatedBtc = { ...btc, lightningProvider: providerId };
		localStorage.setItem('bnos-os:settings-bitcoin', JSON.stringify(updatedBtc));

		const defaultMethods = [
			{
				id: 'cash',
				label: 'Cash',
				icon: 'lucide:banknote',
				enabled: true,
				type: 'cash',
				order: 0,
				builtin: true
			},
			{
				id: 'card',
				label: 'Card',
				icon: 'lucide:credit-card',
				enabled: true,
				type: 'card',
				order: 1,
				builtin: true
			},
			{
				id: 'qr',
				label: 'QR / Bank transfer',
				icon: 'lucide:qr-code',
				enabled: false,
				type: 'qr',
				order: 2,
				builtin: true
			},
			{
				id: 'lightning',
				label: 'Lightning',
				icon: 'lucide:zap',
				enabled: true,
				type: 'lightning',
				order: 3,
				builtin: true
			}
		];
		let methods: Array<Record<string, unknown>> = defaultMethods;
		try {
			const raw = localStorage.getItem('bnos-os:payment-methods');
			if (raw) {
				const parsed = JSON.parse(raw) as Array<Record<string, unknown>>;
				if (Array.isArray(parsed) && parsed.length > 0) {
					const hasLn = parsed.some((m) => m.id === 'lightning');
					methods = hasLn
						? parsed.map((m) => (m.id === 'lightning' ? { ...m, enabled: true } : m))
						: [...parsed, defaultMethods[3]];
				}
			}
		} catch {
			/* fallback to defaults */
		}
		localStorage.setItem('bnos-os:payment-methods', JSON.stringify(methods));
		this.activePosProvider = providerId;
		this.lightningMethodEnabled = true;
		await Promise.allSettled([
			syncPaymentSettingsToNostr('settings.bitcoin', updatedBtc),
			syncPaymentSettingsToNostr('settings.payment-method', methods)
		]);
	}

	load(): void {
		if (!browser) return;
		const workspaceId = tenant.state.organizationId;
		this.connection = readPayConnection(workspaceId);
		this.liveConnection = readSelfHostedLiveConnection(workspaceId);
		this.refreshPosStatus();
		this.entitlement = null;
		this.balances = [];
		this.payments = [];
		this.paymentLinks = [];
		this.settlementSummary = null;
		this.liveBalances = [];
		this.livePayments = [];
		this.livePaymentLinks = [];
		this.liveSettlementSummary = null;
		if (this.connection?.apiKey) void this.refreshEntitlement();
		if (this.liveConnection) void this.refreshSelfHostedLiveActivity();
		void this.refreshLiveStatus();
	}

	async connectSelfHostedLive(input: {
		baseUrl: string;
		apiKey: string;
	}): Promise<SelfHostedLivePayConnection> {
		const workspaceId = tenant.state.organizationId;
		if (!workspaceId) throw new Error('No active BNOS workspace');
		const baseUrl = normalizePayUrl(input.baseUrl);
		const apiKey = input.apiKey.trim();
		if (!apiKey.startsWith('bp_live_') || apiKey.length < 20) {
			throw new Error('Enter a valid live POS API key (bp_live_…)');
		}
		this.busy = true;
		this.error = null;
		try {
			const merchant = await loadBitosPayMerchant({ baseUrl, apiKey });
			const conn: SelfHostedLivePayConnection = {
				version: BITOS_PAY_PROTOCOL_VERSION,
				workspaceId,
				baseUrl,
				consoleUrl: `${baseUrl}/console/`,
				merchantId: merchant.id,
				merchantName: merchant.name,
				apiKey,
				connectedAt: Date.now()
			};
			writeSelfHostedLiveConnection(conn);
			this.liveConnection = conn;
			await this.refreshSelfHostedLiveActivity();
			return conn;
		} catch (error) {
			this.error =
				error instanceof Error ? error.message : 'Could not verify self-hosted live BitOS Pay';
			throw error;
		} finally {
			this.busy = false;
		}
	}

	async refreshSelfHostedLiveActivity(): Promise<void> {
		if (!this.liveConnection) return;
		const { baseUrl, apiKey } = this.liveConnection;
		const [balancesRes, paymentsRes, linksRes, settlementRes] = await Promise.allSettled([
			loadBitosPayBalances({ baseUrl, apiKey }),
			loadBitosPayPayments({ baseUrl, apiKey, limit: 10 }),
			loadBitosPayPaymentLinks({ baseUrl, apiKey }),
			loadBitosPaySettlementSummary({ baseUrl, apiKey })
		]);
		this.liveBalances = balancesRes.status === 'fulfilled' ? balancesRes.value : [];
		this.livePayments = paymentsRes.status === 'fulfilled' ? paymentsRes.value : [];
		this.livePaymentLinks = linksRes.status === 'fulfilled' ? linksRes.value : [];
		this.liveSettlementSummary = settlementRes.status === 'fulfilled' ? settlementRes.value : null;
	}

	disconnectSelfHostedLive(): void {
		if (this.liveConnection) clearSelfHostedLiveConnection(this.liveConnection.workspaceId);
		this.liveConnection = null;
		this.liveBalances = [];
		this.livePayments = [];
		this.livePaymentLinks = [];
		this.liveSettlementSummary = null;
		this.error = null;
	}

	async connect(): Promise<PayConnection> {
		if (!bitosPayUrl) throw new Error('BitOS Pay is not configured');
		const workspaceId = tenant.state.organizationId;
		if (!workspaceId) throw new Error('No active BNOS workspace');
		const existing = readPayConnection(workspaceId);
		this.busy = true;
		this.error = null;
		try {
			const result = await syncBitosPayWorkspace({
				baseUrl: bitosPayUrl,
				workspaceId,
				workspaceName: tenant.state.organizationName || existing?.workspaceName || 'Workspace',
				merchantName: tenant.state.organizationName || 'Merchant',
				country: 'LA',
				signer: activeSigner(),
				existingApiKey: existing?.apiKey ?? null
			});
			const now = Date.now();
			const connection: PayConnection = {
				version: BITOS_PAY_PROTOCOL_VERSION,
				baseUrl: bitosPayUrl,
				workspaceId,
				workspaceName: tenant.state.organizationName || existing?.workspaceName || 'Workspace',
				merchantId: result.sync.merchant_id,
				subjectRef: result.sync.subject_ref,
				consoleUrl: `${bitosPayUrl}${result.sync.console_url}`,
				apiKey: result.apiKey,
				connectedAt: existing?.connectedAt ?? now,
				syncedAt: now
			};
			writePayConnection(connection);
			this.connection = connection;
			if (connection.apiKey) await this.refreshEntitlement();
			return connection;
		} catch (error) {
			this.error = error instanceof Error ? error.message : 'Could not connect BitOS Pay';
			throw error;
		} finally {
			this.busy = false;
		}
	}

	async sync(): Promise<PayConnection> {
		if (!this.connection) throw new Error('Connect BitOS Pay first');
		this.busy = true;
		this.error = null;
		try {
			const result = await syncBitosPayWorkspace({
				baseUrl: this.connection.baseUrl,
				workspaceId: this.connection.workspaceId,
				workspaceName: tenant.state.organizationName || this.connection.workspaceName,
				merchantName: tenant.state.organizationName || this.connection.workspaceName,
				country: 'LA',
				signer: activeSigner(),
				existingApiKey: this.connection.apiKey
			});
			const connection: PayConnection = {
				...this.connection,
				workspaceName: tenant.state.organizationName || this.connection.workspaceName,
				merchantId: result.sync.merchant_id,
				subjectRef: result.sync.subject_ref,
				consoleUrl: `${this.connection.baseUrl}${result.sync.console_url}`,
				apiKey: result.apiKey,
				syncedAt: Date.now()
			};
			writePayConnection(connection);
			this.connection = connection;
			if (connection.apiKey) await this.refreshEntitlement();
			return connection;
		} catch (error) {
			this.error = error instanceof Error ? error.message : 'Could not sync BitOS Pay';
			throw error;
		} finally {
			this.busy = false;
		}
	}

	async setApiKey(rawKey: string): Promise<void> {
		if (!this.connection) throw new Error('Connect BitOS Pay first');
		const apiKey = rawKey.trim();
		if (!apiKey.startsWith('bp_test_') || apiKey.length < 20) {
			throw new Error('Enter a valid sandbox API key (bp_test_…)');
		}
		this.busy = true;
		this.error = null;
		try {
			const entitlement = await loadBitosPayEntitlement({
				baseUrl: this.connection.baseUrl,
				apiKey
			});
			const connection: PayConnection = {
				...this.connection,
				apiKey,
				syncedAt: Date.now()
			};
			writePayConnection(connection);
			this.connection = connection;
			this.entitlement = entitlement;
			void this.refreshActivity();
		} catch (error) {
			this.error = error instanceof Error ? error.message : 'Could not verify API key';
			throw error;
		} finally {
			this.busy = false;
		}
	}

	async refreshEntitlement(): Promise<void> {
		if (!this.connection?.apiKey) return;
		const { baseUrl, apiKey } = this.connection;
		const [entitlementRes, balancesRes, paymentsRes, linksRes, settlementRes] =
			await Promise.allSettled([
				loadBitosPayEntitlement({ baseUrl, apiKey }),
				loadBitosPayBalances({ baseUrl, apiKey }),
				loadBitosPayPayments({ baseUrl, apiKey, limit: 10 }),
				loadBitosPayPaymentLinks({ baseUrl, apiKey }),
				loadBitosPaySettlementSummary({ baseUrl, apiKey })
			]);
		this.entitlement = entitlementRes.status === 'fulfilled' ? entitlementRes.value : null;
		this.balances = balancesRes.status === 'fulfilled' ? balancesRes.value : [];
		this.payments = paymentsRes.status === 'fulfilled' ? paymentsRes.value : [];
		this.paymentLinks = linksRes.status === 'fulfilled' ? linksRes.value : [];
		this.settlementSummary = settlementRes.status === 'fulfilled' ? settlementRes.value : null;
	}

	async refreshActivity(): Promise<void> {
		if (!this.connection?.apiKey) return;
		const { baseUrl, apiKey } = this.connection;
		const [balancesRes, paymentsRes, linksRes, settlementRes] = await Promise.allSettled([
			loadBitosPayBalances({ baseUrl, apiKey }),
			loadBitosPayPayments({ baseUrl, apiKey, limit: 10 }),
			loadBitosPayPaymentLinks({ baseUrl, apiKey }),
			loadBitosPaySettlementSummary({ baseUrl, apiKey })
		]);
		if (balancesRes.status === 'fulfilled') this.balances = balancesRes.value;
		if (paymentsRes.status === 'fulfilled') this.payments = paymentsRes.value;
		if (linksRes.status === 'fulfilled') this.paymentLinks = linksRes.value;
		if (settlementRes.status === 'fulfilled') this.settlementSummary = settlementRes.value;
	}

	async createPaymentLink(input: {
		amountSats: number;
		label?: string;
		reference?: string;
	}): Promise<PayPaymentLink> {
		this.busy = true;
		this.error = null;
		try {
			if (this.isLiveProxyActive) {
				const created = await fetchLiveJson<PayPaymentLink>('/api/bitos-pay/payment-links', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(input)
				});
				if (this.liveStatus) {
					this.liveStatus = {
						...this.liveStatus,
						paymentLinks: [created, ...(this.liveStatus.paymentLinks ?? [])]
					};
				}
				return created;
			}
			if (this.isSelfHostedLiveActive && this.liveConnection) {
				const created = await createBitosPayPaymentLink({
					baseUrl: this.liveConnection.baseUrl,
					apiKey: this.liveConnection.apiKey,
					...input
				});
				this.livePaymentLinks = [created, ...this.livePaymentLinks];
				return created;
			}
			if (!this.connection?.apiKey) throw new Error('Save a BitOS Pay sandbox API key first');
			const created = await createBitosPayPaymentLink({
				baseUrl: this.connection.baseUrl,
				apiKey: this.connection.apiKey,
				...input
			});
			this.paymentLinks = [created, ...this.paymentLinks];
			return created;
		} catch (error) {
			this.error = error instanceof Error ? error.message : 'Could not create payment link';
			throw error;
		} finally {
			this.busy = false;
		}
	}

	async disablePaymentLink(linkId: string): Promise<void> {
		this.busy = true;
		this.error = null;
		try {
			if (this.isLiveProxyActive) {
				const updated = await fetchLiveJson<PayPaymentLink>(
					`/api/bitos-pay/payment-links/${encodeURIComponent(linkId)}/disable`,
					{ method: 'POST' }
				);
				if (this.liveStatus) {
					this.liveStatus = {
						...this.liveStatus,
						paymentLinks: (this.liveStatus.paymentLinks ?? []).map((link) =>
							link.id === linkId ? updated : link
						)
					};
				}
				return;
			}
			if (this.isSelfHostedLiveActive && this.liveConnection) {
				const updated = await disableBitosPayPaymentLink({
					baseUrl: this.liveConnection.baseUrl,
					apiKey: this.liveConnection.apiKey,
					linkId
				});
				this.livePaymentLinks = this.livePaymentLinks.map((link) =>
					link.id === linkId ? updated : link
				);
				return;
			}
			if (!this.connection?.apiKey) throw new Error('Save a BitOS Pay sandbox API key first');
			const updated = await disableBitosPayPaymentLink({
				baseUrl: this.connection.baseUrl,
				apiKey: this.connection.apiKey,
				linkId
			});
			this.paymentLinks = this.paymentLinks.map((link) => (link.id === linkId ? updated : link));
		} catch (error) {
			this.error = error instanceof Error ? error.message : 'Could not disable payment link';
			throw error;
		} finally {
			this.busy = false;
		}
	}

	async cancelPaymentIntent(intentId: string): Promise<void> {
		this.busy = true;
		this.error = null;
		try {
			if (this.isLiveProxyActive) {
				const updated = await fetchLiveJson<PayPaymentIntent>(
					`/api/bitos-pay/intents/${encodeURIComponent(intentId)}/cancel`,
					{ method: 'POST' }
				);
				if (this.liveStatus) {
					this.liveStatus = {
						...this.liveStatus,
						payments: (this.liveStatus.payments ?? []).map((p) => (p.id === intentId ? updated : p))
					};
				}
				return;
			}
			if (this.isSelfHostedLiveActive && this.liveConnection) {
				const updated = await cancelBitosPayIntent({
					baseUrl: this.liveConnection.baseUrl,
					apiKey: this.liveConnection.apiKey,
					intentId
				});
				this.livePayments = this.livePayments.map((p) => (p.id === intentId ? updated : p));
				return;
			}
			if (!this.connection?.apiKey) throw new Error('Save a BitOS Pay sandbox API key first');
			const updated = await cancelBitosPayIntent({
				baseUrl: this.connection.baseUrl,
				apiKey: this.connection.apiKey,
				intentId
			});
			this.payments = this.payments.map((p) => (p.id === intentId ? updated : p));
		} catch (error) {
			this.error = error instanceof Error ? error.message : 'Could not cancel payment intent';
			throw error;
		} finally {
			this.busy = false;
		}
	}

	async reconcileLast24h(): Promise<PaySettlementSummary> {
		this.busy = true;
		this.error = null;
		try {
			const now = new Date();
			const from = new Date(now.getTime() - 24 * 60 * 60 * 1000);
			if (this.isLiveProxyActive) {
				const summary = await fetchLiveJson<PaySettlementSummary>(
					'/api/bitos-pay/settlements/reconcile',
					{
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({
							periodStart: from.toISOString(),
							periodEnd: now.toISOString()
						})
					}
				);
				if (this.liveStatus) {
					this.liveStatus = { ...this.liveStatus, settlementSummary: summary };
				}
				return summary;
			}
			if (this.isSelfHostedLiveActive && this.liveConnection) {
				const summary = await reconcileBitosPaySettlement({
					baseUrl: this.liveConnection.baseUrl,
					apiKey: this.liveConnection.apiKey,
					periodStart: from.toISOString(),
					periodEnd: now.toISOString()
				});
				this.liveSettlementSummary = summary;
				return summary;
			}
			if (!this.connection?.apiKey) throw new Error('Save a BitOS Pay sandbox API key first');
			const summary = await reconcileBitosPaySettlement({
				baseUrl: this.connection.baseUrl,
				apiKey: this.connection.apiKey,
				periodStart: from.toISOString(),
				periodEnd: now.toISOString()
			});
			this.settlementSummary = summary;
			return summary;
		} catch (error) {
			this.error = error instanceof Error ? error.message : 'Could not reconcile settlement';
			throw error;
		} finally {
			this.busy = false;
		}
	}

	disconnect(): void {
		if (this.connection) clearPayConnection(this.connection.workspaceId);
		this.connection = null;
		this.entitlement = null;
		this.balances = [];
		this.payments = [];
		this.paymentLinks = [];
		this.settlementSummary = null;
		this.error = null;
	}
}

export const bitosPay = new BitosPayState();

let autoSyncAttempted = false;

/** Refresh an existing link after login. Never creates a link without consent. */
export async function autoSyncBitosPayWorkspace(): Promise<void> {
	if (!browser || autoSyncAttempted) return;
	const workspaceId = tenant.state.organizationId;
	if (!workspaceId) return;
	const connection = readPayConnection(workspaceId);
	if (!connection || connection.workspaceId !== workspaceId) return;
	autoSyncAttempted = true;
	bitosPay.connection = connection;
	try {
		await bitosPay.sync();
	} catch {
		/* offline or signer unavailable: the stored link stays usable */
	}
}
