/**
 * AI assistant configuration — non-secret preferences persisted per device in
 * `bnos-os:settings-ai`. API keys are deliberately absent: they live only in
 * `$lib/ai/secrets.svelte`.
 *
 * The master on/off switch mirrors the `ai` feature flag so Settings → Features
 * and the copilot never disagree.
 */
import { browser } from '$app/environment';
import { env } from '$env/dynamic/public';
import { features } from '$lib/features.svelte';
import { CUSTOM_PROVIDER_PRESETS, type CustomAiProvider } from './presets';
import { isValidWorkspaceId } from './workspace';

export type AiMode = 'bdgo' | 'custom';
export type BdgoTier = 'fast' | 'balanced' | 'reasoning';
export type SecretStoragePolicy = 'local' | 'session';
export type AiPrivacyPreset = 'minimal' | 'standard' | 'everything' | 'custom';

export interface AiPrivacyScopes {
	preset: AiPrivacyPreset;
	shareSales: boolean;
	shareCatalog: boolean;
	shareInventory: boolean;
	shareCustomers: boolean;
	shareFinance: boolean;
	shareStaff: boolean;
	shareMarketplace: boolean;
	shareRestaurant: boolean;
	sharePromotions: boolean;
	shareObp: boolean;
}

export type AiPrivacyScopeKey = Exclude<keyof AiPrivacyScopes, 'preset'>;

const PRIVACY_PRESETS: Record<
	Exclude<AiPrivacyPreset, 'custom'>,
	Record<AiPrivacyScopeKey, boolean>
> = {
	minimal: {
		shareSales: true,
		shareCatalog: true,
		shareInventory: true,
		shareCustomers: false,
		shareFinance: false,
		shareStaff: false,
		shareMarketplace: false,
		shareRestaurant: false,
		sharePromotions: false,
		shareObp: false
	},
	standard: {
		shareSales: true,
		shareCatalog: true,
		shareInventory: true,
		shareCustomers: true,
		shareFinance: true,
		shareStaff: false,
		shareMarketplace: false,
		shareRestaurant: false,
		sharePromotions: false,
		shareObp: false
	},
	everything: {
		shareSales: true,
		shareCatalog: true,
		shareInventory: true,
		shareCustomers: true,
		shareFinance: true,
		shareStaff: true,
		shareMarketplace: true,
		shareRestaurant: true,
		sharePromotions: true,
		shareObp: true
	}
};

export const AI_PRIVACY_PRESET_KEYS: Exclude<AiPrivacyPreset, 'custom'>[] = [
	'minimal',
	'standard',
	'everything'
];

export interface AiSafetySettings {
	/** Include the locally-built commerce summary in requests. */
	allowLocalReadTools: boolean;
	/** Show which context scopes were sent under each answer. */
	showContextDetails: boolean;
	/** Let the copilot propose new catalog records (products/categories). */
	allowAiActions: boolean;
}

export interface AiSettings {
	mode: AiMode;
	bdgo: {
		baseUrl: string;
		tier: BdgoTier;
		modelOverride?: string;
		zeroRetention: boolean;
		workspaceId?: string;
	};
	custom: {
		provider: CustomAiProvider;
		baseUrl: string;
		model: string;
		temperature: number;
		maxOutputTokens: number;
		storagePolicy: SecretStoragePolicy;
	};
	privacy: AiPrivacyScopes;
	safety: AiSafetySettings;
}

export const AI_SETTINGS_KEY = 'bnos-os:settings-ai';

export const DEFAULT_AI_SETTINGS: AiSettings = {
	mode: 'bdgo',
	bdgo: {
		baseUrl: env.PUBLIC_BDGO_AI_URL || 'https://ai.bitdigo.com',
		tier: 'fast',
		zeroRetention: true,
		workspaceId: undefined
	},
	custom: {
		provider: 'openai',
		baseUrl: 'https://api.openai.com/v1',
		model: 'gpt-4o-mini',
		temperature: 0.3,
		maxOutputTokens: 2048,
		storagePolicy: 'local'
	},
	privacy: {
		preset: 'minimal',
		...PRIVACY_PRESETS.minimal
	},
	safety: {
		allowLocalReadTools: true,
		showContextDetails: false,
		allowAiActions: false
	}
};

