import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { reconcileBitosPaySettlement } from '$lib/pay/client';
import {
	getLivePayConfig,
	livePayErrorResponse,
	livePayNotConfigured
} from '$lib/server/bitos-pay';

export const POST: RequestHandler = async ({ request, fetch }) => {
	const cfg = getLivePayConfig();
	if (!cfg) return livePayNotConfigured();
	try {
		const body = (await request.json()) as { periodStart?: string; periodEnd?: string };
		const now = new Date();
		const from = new Date(now.getTime() - 24 * 60 * 60 * 1000);
		const summary = await reconcileBitosPaySettlement({
			baseUrl: cfg.baseUrl,
			apiKey: cfg.apiKey,
			periodStart: body.periodStart || from.toISOString(),
			periodEnd: body.periodEnd || now.toISOString(),
			fetchImpl: fetch
		});
		return json(summary, { status: 201, headers: { 'cache-control': 'no-store' } });
	} catch (error) {
		return livePayErrorResponse(error);
	}
};
