import type { RequestHandler } from './$types';
import { subscribePaymentIntent } from '$lib/server/bitos-pay-events';

const INTENT_ID_RE = /^pi_[A-Za-z0-9_-]{6,80}$/;

export const GET: RequestHandler = async ({ url }) => {
	const intentId = url.searchParams.get('intent_id')?.trim() ?? '';
	if (!INTENT_ID_RE.test(intentId)) {
		return new Response(
			JSON.stringify({ error: { code: 'INVALID_INTENT_ID', message: 'Invalid intent_id' } }),
			{
				status: 400,
				headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
			}
		);
	}

	const encoder = new TextEncoder();
	let cleanup: (() => void) | null = null;

	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			let closed = false;
			const close = () => {
				if (closed) return;
				closed = true;
				if (heartbeat) clearInterval(heartbeat);
				unsubscribe();
				try {
					controller.close();
				} catch {
					/* already closed */
				}
			};

			const send = (chunk: string) => {
				if (closed) return;
				try {
					controller.enqueue(encoder.encode(chunk));
				} catch {
					close();
				}
			};

			send(`: subscribed ${intentId}\n\n`);

			const heartbeat = setInterval(() => {
				send(': keepalive\n\n');
			}, 20_000);

			const unsubscribe = subscribePaymentIntent(intentId, (ev) => {
				send(
					`event: payment.succeeded\ndata: ${JSON.stringify({
						intent_id: ev.intentId,
						event_id: ev.eventId,
						status: ev.status
					})}\n\n`
				);
				close();
			});

			cleanup = close;
		},
		cancel() {
			cleanup?.();
		}
	});

	return new Response(stream, {
		headers: {
			'content-type': 'text/event-stream; charset=utf-8',
			'cache-control': 'no-store, no-transform',
			connection: 'keep-alive',
			'x-accel-buffering': 'no'
		}
	});
};
