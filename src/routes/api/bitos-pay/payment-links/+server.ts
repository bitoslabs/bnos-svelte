import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createBitosPayPaymentLink } from '$lib/pay/client';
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
			label?: string;
			reference?: string;
		};
		const link = await createBitosPayPaymentLink({
			baseUrl: cfg.baseUrl,
			apiKey: cfg.apiKey,
			amountSats: Number(body.amountSats),
			label: body.label ? String(body.label) : undefined,
			reference: body.reference ? String(body.reference) : undefined,
			fetchImpl: fetch
		});
		return json(link, { status: 201, headers: { 'cache-control': 'no-store' } });
	} catch (error) {
		return livePayErrorResponse(error);
	}
};
