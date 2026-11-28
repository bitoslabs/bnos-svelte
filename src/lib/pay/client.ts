import {
	BITOS_PAY_PATHS,
	BitosPayError,
	buildChallengeTemplate,
	normalizePayUrl,
	paySubject,
	type PayBalanceLine,
	type PayChallenge,
	type PayEntitlement,
	type PayEventTemplate,
	type PayListResponse,
	type PayMerchantProfile,
	type PayPaymentIntent,
	type PayPaymentLink,
	type PaySettlementSummary,
	type PayWorkspaceSync
} from './protocol';

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_CHARS = 1_000_000;

export interface PaySigner {
	signEvent(template: PayEventTemplate): Promise<{
		id: string;
		pubkey: string;
		created_at: number;
		kind: number;
		tags: string[][];
		content: string;
		sig: string;
	}>;
}

export type PayFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

async function readJson<T>(response: Response): Promise<T> {
	const text = await response.text();
	if (text.length > MAX_RESPONSE_CHARS) {
		throw new BitosPayError('invalid-response', 'BitOS Pay response is too large');
	}
	let parsed: unknown;
	try {
		parsed = text ? JSON.parse(text) : null;
	} catch {
		throw new BitosPayError('invalid-response', 'BitOS Pay returned invalid JSON', response.status);
	}
	if (!response.ok) {
		const error = (parsed as { error?: { code?: string; message?: string } } | null)?.error;
		throw new BitosPayError(
			error?.code ?? 'http',
			error?.message ?? `BitOS Pay request failed (${response.status})`,
			response.status
		);
	}
	return parsed as T;
}

async function request<T>(
	url: string,
	init: RequestInit,
	fetchImpl: PayFetch,
	signal?: AbortSignal
): Promise<T> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
	const abort = () => controller.abort();
	signal?.addEventListener('abort', abort);
	try {
		const response = await fetchImpl(url, {
			...init,
			redirect: 'error',
			credentials: 'omit',
			signal: controller.signal,
			headers: { accept: 'application/json', ...(init.headers ?? {}) }
		});
		return await readJson<T>(response);
	} catch (error) {
		if (error instanceof BitosPayError) throw error;
		throw new BitosPayError(
			'network',
			error instanceof Error ? error.message : 'BitOS Pay is unreachable'
		);
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener('abort', abort);
	}
}

export async function syncBitosPayWorkspace(input: {
	baseUrl: string;
	workspaceId: string;
	workspaceName: string;
	merchantName: string;
	country?: string;
	signer: PaySigner;
	existingApiKey?: string | null;
	fetchImpl?: PayFetch;
	signal?: AbortSignal;
}): Promise<{ sync: PayWorkspaceSync; apiKey: string | null }> {
	const baseUrl = normalizePayUrl(input.baseUrl);
	const fetchImpl = input.fetchImpl ?? fetch;
	const challenge = await request<PayChallenge>(
		`${baseUrl}/${BITOS_PAY_PATHS.challenge}`,
		{ method: 'POST' },
		fetchImpl,
		input.signal
	);
	const event = await input.signer.signEvent(
		buildChallengeTemplate({
			challenge: challenge.challenge,
			origin: challenge.origin,
			workspaceId: input.workspaceId
		})
	);
	const sync = await request<PayWorkspaceSync>(
		`${baseUrl}/${BITOS_PAY_PATHS.bnosSync}`,
		{
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				workspace_id: input.workspaceId,
				workspace_name: input.workspaceName,
				merchant_name: input.merchantName,
				country: input.country,
				event
			})
		},
		fetchImpl,
		input.signal
	);
	if (sync.subject_ref !== paySubject(input.workspaceId)) {
		throw new BitosPayError('invalid-response', 'BitOS Pay returned a different workspace');
	}
	return {
		sync,
		apiKey: sync.api_key ?? input.existingApiKey ?? null
	};
}

export async function loadBitosPayEntitlement(input: {
	baseUrl: string;
	apiKey: string;
	fetchImpl?: PayFetch;
	signal?: AbortSignal;
}): Promise<PayEntitlement> {
	const baseUrl = normalizePayUrl(input.baseUrl);
	return request<PayEntitlement>(
		`${baseUrl}/${BITOS_PAY_PATHS.entitlement}`,
		{ method: 'GET', headers: { authorization: `Bearer ${input.apiKey}` } },
		input.fetchImpl ?? fetch,
		input.signal
	);
}

