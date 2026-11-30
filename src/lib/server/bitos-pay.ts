import { env as privateEnv } from '$env/dynamic/private';
import { env as publicEnv } from '$env/dynamic/public';
import { json } from '@sveltejs/kit';
import { BitosPayError, normalizePayUrl } from '$lib/pay/protocol';

export interface LivePayConfig {
	baseUrl: string;
	apiKey: string;
	keyPrefix: string;
	consoleUrl: string;
}

export function getLivePayConfig(): LivePayConfig | null {
	const rawKey = privateEnv.BITOS_PAY_LIVE_API_KEY?.trim() ?? '';
	if (!rawKey.startsWith('bp_live_') || rawKey.length < 20) return null;
	const rawUrl =
		privateEnv.BITOS_PAY_LIVE_URL?.trim() ||
		publicEnv.PUBLIC_BITOS_PAY_URL?.trim() ||
		'http://127.0.0.1:8788';
	try {
		const baseUrl = normalizePayUrl(rawUrl);
		return {
			baseUrl,
			apiKey: rawKey,
			keyPrefix: `${rawKey.slice(0, 14)}••••${rawKey.slice(-4)}`,
			consoleUrl: `${baseUrl}/console/`
		};
	} catch {
		return null;
	}
}

export function livePayNotConfigured(): Response {
	return json(
		{
			error: {
				code: 'PAY_LIVE_NOT_CONFIGURED',
				message:
					'Live BitOS Pay is not configured on this server. Set BITOS_PAY_LIVE_API_KEY=bp_live_… in server .env.'
			}
		},
		{ status: 503 }
	);
}

export function livePayErrorResponse(error: unknown): Response {
	if (error instanceof BitosPayError) {
		return json(
			{ error: { code: error.code, message: error.message } },
			{ status: error.status ?? 502 }
		);
	}
	return json(
		{
			error: {
				code: 'PAY_LIVE_ERROR',
				message: error instanceof Error ? error.message : 'BitOS Pay live request failed'
			}
		},
		{ status: 502 }
	);
}
