import { describe, expect, it } from 'vitest';
import {
	buildTableOrderUrl,
	createTableSessionToken,
	isGuestRateLimited,
	parseTableOrderParams,
	sanitizeTableOrderItems,
	validateTableRequestSession,
	validateTableRequestToken
} from './table-qr';

describe('table-qr utils', () => {
	it('builds and parses table QR URLs round-trip', () => {
		const urlStr = buildTableOrderUrl('https://pos.example.com/', {
			merchantPubkey: 'abc123pubkey',
			branchId: 'branch-1',
			tableId: 'table-vip-1',
			tableName: 'VIP 1',
			sessionToken: 'tok999',
			sessionId: 'session-123'
		});

		expect(urlStr).toBe(
			'https://pos.example.com/t/table-vip-1?m=abc123pubkey&b=branch-1&n=VIP+1&st=tok999&sid=session-123'
		);

		const parsedUrl = new URL(urlStr);
		const parsed = parseTableOrderParams('table-vip-1', parsedUrl.searchParams);
		expect(parsed).toEqual({
			merchantPubkey: 'abc123pubkey',
			branchId: 'branch-1',
			tableId: 'table-vip-1',
			tableName: 'VIP 1',
			sessionToken: 'tok999',
			sessionId: 'session-123'
		});
	});

	it('round-trips relay hints for guest menu discovery and requests', () => {
		const urlStr = buildTableOrderUrl('https://pos.example.com', {
			merchantPubkey: 'abc123pubkey',
			branchId: 'branch-1',
			tableId: 'table-vip-1',
			relays: ['wss://relay.one', 'wss://relay.two'],
			writeRelays: ['wss://relay.two']
		});

		const parsed = parseTableOrderParams('table-vip-1', new URL(urlStr).searchParams);
		expect(parsed).toEqual({
			merchantPubkey: 'abc123pubkey',
			branchId: 'branch-1',
			tableId: 'table-vip-1',
			tableName: undefined,
			sessionToken: undefined,
			relays: ['wss://relay.one', 'wss://relay.two'],
			writeRelays: ['wss://relay.two']
		});
	});

	it('returns null when tableId or merchantPubkey is missing', () => {
		expect(parseTableOrderParams('', new URLSearchParams({ m: 'abc' }))).toBeNull();
		expect(parseTableOrderParams('t1', new URLSearchParams())).toBeNull();
	});

	it('expires session-scoped QR requests after the table session closes', () => {
		expect(validateTableRequestSession('session-1', 'session-1')).toBe(true);
		expect(validateTableRequestSession('session-2', 'session-1')).toBe(false);
		expect(validateTableRequestSession(undefined, 'session-1')).toBe(false);
		expect(validateTableRequestSession('session-1', undefined)).toBe(true);
		expect(validateTableRequestSession(undefined, undefined)).toBe(true);
	});

	it('creates non-empty session tokens', () => {
		const t1 = createTableSessionToken();
		const t2 = createTableSessionToken();
		expect(t1.length).toBeGreaterThanOrEqual(8);
		expect(t1).not.toBe(t2);
	});

	it('validates table session tokens when configured', () => {
		expect(validateTableRequestToken(undefined, undefined)).toBe(true);
		expect(validateTableRequestToken('', 'anything')).toBe(true);
		expect(validateTableRequestToken('secret123', 'secret123')).toBe(true);
		expect(validateTableRequestToken('secret123', 'wrong')).toBe(false);
		expect(validateTableRequestToken('secret123', undefined)).toBe(false);
	});

	it('rate-limits burst or high-frequency guest requests', () => {
		const now = 1_700_000_000_000;
		expect(isGuestRateLimited([], now)).toBe(false);
		expect(isGuestRateLimited([now - 2_000], now)).toBe(true);
		expect(
			isGuestRateLimited(
				[now - 50_000, now - 40_000, now - 30_000, now - 20_000, now - 10_000],
				now
			)
		).toBe(true);
		expect(isGuestRateLimited([now - 10_000, now - 5_000], now)).toBe(false);
	});

	it('sanitizes guest order item quantities and notes', () => {
		const cleaned = sanitizeTableOrderItems([
			{ productId: 'p1', quantity: 150, notes: '  extra spicy  ' },
			{ productId: 'p2', quantity: 0 },
			{ productId: '', quantity: 2 }
		]);
		expect(cleaned).toEqual([{ productId: 'p1', quantity: 99, notes: 'extra spicy' }]);
	});
});
