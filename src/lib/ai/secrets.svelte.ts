/**
 * Device-local secret store for third-party (BYOK) AI provider keys.
 *
 * Invariants:
 * - Stored only in `bnos-os:ai-secrets` inside `localStorage` or
 *   `sessionStorage`, according to `aiSettings.custom.storagePolicy`.
 * - Never written into settings, never synced to Nostr relays, never exported,
 *   and never forwarded to the bdgo AI service.
 */
import { browser } from '$app/environment';
import {
	CUSTOM_PROVIDER_PRESETS,
	type CustomAiProvider,
	type CustomProviderPreset
} from './presets';
import type { SecretStoragePolicy } from './settings.svelte';

const SECRETS_STORAGE_KEY = 'bnos-os:ai-secrets';

export { CUSTOM_PROVIDER_PRESETS, CUSTOM_PROVIDER_LIST } from './presets';
export type { CustomAiProvider, CustomProviderPreset, SecretStoragePolicy };

type SecretsMap = Partial<Record<CustomAiProvider, string>>;

function getStorage(policy: SecretStoragePolicy): Storage | null {
	if (!browser) return null;
	try {
		return policy === 'session' ? window.sessionStorage : window.localStorage;
	} catch {
		return null;
	}
}

function readRaw(storage: Storage | null): SecretsMap {
	if (!storage) return {};
	try {
		const raw = storage.getItem(SECRETS_STORAGE_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object') return {};
		const clean: SecretsMap = {};
		for (const key of Object.keys(CUSTOM_PROVIDER_PRESETS) as CustomAiProvider[]) {
			const value = (parsed as Record<string, unknown>)[key];
			if (typeof value === 'string' && value.trim()) clean[key] = value.trim();
		}
		return clean;
	} catch {
		return {};
	}
}

function writeRaw(storage: Storage | null, map: SecretsMap) {
	if (!storage) return;
	try {
		if (Object.keys(map).length === 0) storage.removeItem(SECRETS_STORAGE_KEY);
		else storage.setItem(SECRETS_STORAGE_KEY, JSON.stringify(map));
	} catch {
		/* storage unavailable */
	}
}

class AiSecretsStore {
	keys = $state<SecretsMap>({});
	activePolicy = $state<SecretStoragePolicy>('local');

	load(policy: SecretStoragePolicy = 'local') {
		this.activePolicy = policy;
		if (!browser) return;
		const primary = readRaw(getStorage(policy));
		const fallback: SecretStoragePolicy = policy === 'local' ? 'session' : 'local';
		this.keys = Object.keys(primary).length > 0 ? primary : readRaw(getStorage(fallback));
	}

	getKey(provider: CustomAiProvider): string {
		return this.keys[provider] ?? '';
	}

	hasKey(provider: CustomAiProvider): boolean {
		return Boolean(this.keys[provider]?.trim());
	}

	setKey(
		provider: CustomAiProvider,
		apiKey: string,
		policy: SecretStoragePolicy = this.activePolicy
	) {
		this.activePolicy = policy;
		const trimmed = apiKey.trim();
		const next: SecretsMap = { ...this.keys };
		if (trimmed) next[provider] = trimmed;
		else delete next[provider];
		this.keys = next;
		writeRaw(getStorage(policy), next);
	}

	clearKey(provider: CustomAiProvider, policy: SecretStoragePolicy = this.activePolicy) {
		this.activePolicy = policy;
		const next: SecretsMap = { ...this.keys };
		delete next[provider];
		this.keys = next;
		for (const candidate of ['local', 'session'] as SecretStoragePolicy[]) {
			const map = candidate === policy ? next : readRaw(getStorage(candidate));
			if (candidate !== policy && provider in map) delete map[provider];
			writeRaw(getStorage(candidate), map);
		}
	}

	clearAll() {
		this.keys = {};
		if (!browser) return;
		try {
			window.localStorage.removeItem(SECRETS_STORAGE_KEY);
			window.sessionStorage.removeItem(SECRETS_STORAGE_KEY);
		} catch {
			/* ignore */
		}
	}

	migratePolicy(nextPolicy: SecretStoragePolicy) {
		const prevPolicy = this.activePolicy;
		this.activePolicy = nextPolicy;
		if (!browser || prevPolicy === nextPolicy) return;
		const snapshot: SecretsMap = { ...this.keys };
		writeRaw(getStorage(nextPolicy), snapshot);
		try {
			getStorage(prevPolicy)?.removeItem(SECRETS_STORAGE_KEY);
		} catch {
			/* ignore */
		}
	}
}

export const aiSecrets = new AiSecretsStore();
