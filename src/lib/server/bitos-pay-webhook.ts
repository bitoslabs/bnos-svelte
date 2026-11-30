import { createHmac, timingSafeEqual } from 'node:crypto';

export const MAX_WEBHOOK_SKEW_SECONDS = 300;
const MAX_DEDUP_EVENTS = 1000;

export interface VerifiedWebhookEvent {
	id: string;
	type: string;
	api_version?: string;
	created_at?: string;
	livemode?: boolean;
	merchant_id?: string;
	data?: Record<string, unknown>;
}

export class WebhookVerificationError extends Error {
	readonly code: string;
	readonly status: number;

	constructor(code: string, message: string, status = 401) {
		super(message);
		this.name = 'WebhookVerificationError';
		this.code = code;
		this.status = status;
	}
}

function signPayload(secret: string, timestamp: string, rawBody: string): string {
	return `v1=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`;
}

function safeEqual(expected: string, actual: string): boolean {
	const a = Buffer.from(expected, 'utf8');
	const b = Buffer.from(actual, 'utf8');
	return a.length === b.length && timingSafeEqual(a, b);
}

function getHeader(headers: Headers | Record<string, string | undefined>, name: string): string {
	if (headers instanceof Headers) return headers.get(name)?.trim() ?? '';
	const lower = name.toLowerCase();
	for (const [k, v] of Object.entries(headers)) {
		if (k.toLowerCase() === lower && typeof v === 'string') return v.trim();
	}
	return '';
}

export function verifyBitosPayWebhook(input: {
	rawBody: string;
	headers: Headers | Record<string, string | undefined>;
	secret: string;
	previousSecret?: string | null;
	nowSeconds?: number;
	maxSkewSeconds?: number;
}): VerifiedWebhookEvent {
	const secret = input.secret.trim();
	if (!secret) {
		throw new WebhookVerificationError(
			'WEBHOOK_NOT_CONFIGURED',
			'Webhook secret is not configured',
			503
		);
	}
	const eventIdHeader = getHeader(input.headers, 'bitos-pay-event-id');
	const timestampHeader = getHeader(input.headers, 'bitos-pay-timestamp');
	const signatureHeader = getHeader(input.headers, 'bitos-pay-signature');
	const previousSignatureHeader = getHeader(input.headers, 'bitos-pay-signature-previous');

	if (!eventIdHeader || !timestampHeader || !signatureHeader) {
		throw new WebhookVerificationError(
			'WEBHOOK_MISSING_HEADERS',
			'Missing BitOS Pay signature headers'
		);
	}

	const timestampSec = Number.parseInt(timestampHeader, 10);
	if (!/^\d+$/.test(timestampHeader) || !Number.isFinite(timestampSec)) {
		throw new WebhookVerificationError('WEBHOOK_INVALID_TIMESTAMP', 'Invalid webhook timestamp');
	}

	const nowSec = input.nowSeconds ?? Math.floor(Date.now() / 1000);
	const maxSkew = input.maxSkewSeconds ?? MAX_WEBHOOK_SKEW_SECONDS;
	if (Math.abs(nowSec - timestampSec) > maxSkew) {
		throw new WebhookVerificationError(
			'WEBHOOK_STALE_TIMESTAMP',
			'Webhook timestamp outside allowed window'
		);
	}

	const expectedPrimary = signPayload(secret, timestampHeader, input.rawBody);
	let valid = safeEqual(expectedPrimary, signatureHeader);

	const prevSecret = input.previousSecret?.trim();
	if (!valid && prevSecret) {
		const expectedPrev = signPayload(prevSecret, timestampHeader, input.rawBody);
		valid =
			safeEqual(expectedPrev, signatureHeader) ||
			(Boolean(previousSignatureHeader) && safeEqual(expectedPrev, previousSignatureHeader));
	}

	if (!valid) {
		throw new WebhookVerificationError(
			'WEBHOOK_INVALID_SIGNATURE',
			'Webhook signature verification failed'
		);
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(input.rawBody);
	} catch {
		throw new WebhookVerificationError(
			'WEBHOOK_INVALID_JSON',
			'Webhook body is not valid JSON',
			400
		);
	}

	if (!parsed || typeof parsed !== 'object') {
		throw new WebhookVerificationError(
			'WEBHOOK_INVALID_BODY',
			'Webhook payload must be an object',
			400
		);
	}
	const event = parsed as VerifiedWebhookEvent;
	if (typeof event.id !== 'string' || event.id !== eventIdHeader) {
		throw new WebhookVerificationError(
			'WEBHOOK_EVENT_ID_MISMATCH',
			'BitOS-Pay-Event-Id header does not match payload id'
		);
	}
	if (typeof event.type !== 'string' || !event.type) {
		throw new WebhookVerificationError(
			'WEBHOOK_INVALID_BODY',
			'Webhook event type is missing',
			400
		);
	}

	return event;
}

const processedEventIds = new Set<string>();

/** Returns true if this event id is new, false if it was already processed. */
export function recordWebhookEventOnce(eventId: string): boolean {
	if (processedEventIds.has(eventId)) return false;
	if (processedEventIds.size >= MAX_DEDUP_EVENTS) {
		const oldest = processedEventIds.values().next().value;
		if (oldest) processedEventIds.delete(oldest);
	}
	processedEventIds.add(eventId);
	return true;
}

export function clearProcessedWebhookEvents(): void {
	processedEventIds.clear();
}
