import { env as privateEnv } from '$env/dynamic/private';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	WebhookVerificationError,
	recordWebhookEventOnce,
	verifyBitosPayWebhook
} from '$lib/server/bitos-pay-webhook';
import { publishVerifiedPaymentEvent } from '$lib/server/bitos-pay-events';

export const POST: RequestHandler = async ({ request }) => {
	const secret = privateEnv.BITOS_PAY_WEBHOOK_SECRET?.trim() ?? '';
	if (!secret) {
		return json(
			{
				error: {
					code: 'WEBHOOK_NOT_CONFIGURED',
					message: 'BITOS_PAY_WEBHOOK_SECRET is not configured on this server.'
				}
			},
			{ status: 503, headers: { 'cache-control': 'no-store' } }
		);
	}

	const rawBody = await request.text();
	try {
		const event = verifyBitosPayWebhook({
			rawBody,
			headers: request.headers,
			secret,
			previousSecret: privateEnv.BITOS_PAY_WEBHOOK_SECRET_PREVIOUS
		});
		const isNew = recordWebhookEventOnce(event.id);
		if (
			isNew &&
			(event.type === 'payment.succeeded' || event.type === 'invoice.settled') &&
			event.data &&
			typeof event.data === 'object'
		) {
			const data = event.data as Record<string, unknown>;
			const intentId =
				typeof data.payment_intent_id === 'string'
					? data.payment_intent_id
					: typeof data.id === 'string' && data.id.startsWith('pi_')
						? data.id
						: null;
			if (intentId) {
				publishVerifiedPaymentEvent({
					eventId: event.id,
					type: event.type,
					intentId
				});
			}
		}
		return json(
			{
				received: true,
				duplicate: !isNew,
				event_id: event.id,
				event_type: event.type
			},
			{ status: 200, headers: { 'cache-control': 'no-store' } }
		);
	} catch (error) {
		if (error instanceof WebhookVerificationError) {
			return json(
				{ error: { code: error.code, message: error.message } },
				{ status: error.status, headers: { 'cache-control': 'no-store' } }
			);
		}
		return json(
			{ error: { code: 'WEBHOOK_ERROR', message: 'Could not process webhook' } },
			{ status: 400, headers: { 'cache-control': 'no-store' } }
		);
	}
};
