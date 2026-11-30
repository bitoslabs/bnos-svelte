import { describe, expect, it, vi } from 'vitest';
import {
	cancelBitosPayIntent,
	createBitosPayIntent,
	createBitosPayPaymentLink,
	disableBitosPayPaymentLink,
	getBitosPayIntent,
	loadBitosPayBalances,
	loadBitosPayEntitlement,
	loadBitosPayMerchant,
	loadBitosPayPaymentLinks,
	loadBitosPayPayments,
	loadBitosPaySettlementSummary,
	reconcileBitosPaySettlement,
	syncBitosPayWorkspace
} from './client';

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

const syncBody = {
	object: 'bnos_workspace_sync',
	organization_id: 'org_pay_1',
	merchant_id: 'mer_1',
	provider_connection_id: 'pc_1',
	api_key: 'bp_test_secret',
	api_key_id: 'key_1',
	owner_pubkey: 'a'.repeat(64),
	subject_ref: 'bnos:org-123',
	created: true,
	livemode: false,
	console_url: '/console/',
	verification: 'owner_key_only',
	warning: 'sandbox'
};

describe('BitOS Pay sync client', () => {
	it('signs the challenge and sends the workspace binding', async () => {
		const fetchImpl = vi
			.fn()
			.mockResolvedValueOnce(
				json({
					challenge: 'nch_1',
					origin: 'https://pay.example',
					expires_at: '2026-01-01T00:00:00Z'
				})
			)
			.mockResolvedValueOnce(json(syncBody, 201));
		const signer = {
			signEvent: vi.fn(async (template) => ({
				...template,
				pubkey: 'b'.repeat(64),
				id: 'c'.repeat(64),
				sig: 'd'.repeat(128)
			}))
		};
		const result = await syncBitosPayWorkspace({
			baseUrl: 'https://pay.example/',
			workspaceId: 'org-123',
			workspaceName: 'Shop',
			merchantName: 'Shop',
			country: 'LA',
			signer,
			fetchImpl
		});
		expect(result.apiKey).toBe('bp_test_secret');
		expect(result.sync.subject_ref).toBe('bnos:org-123');
		expect(signer.signEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: 22242,
				tags: expect.arrayContaining([['subject', 'bnos:org-123']])
			})
		);
		const body = JSON.parse(fetchImpl.mock.calls[1][1].body as string);
		expect(body.workspace_id).toBe('org-123');
		expect(body.event.tags).toContainEqual(['subject', 'bnos:org-123']);
	});

	it('keeps an existing key when a later sync returns no key', async () => {
		const fetchImpl = vi
			.fn()
			.mockResolvedValueOnce(json({ challenge: 'nch_1', origin: 'https://pay.example' }))
			.mockResolvedValueOnce(json({ ...syncBody, api_key: null, created: false }));
		const result = await syncBitosPayWorkspace({
			baseUrl: 'https://pay.example',
			workspaceId: 'org-123',
			workspaceName: 'Shop',
			merchantName: 'Shop',
			existingApiKey: 'bp_test_old',
			signer: {
				signEvent: async (template) => ({
					...template,
					pubkey: 'b'.repeat(64),
					id: 'c'.repeat(64),
					sig: 'd'.repeat(128)
				})
			},
			fetchImpl
		});
		expect(result.apiKey).toBe('bp_test_old');
		expect(result.sync.created).toBe(false);
	});

	it('maps a workspace conflict and refuses a different subject', async () => {
		const fetchImpl = vi
			.fn()
			.mockResolvedValueOnce(json({ challenge: 'nch_1', origin: 'https://pay.example' }))
			.mockResolvedValueOnce(
				json({ error: { code: 'PAY_SUBJECT_CONFLICT', message: 'linked' } }, 409)
			);
		await expect(
			syncBitosPayWorkspace({
				baseUrl: 'https://pay.example',
				workspaceId: 'org-123',
				workspaceName: 'Shop',
				merchantName: 'Shop',
				signer: {
					signEvent: async (template) => ({
						...template,
						pubkey: 'b'.repeat(64),
						id: 'c'.repeat(64),
						sig: 'd'.repeat(128)
					})
				},
				fetchImpl
			})
		).rejects.toMatchObject({ code: 'PAY_SUBJECT_CONFLICT', status: 409 });
	});

	it('loads the entitlement with the sandbox key', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(
			json({
				object: 'entitlement',
				organization_id: 'org_pay_1',
				plan: 'workspace_free',
				features: [],
				limits: {},
				status: 'ACTIVE',
				revision: 0
			})
		);
		const entitlement = await loadBitosPayEntitlement({
			baseUrl: 'https://pay.example',
			apiKey: 'bp_test_secret',
			fetchImpl
		});
		expect(entitlement.plan).toBe('workspace_free');
		expect(fetchImpl.mock.calls[0][1].headers.authorization).toBe('Bearer bp_test_secret');
	});

	it('creates and polls a payment intent with idempotency key', async () => {
		const fetchImpl = vi
			.fn()
			.mockResolvedValueOnce(
				json(
					{
						id: 'pi_test_1',
						status: 'PENDING',
						amount: 500,
						currency: 'SAT',
						scale: 0,
						expires_at: '2026-11-27T18:00:00Z',
						payment: { method: 'lightning', invoice: 'lnbc500n1test', payment_hash: 'h1' }
					},
					201
				)
			)
			.mockResolvedValueOnce(
				json({
					id: 'pi_test_1',
					status: 'SUCCEEDED',
					amount: 500,
					currency: 'SAT',
					scale: 0,
					expires_at: '2026-11-27T18:00:00Z',
					payment: { method: 'lightning', invoice: 'lnbc500n1test', payment_hash: 'h1' }
				})
			);
		const created = await createBitosPayIntent({
			baseUrl: 'https://pay.example',
			apiKey: 'bp_test_secret',
			amountSats: 500,
			externalReference: 'bnos-pos-1',
			memo: 'Latte',
			idempotencyKey: 'idem-1',
			fetchImpl
		});
		expect(created.id).toBe('pi_test_1');
		expect(created.payment?.invoice).toBe('lnbc500n1test');
		expect(fetchImpl.mock.calls[0][1].headers['idempotency-key']).toBe('idem-1');
		const body = JSON.parse(fetchImpl.mock.calls[0][1].body as string);
		expect(body).toMatchObject({
			external_reference: 'bnos-pos-1',
			amount: 500,
			currency: 'SAT',
			scale: 0,
			payment_method: 'lightning'
		});

		const polled = await getBitosPayIntent({
			baseUrl: 'https://pay.example',
			apiKey: 'bp_test_secret',
			intentId: 'pi_test_1',
			fetchImpl
		});
		expect(polled.status).toBe('SUCCEEDED');
	});

	it('loads merchant profile for connection verification', async () => {
		const fetchImpl = vi
			.fn()
			.mockResolvedValue(json({ id: 'mer_1', name: 'Jan cafe', status: 'ACTIVE' }));
		const merchant = await loadBitosPayMerchant({
			baseUrl: 'https://pay.example',
			apiKey: 'bp_test_secret',
			fetchImpl
		});
		expect(merchant.id).toBe('mer_1');
		expect(merchant.name).toBe('Jan cafe');
	});

	it('loads ledger balances and recent payments', async () => {
		const fetchImpl = vi
			.fn()
			.mockResolvedValueOnce(
				json({
					object: 'list',
					data: [
						{
							account_code: 'merchant_payable',
							account_type: 'LIABILITY',
							currency: 'SAT',
							scale: 0,
							debit_msat: '0',
							credit_msat: '500000',
							balance_msat: '500000'
						}
					]
				})
			)
			.mockResolvedValueOnce(
				json({
					object: 'list',
					data: [
						{
							id: 'pi_1',
							status: 'SUCCEEDED',
							amount: 500,
							currency: 'SAT',
							scale: 0,
							external_reference: 'bnos-pos-1',
							expires_at: '2026-11-27T18:00:00Z'
						}
					]
				})
			);
		const balances = await loadBitosPayBalances({
			baseUrl: 'https://pay.example',
			apiKey: 'bp_test_secret',
			fetchImpl
		});
		expect(balances).toHaveLength(1);
		expect(balances[0].account_code).toBe('merchant_payable');

		const payments = await loadBitosPayPayments({
			baseUrl: 'https://pay.example',
			apiKey: 'bp_test_secret',
			limit: 5,
			fetchImpl
		});
		expect(payments).toHaveLength(1);
		expect(payments[0].id).toBe('pi_1');
		expect(fetchImpl.mock.calls[1][0]).toBe('https://pay.example/v1/payments?limit=5');
	});

	it('creates, lists, disables payment links and loads settlement summary', async () => {
		const link = {
			id: 'plk_1',
			amount: 5000,
			currency: 'SAT',
			scale: 0,
			label: 'Iced Latte',
			status: 'ACTIVE',
			url: 'https://pay.example/pay/plk_1'
		};
		const fetchImpl = vi
			.fn()
			.mockResolvedValueOnce(json(link, 201))
			.mockResolvedValueOnce(json({ object: 'list', data: [link] }))
			.mockResolvedValueOnce(json({ ...link, status: 'DISABLED' }))
			.mockResolvedValueOnce(
				json({
					period_start: '2026-11-26T00:00:00Z',
					period_end: '2026-11-27T00:00:00Z',
					transaction_count: 3,
					gross: 15000,
					fees: 150,
					net: 14850,
					ledger_balanced: true,
					status: 'COMPLETED'
				})
			);

		const created = await createBitosPayPaymentLink({
			baseUrl: 'https://pay.example',
			apiKey: 'bp_test_secret',
			amountSats: 5000,
			label: 'Iced Latte',
			idempotencyKey: 'plk-idem-1',
			fetchImpl
		});
		expect(created.url).toBe('https://pay.example/pay/plk_1');
		expect(fetchImpl.mock.calls[0][1].headers['idempotency-key']).toBe('plk-idem-1');

		const list = await loadBitosPayPaymentLinks({
			baseUrl: 'https://pay.example',
			apiKey: 'bp_test_secret',
			fetchImpl
		});
		expect(list).toHaveLength(1);

		const disabled = await disableBitosPayPaymentLink({
			baseUrl: 'https://pay.example',
			apiKey: 'bp_test_secret',
			linkId: 'plk_1',
			fetchImpl
		});
		expect(disabled.status).toBe('DISABLED');

		const summary = await loadBitosPaySettlementSummary({
			baseUrl: 'https://pay.example',
			apiKey: 'bp_test_secret',
			fetchImpl
		});
		expect(summary.net).toBe(14850);
		expect(summary.ledger_balanced).toBe(true);
	});

	it('cancels a pending payment intent and reconciles a settlement period', async () => {
		const fetchImpl = vi
			.fn()
			.mockResolvedValueOnce(
				json({
					id: 'pi_pending_1',
					status: 'CANCELLED',
					amount: 500,
					currency: 'SAT',
					scale: 0,
					expires_at: '2026-11-27T18:00:00Z'
				})
			)
			.mockResolvedValueOnce(
				json(
					{
						period_start: '2026-11-26T00:00:00Z',
						period_end: '2026-11-27T00:00:00Z',
						transaction_count: 2,
						gross: 1000,
						fees: 10,
						net: 990,
						ledger_balanced: true,
						status: 'COMPLETED'
					},
					201
				)
			);

		const cancelled = await cancelBitosPayIntent({
			baseUrl: 'https://pay.example',
			apiKey: 'bp_test_secret',
			intentId: 'pi_pending_1',
			fetchImpl
		});
		expect(cancelled.status).toBe('CANCELLED');
		expect(fetchImpl.mock.calls[0][0]).toBe(
			'https://pay.example/v1/payment-intents/pi_pending_1/cancel'
		);

		const reconciled = await reconcileBitosPaySettlement({
			baseUrl: 'https://pay.example',
			apiKey: 'bp_test_secret',
			periodStart: '2026-11-26T00:00:00Z',
			periodEnd: '2026-11-27T00:00:00Z',
			fetchImpl
		});
		expect(reconciled.net).toBe(990);
		expect(fetchImpl.mock.calls[1][0]).toBe('https://pay.example/v1/settlements/reconcile');
	});
});