export async function loadBitosPayMerchant(input: {
	baseUrl: string;
	apiKey: string;
	fetchImpl?: PayFetch;
	signal?: AbortSignal;
}): Promise<PayMerchantProfile> {
	const baseUrl = normalizePayUrl(input.baseUrl);
	return request<PayMerchantProfile>(
		`${baseUrl}/${BITOS_PAY_PATHS.merchantMe}`,
		{ method: 'GET', headers: { authorization: `Bearer ${input.apiKey}` } },
		input.fetchImpl ?? fetch,
		input.signal
	);
}

export async function createBitosPayIntent(input: {
	baseUrl: string;
	apiKey: string;
	amountSats: number;
	externalReference: string;
	memo?: string;
	idempotencyKey?: string;
	fetchImpl?: PayFetch;
	signal?: AbortSignal;
}): Promise<PayPaymentIntent> {
	const baseUrl = normalizePayUrl(input.baseUrl);
	const amount = Math.round(input.amountSats);
	if (!Number.isSafeInteger(amount) || amount <= 0) {
		throw new BitosPayError('invalid-amount', 'Amount must be a positive integer in SAT');
	}
	const idempotencyKey =
		input.idempotencyKey ??
		(typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
			? `bnos-${crypto.randomUUID()}`
			: `bnos-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
	return request<PayPaymentIntent>(
		`${baseUrl}/${BITOS_PAY_PATHS.paymentIntents}`,
		{
			method: 'POST',
			headers: {
				authorization: `Bearer ${input.apiKey}`,
				'content-type': 'application/json',
				'idempotency-key': idempotencyKey
			},
			body: JSON.stringify({
				external_reference: input.externalReference,
				amount,
				currency: 'SAT',
				scale: 0,
				payment_method: 'lightning',
				metadata: {
					source: 'BNOS',
					...(input.memo ? { memo: input.memo.slice(0, 200) } : {})
				}
			})
		},
		input.fetchImpl ?? fetch,
		input.signal
	);
}

export async function getBitosPayIntent(input: {
	baseUrl: string;
	apiKey: string;
	intentId: string;
	fetchImpl?: PayFetch;
	signal?: AbortSignal;
}): Promise<PayPaymentIntent> {
	const baseUrl = normalizePayUrl(input.baseUrl);
	return request<PayPaymentIntent>(
		`${baseUrl}/${BITOS_PAY_PATHS.paymentIntents}/${encodeURIComponent(input.intentId)}`,
		{ method: 'GET', headers: { authorization: `Bearer ${input.apiKey}` } },
		input.fetchImpl ?? fetch,
		input.signal
	);
}

export async function loadBitosPayBalances(input: {
	baseUrl: string;
	apiKey: string;
	fetchImpl?: PayFetch;
	signal?: AbortSignal;
}): Promise<PayBalanceLine[]> {
	const baseUrl = normalizePayUrl(input.baseUrl);
	const res = await request<PayListResponse<PayBalanceLine>>(
		`${baseUrl}/${BITOS_PAY_PATHS.balances}`,
		{ method: 'GET', headers: { authorization: `Bearer ${input.apiKey}` } },
		input.fetchImpl ?? fetch,
		input.signal
	);
	return Array.isArray(res.data) ? res.data : [];
}

export async function loadBitosPayPayments(input: {
	baseUrl: string;
	apiKey: string;
	limit?: number;
	fetchImpl?: PayFetch;
	signal?: AbortSignal;
}): Promise<PayPaymentIntent[]> {
	const baseUrl = normalizePayUrl(input.baseUrl);
	const limit = Math.max(1, Math.min(50, Math.round(input.limit ?? 10)));
	const res = await request<PayListResponse<PayPaymentIntent>>(
		`${baseUrl}/${BITOS_PAY_PATHS.payments}?limit=${limit}`,
		{ method: 'GET', headers: { authorization: `Bearer ${input.apiKey}` } },
		input.fetchImpl ?? fetch,
		input.signal
	);
	return Array.isArray(res.data) ? res.data : [];
}

export async function loadBitosPaySettlementSummary(input: {
	baseUrl: string;
	apiKey: string;
	fetchImpl?: PayFetch;
	signal?: AbortSignal;
}): Promise<PaySettlementSummary> {
	const baseUrl = normalizePayUrl(input.baseUrl);
	return request<PaySettlementSummary>(
		`${baseUrl}/${BITOS_PAY_PATHS.settlementSummary}`,
		{ method: 'GET', headers: { authorization: `Bearer ${input.apiKey}` } },
		input.fetchImpl ?? fetch,
		input.signal
	);
}

export async function loadBitosPayPaymentLinks(input: {
	baseUrl: string;
	apiKey: string;
	fetchImpl?: PayFetch;
	signal?: AbortSignal;
}): Promise<PayPaymentLink[]> {
	const baseUrl = normalizePayUrl(input.baseUrl);
	const res = await request<PayListResponse<PayPaymentLink>>(
		`${baseUrl}/${BITOS_PAY_PATHS.paymentLinks}`,
		{ method: 'GET', headers: { authorization: `Bearer ${input.apiKey}` } },
		input.fetchImpl ?? fetch,
		input.signal
	);
	return Array.isArray(res.data) ? res.data : [];
}

export async function createBitosPayPaymentLink(input: {
	baseUrl: string;
	apiKey: string;
	amountSats: number;
	label?: string;
	reference?: string;
	idempotencyKey?: string;
	fetchImpl?: PayFetch;
	signal?: AbortSignal;
}): Promise<PayPaymentLink> {
	const baseUrl = normalizePayUrl(input.baseUrl);
	const amount = Math.round(input.amountSats);
	if (!Number.isSafeInteger(amount) || amount <= 0) {
		throw new BitosPayError('invalid-amount', 'Amount must be a positive integer in SAT');
	}
	const idempotencyKey =
		input.idempotencyKey ??
		(typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
			? `bnos-plk-${crypto.randomUUID()}`
			: `bnos-plk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
	return request<PayPaymentLink>(
		`${baseUrl}/${BITOS_PAY_PATHS.paymentLinks}`,
		{
			method: 'POST',
			headers: {
				authorization: `Bearer ${input.apiKey}`,
				'content-type': 'application/json',
				'idempotency-key': idempotencyKey
			},
			body: JSON.stringify({
				amount,
				currency: 'SAT',
				scale: 0,
				label: input.label?.trim() || null,
				reference: input.reference?.trim() || null
			})
		},
		input.fetchImpl ?? fetch,
		input.signal
	);
}

export async function disableBitosPayPaymentLink(input: {
	baseUrl: string;
	apiKey: string;
	linkId: string;
	fetchImpl?: PayFetch;
	signal?: AbortSignal;
}): Promise<PayPaymentLink> {
	const baseUrl = normalizePayUrl(input.baseUrl);
	return request<PayPaymentLink>(
		`${baseUrl}/${BITOS_PAY_PATHS.paymentLinks}/${encodeURIComponent(input.linkId)}/disable`,
		{ method: 'POST', headers: { authorization: `Bearer ${input.apiKey}` } },
		input.fetchImpl ?? fetch,
		input.signal
	);
}

export async function cancelBitosPayIntent(input: {
	baseUrl: string;
	apiKey: string;
	intentId: string;
	fetchImpl?: PayFetch;
	signal?: AbortSignal;
}): Promise<PayPaymentIntent> {
	const baseUrl = normalizePayUrl(input.baseUrl);
	return request<PayPaymentIntent>(
		`${baseUrl}/${BITOS_PAY_PATHS.paymentIntents}/${encodeURIComponent(input.intentId)}/cancel`,
		{ method: 'POST', headers: { authorization: `Bearer ${input.apiKey}` } },
		input.fetchImpl ?? fetch,
		input.signal
	);
}

export async function reconcileBitosPaySettlement(input: {
	baseUrl: string;
	apiKey: string;
	periodStart: string;
	periodEnd: string;
	fetchImpl?: PayFetch;
	signal?: AbortSignal;
}): Promise<PaySettlementSummary> {
	const baseUrl = normalizePayUrl(input.baseUrl);
	return request<PaySettlementSummary>(
		`${baseUrl}/${BITOS_PAY_PATHS.settlementReconcile}`,
		{
			method: 'POST',
			headers: {
				authorization: `Bearer ${input.apiKey}`,
				'content-type': 'application/json'
			},
			body: JSON.stringify({
				period_start: input.periodStart,
				period_end: input.periodEnd
			})
		},
		input.fetchImpl ?? fetch,
		input.signal
	);
}
