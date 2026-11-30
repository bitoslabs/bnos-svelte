import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { cancelBitosPayIntent } from '$lib/pay/client';
import {
	getLivePayConfig,
	livePayErrorResponse,
	livePayNotConfigured
} from '$lib/server/bitos-pay';

export const POST: RequestHandler = async ({ params, fetch }) => {
	const cfg = getLivePayConfig();
	if (!cfg) return livePayNotConfigured();
	try {
		const intent = await cancelBitosPayIntent({
			baseUrl: cfg.baseUrl,
			apiKey: cfg.apiKey,
			intentId: params.id,
			fetchImpl: fetch
		});
		return json(intent, { headers: { 'cache-control': 'no-store' } });
	} catch (error) {
		return livePayErrorResponse(error);
	}
};
