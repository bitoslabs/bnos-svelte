/**
 * App-wide restaurant alert loop.
 *
 * Guest QR requests are signed Nostr events, so the merchant needs to keep
 * watching for them even when the Tables/Waiter pages are closed. This starts a
 * lightweight foreground poll that mirrors new requests into the local store
 * (which also pushes a notification). Idempotent per app session.
 */
import { browser } from '$app/environment';
import { session } from '$nostr/session.svelte';
import { syncGuestRequests } from './store';

const POLL_INTERVAL_MS = 30_000;

let started = false;

function poll(): void {
	if (!session.pubkey) return;
	if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
	void syncGuestRequests();
}

export function startRestaurantNotifications(): void {
	if (!browser || started) return;
	started = true;

	const onVisibility = () => {
		if (document.visibilityState === 'visible') poll();
	};
	const onOnline = () => poll();

	poll();
	window.setInterval(poll, POLL_INTERVAL_MS);
	window.addEventListener('online', onOnline);
	document.addEventListener('visibilitychange', onVisibility);
}
