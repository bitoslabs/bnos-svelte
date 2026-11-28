import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createBitosPayIntent } from '$lib/pay/client';
import {
	getLivePayConfig,
	livePayErrorResponse,
	livePayNotConfigured
} from '$lib/server/bitos-pay';

export const POST: RequestHandler = async ({ request, fetch }) => {
	const cfg = getLivePayConfig();
	if (!cfg) return livePayNotConfigured();
	try {
		const body = (await request.json()) as {
			amountSats?: number;
			externalReference?: string;
			memo?: string;
			idempotencyKey?: string;
		};
		const intent = await createBitosPayIntent({
			baseUrl: cfg.baseUrl,
			apiKey: cfg.apiKey,
			amountSats: Number(body.amountSats),
			externalReference:
				String(body.externalReference ?? '').trim() || `bnos-live-${Date.now()}`,
			memo: body.memo ? String(body.memo) : undefined,
			idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : undefined,
			fetchImpl: fetch
		});
		return json(intent, { status: 201, headers: { 'cache-control': 'no-store' } });
	} catch (error) {
		return livePayErrorResponse(error);
	}
};
