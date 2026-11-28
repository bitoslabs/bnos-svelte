import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	loadBitosPayBalances,
	loadBitosPayEntitlement,
	loadBitosPayMerchant,
	loadBitosPayPaymentLinks,
	loadBitosPayPayments,
	loadBitosPaySettlementSummary
} from '$lib/pay/client';
import { getLivePayConfig, livePayErrorResponse } from '$lib/server/bitos-pay';

export const GET: RequestHandler = async ({ fetch }) => {
	const cfg = getLivePayConfig();
	if (!cfg) {
		return json({ configured: false }, { headers: { 'cache-control': 'no-store' } });
	}
	try {
		const merchant = await loadBitosPayMerchant({
			baseUrl: cfg.baseUrl,
			apiKey: cfg.apiKey,
			fetchImpl: fetch
		});
		const [entitlementRes, balancesRes, paymentsRes, linksRes, settlementRes] =
			await Promise.allSettled([
				loadBitosPayEntitlement({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, fetchImpl: fetch }),
				loadBitosPayBalances({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, fetchImpl: fetch }),
				loadBitosPayPayments({
					baseUrl: cfg.baseUrl,
					apiKey: cfg.apiKey,
					limit: 10,
					fetchImpl: fetch
				}),
				loadBitosPayPaymentLinks({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, fetchImpl: fetch }),
				loadBitosPaySettlementSummary({
					baseUrl: cfg.baseUrl,
					apiKey: cfg.apiKey,
					fetchImpl: fetch
				})
			]);

		return json(
			{
				configured: true,
				livemode: true,
				baseUrl: cfg.baseUrl,
				consoleUrl: cfg.consoleUrl,
				keyPrefix: cfg.keyPrefix,
				merchant,
				entitlement: entitlementRes.status === 'fulfilled' ? entitlementRes.value : null,
				balances: balancesRes.status === 'fulfilled' ? balancesRes.value : [],
				payments: paymentsRes.status === 'fulfilled' ? paymentsRes.value : [],
				paymentLinks: linksRes.status === 'fulfilled' ? linksRes.value : [],
				settlementSummary: settlementRes.status === 'fulfilled' ? settlementRes.value : null
			},
			{ headers: { 'cache-control': 'no-store' } }
		);
	} catch (error) {
		return livePayErrorResponse(error);
	}
};
