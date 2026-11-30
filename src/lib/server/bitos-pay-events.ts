export interface PublishedPaymentEvent {
	eventId: string;
	type: string;
	intentId: string;
	status: 'SUCCEEDED';
	receivedAt: number;
}

type Listener = (event: PublishedPaymentEvent) => void;

const MAX_RECENT = 200;
const RECENT_TTL_MS = 10 * 60 * 1000;

const listenersByIntent = new Map<string, Set<Listener>>();
const recentByIntent = new Map<string, PublishedPaymentEvent>();

function pruneRecent(now: number): void {
	for (const [id, ev] of recentByIntent) {
		if (now - ev.receivedAt > RECENT_TTL_MS) {
			recentByIntent.delete(id);
		}
	}
	while (recentByIntent.size > MAX_RECENT) {
		const oldest = recentByIntent.keys().next().value;
		if (!oldest) break;
		recentByIntent.delete(oldest);
	}
}

export function publishVerifiedPaymentEvent(input: {
	eventId: string;
	type: string;
	intentId: string;
}): PublishedPaymentEvent {
	const now = Date.now();
	pruneRecent(now);
	const event: PublishedPaymentEvent = {
		eventId: input.eventId,
		type: input.type,
		intentId: input.intentId,
		status: 'SUCCEEDED',
		receivedAt: now
	};
	recentByIntent.set(input.intentId, event);
	const listeners = listenersByIntent.get(input.intentId);
	if (listeners) {
		for (const listener of [...listeners]) {
			try {
				listener(event);
			} catch {
				/* isolate subscriber errors */
			}
		}
	}
	return event;
}

export function subscribePaymentIntent(intentId: string, listener: Listener): () => void {
	const existing = recentByIntent.get(intentId);
	if (existing && Date.now() - existing.receivedAt <= RECENT_TTL_MS) {
		queueMicrotask(() => {
			try {
				listener(existing);
			} catch {
				/* isolate subscriber errors */
			}
		});
		return () => {};
	}

	let set = listenersByIntent.get(intentId);
	if (!set) {
		set = new Set();
		listenersByIntent.set(intentId, set);
	}
	set.add(listener);

	return () => {
		const current = listenersByIntent.get(intentId);
		if (!current) return;
		current.delete(listener);
		if (current.size === 0) listenersByIntent.delete(intentId);
	};
}

export function clearPublishedPaymentEvents(): void {
	listenersByIntent.clear();
	recentByIntent.clear();
}
