/**
 * Third-party (BYOK) AI provider presets shared by Settings → AI and the
 * assistant transport. API keys are never part of these presets — they live in
 * the device-local secret store (`ai-secrets.svelte.ts`).
 */

export type CustomAiProvider =
	'openai' | 'anthropic' | 'gemini' | 'openrouter' | 'ollama' | 'custom_openai';

export interface CustomProviderPreset {
	id: CustomAiProvider;
	label: string;
	defaultBaseUrl: string;
	defaultModel: string;
	suggestedModels: string[];
	requiresKey: boolean;
	keyPlaceholder: string;
	note: string;
	corsNotice?: string;
}

export const CUSTOM_PROVIDER_PRESETS: Record<CustomAiProvider, CustomProviderPreset> = {
	openai: {
		id: 'openai',
		label: 'OpenAI',
		defaultBaseUrl: 'https://api.openai.com/v1',
		defaultModel: 'gpt-4o-mini',
		suggestedModels: ['gpt-4o-mini', 'gpt-4o', 'o4-mini'],
		requiresKey: true,
		keyPlaceholder: 'sk-...',
		note: 'OpenAI-compatible Chat Completions API'
	},
	anthropic: {
		id: 'anthropic',
		label: 'Anthropic (Claude)',
		defaultBaseUrl: 'https://api.anthropic.com/v1',
		defaultModel: 'claude-sonnet-4-20250514',
		suggestedModels: ['claude-sonnet-4-20250514', 'claude-3-5-haiku-latest'],
		requiresKey: true,
		keyPlaceholder: 'sk-ant-...',
		note: 'Native Anthropic Messages API',
		corsNotice:
			'Direct browser calls to Anthropic send the `anthropic-dangerous-direct-browser-access: true` header. Your key stays on this device.'
	},
	gemini: {
		id: 'gemini',
		label: 'Google AI (Gemini)',
		defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
		defaultModel: 'gemini-2.5-flash',
		suggestedModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
		requiresKey: true,
		keyPlaceholder: 'AIza...',
		note: 'Google Gemini OpenAI-compatible endpoint'
	},
	openrouter: {
		id: 'openrouter',
		label: 'OpenRouter',
		defaultBaseUrl: 'https://openrouter.ai/api/v1',
		defaultModel: 'google/gemini-2.5-flash',
		suggestedModels: ['google/gemini-2.5-flash', 'anthropic/claude-sonnet-4', 'openai/gpt-4o-mini'],
		requiresKey: true,
		keyPlaceholder: 'sk-or-...',
		note: 'Multi-model router with a single API key'
	},
	ollama: {
		id: 'ollama',
		label: 'Ollama (Local / LAN)',
		defaultBaseUrl: 'http://localhost:11434/v1',
		defaultModel: 'qwen2.5:7b',
		suggestedModels: ['qwen2.5:7b', 'llama3.2:latest', 'gemma3:4b'],
		requiresKey: false,
		keyPlaceholder: 'Optional (leave blank for local Ollama)',
		note: 'Fully offline / LAN inference. Set OLLAMA_ORIGINS=* if CORS is blocked.'
	},
	custom_openai: {
		id: 'custom_openai',
		label: 'Custom OpenAI-Compatible',
		defaultBaseUrl: '',
		defaultModel: '',
		suggestedModels: [],
		requiresKey: false,
		keyPlaceholder: 'Optional bearer token',
		note: 'LM Studio, vLLM, LiteLLM, or a self-hosted gateway'
	}
};

export const CUSTOM_PROVIDER_LIST: CustomProviderPreset[] = Object.values(CUSTOM_PROVIDER_PRESETS);