function mergeSettings(raw: unknown): AiSettings {
	if (!raw || typeof raw !== 'object') return structuredClone(DEFAULT_AI_SETTINGS);
	const src = raw as Partial<AiSettings>;
	const mode: AiMode = src.mode === 'custom' ? 'custom' : 'bdgo';
	const provider: CustomAiProvider =
		src.custom?.provider && src.custom.provider in CUSTOM_PROVIDER_PRESETS
			? src.custom.provider
			: DEFAULT_AI_SETTINGS.custom.provider;
	const tier: BdgoTier =
		src.bdgo?.tier === 'balanced' || src.bdgo?.tier === 'reasoning' ? src.bdgo.tier : 'fast';
	// Local organization ids are not AI workspace UUIDs — drop them on load.
	const workspaceId = isValidWorkspaceId(src.bdgo?.workspaceId)
		? src.bdgo?.workspaceId?.trim()
		: undefined;
	const preset: AiPrivacyPreset =
		src.privacy?.preset === 'minimal' ||
		src.privacy?.preset === 'standard' ||
		src.privacy?.preset === 'everything'
			? src.privacy.preset
			: src.privacy
				? 'custom'
				: 'minimal';

	return {
		...DEFAULT_AI_SETTINGS,
		...src,
		mode,
		bdgo: { ...DEFAULT_AI_SETTINGS.bdgo, ...src.bdgo, tier, workspaceId },
		custom: { ...DEFAULT_AI_SETTINGS.custom, ...src.custom, provider },
		privacy: { ...DEFAULT_AI_SETTINGS.privacy, ...src.privacy, preset },
		safety: { ...DEFAULT_AI_SETTINGS.safety, ...src.safety }
	};
}

class AiSettingsStore {
	state = $state<AiSettings>(structuredClone(DEFAULT_AI_SETTINGS));

	load = () => {
		if (!browser) return;
		try {
			const raw = localStorage.getItem(AI_SETTINGS_KEY);
			if (raw) this.state = mergeSettings(JSON.parse(raw));
		} catch {
			this.state = structuredClone(DEFAULT_AI_SETTINGS);
		}
	};

	private persist = () => {
		if (!browser) return;
		try {
			localStorage.setItem(AI_SETTINGS_KEY, JSON.stringify(this.state));
		} catch {
			/* storage unavailable */
		}
	};

	get enabled(): boolean {
		return features.state.ai;
	}

	setEnabled = (enabled: boolean) => {
		features.set('ai', enabled);
	};

	setMode = (mode: AiMode) => {
		this.state = { ...this.state, mode };
		this.persist();
	};

	setBdgo = (patch: Partial<AiSettings['bdgo']>) => {
		this.state = { ...this.state, bdgo: { ...this.state.bdgo, ...patch } };
		this.persist();
	};

	setCustom = (patch: Partial<AiSettings['custom']>) => {
		this.state = { ...this.state, custom: { ...this.state.custom, ...patch } };
		this.persist();
	};

	setPrivacy = (patch: Partial<AiPrivacyScopes>) => {
		const touchesScope = (Object.keys(patch) as (keyof AiPrivacyScopes)[]).some(
			(key) => key !== 'preset'
		);
		const preset: AiPrivacyPreset =
			patch.preset ?? (touchesScope ? 'custom' : this.state.privacy.preset);
		this.state = {
			...this.state,
			privacy: { ...this.state.privacy, ...patch, preset }
		};
		this.persist();
	};

	setPrivacyPreset = (preset: Exclude<AiPrivacyPreset, 'custom'>) => {
		this.state = {
			...this.state,
			privacy: { preset, ...PRIVACY_PRESETS[preset] }
		};
		this.persist();
	};

	setSafety = (patch: Partial<AiSafetySettings>) => {
		this.state = { ...this.state, safety: { ...this.state.safety, ...patch } };
		this.persist();
	};
}

export const aiSettings = new AiSettingsStore();

/** Shared defaults for the web secret store policy. */
export const DEFAULT_STORAGE_POLICY: SecretStoragePolicy = 'local';
