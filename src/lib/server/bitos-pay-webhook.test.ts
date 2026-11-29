import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	clearProcessedWebhookEvents,
	recordWebhookEventOnce,
	verifyBitosPayWebhook
} from './bitos-pay-webhook';
import {
	clearPublishedPaymentEvents,
	publishVerifiedPaymentEvent,
	subscribePaymentIntent
} from './bitos-pay-events';

function makeSig(secret: string, timestamp: string, rawBody: string): string {
	return `v1=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`;
}

describe('BitOS Pay webhook verification', () => {
	const secret = 'whsec_test_primary_secret_123456';
	const previousSecret = 'whsec_test_old_secret_abcdef';
	const nowSec = 1_795_800_000;
	const rawBody = JSON.stringify({
		id: 'evt_123',
		type: 'payment.succeeded',
		livemode: false,
		merchant_id: 'mer_1',
		data: { id: 'pi_1', status: 'SUCCEEDED' }
	});

	beforeEach(() => {
		clearProcessedWebhookEvents();
		clearPublishedPaymentEvents();
	});

	it('verifies a valid primary signature over the exact raw body', () => {
		const ts = String(nowSec);
		const event = verifyBitosPayWebhook({
			rawBody,
			headers: {
				'BitOS-Pay-Event-Id': 'evt_123',
				'BitOS-Pay-Timestamp': ts,
				'BitOS-Pay-Signature': makeSig(secret, ts, rawBody)
			},
			secret,
			nowSeconds: nowSec
		});
		expect(event.id).toBe('evt_123');
		expect(event.type).toBe('payment.succeeded');
	});

	it('verifies previous signature during secret rotation grace window', () => {
		const ts = String(nowSec);
		const event = verifyBitosPayWebhook({
			rawBody,
			headers: {
				'BitOS-Pay-Event-Id': 'evt_123',
				'BitOS-Pay-Timestamp': ts,
				'BitOS-Pay-Signature': makeSig('whsec_new_unconfigured', ts, rawBody),
				'BitOS-Pay-Signature-Previous': makeSig(previousSecret, ts, rawBody)
			},
			secret,
			previousSecret,
			nowSeconds: nowSec
		});
		expect(event.id).toBe('evt_123');
	});

	it('rejects a tampered body', () => {
		const ts = String(nowSec);
		expect(() =>
			verifyBitosPayWebhook({
				rawBody: rawBody.replace('SUCCEEDED', 'FAILED'),
				headers: {
					'BitOS-Pay-Event-Id': 'evt_123',
					'BitOS-Pay-Timestamp': ts,
					'BitOS-Pay-Signature': makeSig(secret, ts, rawBody)
				},
				secret,
				nowSeconds: nowSec
			})
		).toThrow(/signature/i);
	});

	it('rejects a stale timestamp outside 5-minute window', () => {
		const staleTs = String(nowSec - 600);
		expect(() =>
			verifyBitosPayWebhook({
				rawBody,
				headers: {
					'BitOS-Pay-Event-Id': 'evt_123',
					'BitOS-Pay-Timestamp': staleTs,
					'BitOS-Pay-Signature': makeSig(secret, staleTs, rawBody)
				},
				secret,
				nowSeconds: nowSec
			})
		).toThrow(/timestamp/i);
	});

	it('rejects mismatched BitOS-Pay-Event-Id header and body id', () => {
		const ts = String(nowSec);
		expect(() =>
			verifyBitosPayWebhook({
				rawBody,
				headers: {
					'BitOS-Pay-Event-Id': 'evt_other',
					'BitOS-Pay-Timestamp': ts,
					'BitOS-Pay-Signature': makeSig(secret, ts, rawBody)
				},
				secret,
				nowSeconds: nowSec
			})
		).toThrow(/does not match/i);
	});

	it('deduplicates replayed event ids', () => {
		expect(recordWebhookEventOnce('evt_123')).toBe(true);
		expect(recordWebhookEventOnce('evt_123')).toBe(false);
		expect(recordWebhookEventOnce('evt_456')).toBe(true);
	});

	it('pushes verified payment events to active and late SSE subscribers', async () => {
		const liveListener = vi.fn();
		const unsub = subscribePaymentIntent('pi_live_push_1', liveListener);
		publishVerifiedPaymentEvent({
			eventId: 'evt_push_1',
			type: 'payment.succeeded',
			intentId: 'pi_live_push_1'
		});
		expect(liveListener).toHaveBeenCalledTimes(1);
		expect(liveListener.mock.calls[0][0]).toMatchObject({
			intentId: 'pi_live_push_1',
			status: 'SUCCEEDED'
		});
		unsub();

		// Late subscriber after webhook already arrived receives cached event via microtask
		const lateListener = vi.fn();
		subscribePaymentIntent('pi_live_push_1', lateListener);
		await Promise.resolve();
		expect(lateListener).toHaveBeenCalledTimes(1);
	});
});
