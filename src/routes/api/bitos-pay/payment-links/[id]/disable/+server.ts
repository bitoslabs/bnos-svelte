import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { disableBitosPayPaymentLink } from '$lib/pay/client';
import {
	getLivePayConfig,
	livePayErrorResponse,
	livePayNotConfigured
} from '$lib/server/bitos-pay';

export const POST: RequestHandler = async ({ params, fetch }) => {
	const cfg = getLivePayConfig();
	if (!cfg) return livePayNotConfigured();
	try {
		const link = await disableBitosPayPaymentLink({
			baseUrl: cfg.baseUrl,
			apiKey: cfg.apiKey,
			linkId: params.id,
			fetchImpl: fetch
		});
		return json(link, { headers: { 'cache-control': 'no-store' } });
	} catch (error) {
		return livePayErrorResponse(error);
	}
};
