<script lang="ts">
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { t } from '$lib/i18n/i18n.svelte';
	import Icon from '$lib/components/ui/Icon.svelte';
	import PageHeader from '$lib/components/ui/PageHeader.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import Input from '$lib/components/ui/Input.svelte';
	import Switch from '$lib/components/ui/Switch.svelte';
	import QrCode from '$lib/components/ui/QrCode.svelte';
	import { testLightningAddress } from '$lib/pos/lightning';
	import { nwcConnect, nwcGetInfo, nwcGetBalanceSats } from '$lib/nostr/nwc-client';
	import { bitosPay } from '$lib/pay/state.svelte';
	import { loadBitosPayMerchant } from '$lib/pay/client';
	import { toast } from '$lib/stores/toast.svelte';
	import { confirm } from '$lib/stores/confirm.svelte';
	import SaveBar from '$lib/components/ui/SaveBar.svelte';
	import { browser } from '$app/environment';
	import { syncPaymentSettingsToNostr, PAYMENT_SETTINGS_SYNC_EVENT } from '$nostr/payment-settings';
	import { dataSync } from '$nostr/sync.svelte';

	const KEY = 'bnos-os:settings-bitcoin';

	// ── Rate settings ──────────────────────────
	let rateSource = $state<'auto' | 'manual'>('auto');
	let manualRate = $state(0);
	let effectiveRate = $state(0);
	let rateLoading = $state(false);
	let rateError = $state('');
	let cacheAgeLabel = $state('');
	let currency = $state('$');

	// ── Lightning provider ──────────────────────
	let lightningProvider = $state<string>('');
	let lightningAddress = $state('');
	let lndUrl = $state('');
	let lndMacaroon = $state('');
	let phoenixdUrl = $state('');
	let phoenixdPass = $state('');
	let albyApiKey = $state('');
	let nwcUrl = $state('');
	let blinkApiKey = $state('');
	let blinkWalletId = $state('');
	let strikeApiKey = $state('');

	// ── Node status (populated by a successful test) ──
	let nodePubkey = $state('');
	let nodeAlias = $state('');

	// ── Payment settings ────────────────────────
	let defaultMemo = $state('Payment');
	let defaultExpiry = $state(3600);
	let minAmount = $state(0);
	let maxAmount = $state(0);

	// ── Receipt ─────────────────────────────────
	let receiptShowSats = $state(false);

	// ── Test connection ─────────────────────────
	let testStatus = $state<'idle' | 'loading' | 'success' | 'error'>('idle');
	let testResult = $state('');
	/** Detection capability proven by the last test, for the result chips. */
	let testCapMode = $state<'instant' | 'poll' | 'manual' | null>(null);
	/** Connection fields frozen at the moment of the last successful test —
	 *  editing any of them flips the header pill back to "Not verified". */
	let verifiedSnapshot = $state('');

	/** Connection fields that invalidate a verification when changed. */
	function providerFieldsSnapshot(): string {
		return JSON.stringify([
			lightningProvider,
			lightningAddress,
			nwcUrl,
			blinkApiKey,
			blinkWalletId,
			albyApiKey,
			strikeApiKey,
			lndUrl,
			lndMacaroon,
			phoenixdUrl,
			phoenixdPass
		]);
	}
	/** A test result only counts while the connection fields are untouched. */
	const connectionVerified = $derived(
		testStatus === 'success' &&
			verifiedSnapshot !== '' &&
			verifiedSnapshot === providerFieldsSnapshot()
	);
	/** Header pill state — single source of truth (no stale "Connected"). */
	const connPill = $derived(
		testStatus === 'loading'
			? 'testing'
			: connectionVerified
				? 'verified'
				: testStatus === 'error'
					? 'error'
					: lightningProvider
						? 'unverified'
						: 'none'
	);

	// ── Conversion preview ──────────────────────
	let previewAmount = $state(100);

	/** How the POS detects payment for each provider — shown up-front on the
	 *  card so the merchant knows what to expect before configuring. */
	const providerOptions: {
		id: string;
		label: string;
		icon: string;
		desc: string;
		detect: 'instant' | 'auto' | 'manual' | 'varies';
	}[] = [
		{
			id: 'bitos-pay-live',
			label: 'BitOS Pay (Live)',
			icon: 'lucide:shield-check',
			desc: 'Server-side bp_live_ proxy (real Lightning)',
			detect: 'auto'
		},
		{
			id: 'bitos-pay',
			label: 'BitOS Pay',
			icon: 'lucide:zap',
			desc: 'Connected BitOS Pay workspace (sandbox)',
			detect: 'auto'
		},
		{
			id: 'lnaddress',
			label: 'Lightning Address',
			icon: 'lucide:at-sign',
			desc: 'user@domain.com · no node needed',
			detect: 'varies'
		},
		{
			id: 'nwc',
			label: 'NWC (Nostr Wallet Connect)',
			icon: 'lucide:link',
			desc: 'Connection string from your wallet',
			detect: 'instant'
		},
		{
			id: 'blink',
			label: 'Blink (Galoy)',
			icon: 'lucide:wallet',
			desc: 'Blink / Bitcoin Beach wallet',
			detect: 'auto'
		},
		{ id: 'alby', label: 'Alby', icon: 'lucide:zap', desc: 'Alby API key', detect: 'auto' },
		{
			id: 'strike',
			label: 'Strike',
			icon: 'lucide:credit-card',
			desc: 'Strike API key',
			detect: 'manual'
		},
		{
			id: 'lnd',
			label: 'LND (REST)',
			icon: 'lucide:server',
			desc: 'Self-hosted node',
			detect: 'manual'
		},
		{
			id: 'phoenixd',
			label: 'PhoenixD',
			icon: 'lucide:flame',
			desc: 'Self-hosted daemon',
			detect: 'manual'
		}
	];

	// ── Rate fetching ───────────────────────────
	const RATE_APIS = [
		{
			url: 'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd',
			extract: (d: { bitcoin?: { usd?: number } }) => d?.bitcoin?.usd
		},
		{
			url: 'https://api.coinbase.com/v2/prices/BTC-USD/spot',
			extract: (d: { data?: { amount?: string } }) => parseFloat(d?.data?.amount ?? '')
		}
	];

	async function fetchRate(): Promise<number> {
		for (const api of RATE_APIS) {
			try {
				const res = await fetch(api.url);
				if (!res.ok) continue;
				const data = await res.json();
				const price = api.extract(data);
				if (price && price > 0) return price;
			} catch {
				/* try next */
			}
		}
		throw new Error('All rate sources failed');
	}

	async function refreshRates() {
		rateLoading = true;
		rateError = '';
		try {
			const rate = await fetchRate();
			effectiveRate = rate;
			rateError = '';
			if (browser) {
				localStorage.setItem('bnos-os:btc-rate', JSON.stringify({ rate, ts: Date.now() }));
			}
			updateCacheAge();
		} catch (err) {
			rateError = (err as Error)?.message || 'Failed to fetch rate';
		} finally {
			rateLoading = false;
		}
	}

	function updateCacheAge() {
		if (!browser) return;
		try {
			const raw = localStorage.getItem('bnos-os:btc-rate');
			if (!raw) return;
			const { ts } = JSON.parse(raw);
			const mins = Math.floor((Date.now() - ts) / 60000);
			cacheAgeLabel =
				mins < 1 ? 'just now' : mins < 60 ? `${mins}m ago` : `${Math.floor(mins / 60)}h ago`;
		} catch {
			/* */
		}
	}

	let effectiveDisplay = $derived(rateSource === 'manual' ? manualRate : effectiveRate);
	let previewSats = $derived(
		effectiveDisplay > 0 ? Math.round((previewAmount / effectiveDisplay) * 100_000_000) : 0
	);

	function formatSat(n: number): string {
		return n.toLocaleString();
	}

	// ── Dirty tracking (sticky SaveBar) ─────────
	function snapshot() {
		return {
			rateSource,
			manualRate,
			lightningProvider,
			lightningAddress,
			lndUrl,
			lndMacaroon,
			phoenixdUrl,
			phoenixdPass,
			albyApiKey,
			nwcUrl,
			blinkApiKey,
			blinkWalletId,
			strikeApiKey,
			defaultMemo,
			defaultExpiry,
			minAmount,
			maxAmount,
			receiptShowSats
		};
	}
	let saved = $state<ReturnType<typeof snapshot> | null>(null);
	const dirty = $derived(saved !== null && JSON.stringify(snapshot()) !== JSON.stringify(saved));

	/** Discard: roll the form back to the last saved values. */
	function discardChanges() {
		if (!saved) return;
		rateSource = saved.rateSource;
		manualRate = saved.manualRate;
		lightningProvider = saved.lightningProvider;
		lightningAddress = saved.lightningAddress;
		lndUrl = saved.lndUrl;
		lndMacaroon = saved.lndMacaroon;
		phoenixdUrl = saved.phoenixdUrl;
		phoenixdPass = saved.phoenixdPass;
		albyApiKey = saved.albyApiKey;
		nwcUrl = saved.nwcUrl;
		blinkApiKey = saved.blinkApiKey;
		blinkWalletId = saved.blinkWalletId;
		strikeApiKey = saved.strikeApiKey;
		defaultMemo = saved.defaultMemo;
		defaultExpiry = saved.defaultExpiry;
		minAmount = saved.minAmount;
		maxAmount = saved.maxAmount;
		receiptShowSats = saved.receiptShowSats;
	}

	// ── Test connection ─────────────────────────
	/** One button, honest per-provider behavior:
	 *  lnaddress / nwc / blink → real live handshake; node providers →
	 *  config-presence check (a signed invoice call can't be safely mocked). */
	async function testConnection() {
		testStatus = 'loading';
		testResult = '';
		testCapMode = null;
		try {
			// Field-presence checks (apply to every provider).
			if (lightningProvider === 'bitos-pay-live') {
				bitosPay.load();
				if (bitosPay.liveConnection) {
					const merchant = await loadBitosPayMerchant({
						baseUrl: bitosPay.liveConnection.baseUrl,
						apiKey: bitosPay.liveConnection.apiKey
					});
					nodePubkey = '';
					nodeAlias = merchant.name;
					testCapMode = 'poll';
					testStatus = 'success';
					verifiedSnapshot = providerFieldsSnapshot();
					testResult = `✓ LIVE ${merchant.name} (${merchant.id}) · self-hosted ${bitosPay.liveConnection.baseUrl}`;
					toast.success(
						'BitOS Pay Live verified',
						`POS Lightning checkout will create LIVE payment intents on ${bitosPay.liveConnection.baseUrl}.`
					);
					return;
				}
				const status = await bitosPay.refreshLiveStatus();
				if (!status?.configured || !status.merchant) {
					throw new Error(
						'Connect your self-hosted Live BitOS Pay in Settings → BitOS Pay (Live tab) first.'
					);
				}
				nodePubkey = '';
				nodeAlias = status.merchant.name;
				testCapMode = 'poll';
				testStatus = 'success';
				verifiedSnapshot = providerFieldsSnapshot();
				testResult = `✓ LIVE ${status.merchant.name} (${status.merchant.id}) · server-side key ${status.keyPrefix}`;
				toast.success(
					'BitOS Pay Live verified',
					`POS Lightning checkout will create LIVE payment intents for ${status.merchant.name}.`
				);
				return;
			}
			if (lightningProvider === 'bitos-pay') {
				bitosPay.load();
				const conn = bitosPay.connection;
				if (!conn || !conn.apiKey) {
					throw new Error(
						'Connect BitOS Pay and save a sandbox API key in Settings → BitOS Pay first'
					);
				}
				const merchant = await loadBitosPayMerchant({
					baseUrl: conn.baseUrl,
					apiKey: conn.apiKey
				});
				nodePubkey = '';
				nodeAlias = merchant.name;
				testCapMode = 'poll';
				testStatus = 'success';
				verifiedSnapshot = providerFieldsSnapshot();
				testResult = `✓ ${merchant.name} (${merchant.id}) · auto-confirms via BitOS Pay`;
				toast.success(
					'BitOS Pay verified',
					`POS Lightning checkout will create payment intents for ${merchant.name}.`
				);
				return;
			}
			if (lightningProvider === 'lnaddress' && !lightningAddress)
				throw new Error('Enter a Lightning Address');
			if (lightningProvider === 'lnd' && !lndUrl) throw new Error('Enter LND REST URL');
			if (lightningProvider === 'phoenixd' && !phoenixdUrl) throw new Error('Enter PhoenixD URL');
			if (lightningProvider === 'alby' && !albyApiKey) throw new Error('Enter Alby API key');
			if (lightningProvider === 'nwc' && !nwcUrl)
				throw new Error('Enter the NWC connection string');
			if (lightningProvider === 'blink' && !blinkApiKey) throw new Error('Enter Blink API key');
			if (lightningProvider === 'strike' && !strikeApiKey) throw new Error('Enter Strike API key');

			// Lightning Address → REAL LNURL-pay resolution (live network test).
			if (lightningProvider === 'lnaddress') {
				const res = await testLightningAddress(lightningAddress);
				if (!res.ok) throw new Error(res.error);
				nodePubkey = '';
				nodeAlias = res.domain;
				testCapMode = res.zapReceipts ? 'instant' : 'manual';
				testStatus = 'success';
				verifiedSnapshot = providerFieldsSnapshot();
				testResult = res.zapReceipts
					? `✓ ${res.domain} · accepts ${res.minSats}–${res.maxSats} sats`
					: `✓ ${res.domain} · accepts ${res.minSats}–${res.maxSats} sats · this provider publishes no zap receipts`;
				toast.success(
					'Lightning address verified',
					res.zapReceipts
						? 'Payments auto-confirm the moment they arrive (NIP-57 zap receipts).'
						: 'Sales are confirmed with the “Check payment” button or Mark paid.'
				);
				return;
			}

			// NWC → REAL live wallet handshake (read-only get_info + get_balance —
			// the connection secret stays on this device, so a live test is safe).
			if (lightningProvider === 'nwc') {
				const c = nwcConnect(nwcUrl);
				const info = await nwcGetInfo();
				const alias = info.alias || 'NWC wallet';
				const methods = info.methods ?? [];
				if (!methods.includes('make_invoice'))
					throw new Error(
						'This NWC connection cannot create invoices — re-connect it with receive permission'
					);
				const notif = info.notifications ?? [];
				const balance = await nwcGetBalanceSats().catch(() => null);
				nodePubkey = c.walletPubkey.slice(0, 8) + '…';
				nodeAlias = alias;
				testCapMode = notif.includes('payment_received') ? 'instant' : 'poll';
				const bits = [`✓ ${alias}`];
				if (balance !== null) bits.push(`${balance.toLocaleString()} sats balance`);
				bits.push(
					notif.includes('payment_received')
						? 'payments detected instantly'
						: 'payments detected by status checks'
				);
				testStatus = 'success';
				verifiedSnapshot = providerFieldsSnapshot();
				testResult = bits.join(' · ');
				toast.success(
					'NWC wallet connected',
					notif.includes('payment_received')
						? 'Payments are detected automatically the moment they arrive.'
						: 'Payments are detected via periodic status checks.'
				);
				return;
			}

			// Blink → REAL live GraphQL handshake (key check + BTC wallet discovery).
			if (lightningProvider === 'blink') {
				const res = await fetch('https://api.blink.sv/graphql', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', 'X-Api-Key': blinkApiKey },
					body: JSON.stringify({
						query: 'query { me { username defaultAccount { wallets { id walletCurrency } } } }'
					})
				});
				if (!res.ok) throw new Error(`Blink API HTTP ${res.status} — check the API key`);
				const j = (await res.json()) as {
					data?: {
						me?: {
							username?: string;
							defaultAccount?: { wallets?: { id: string; walletCurrency: string }[] };
						};
					};
					errors?: { message?: string }[];
				};
				const me = j.data?.me;
				if (!me) throw new Error(j.errors?.[0]?.message || 'Blink rejected this API key');
				const btc = (me.defaultAccount?.wallets ?? []).find((w) => w.walletCurrency === 'BTC');
				if (!btc) throw new Error('No BTC wallet found on this Blink account');
				// Auto-discover the wallet id when the field is empty.
				if (!blinkWalletId.trim()) blinkWalletId = btc.id;
				nodePubkey = btc.id.slice(0, 8) + '…';
				nodeAlias = me.username ? `Blink · @${me.username}` : 'Blink wallet';
				testCapMode = 'poll';
				testStatus = 'success';
				verifiedSnapshot = providerFieldsSnapshot();
				testResult = `✓ ${nodeAlias} · BTC wallet found · payments detected by status checks`;
				toast.success('Blink wallet connected', 'Save to apply the auto-discovered wallet id.');
				return;
			}

			// Node providers: config-presence verified. Live node calls run at
			// checkout (a signed invoice request can't be safely mocked here).
			await new Promise((r) => setTimeout(r, 400));
			nodePubkey = '';
			nodeAlias =
				lightningProvider === 'lnd'
					? 'LND (REST)'
					: lightningProvider === 'phoenixd'
						? 'PhoenixD'
						: lightningProvider === 'alby'
							? 'Alby'
							: 'Strike';
			testCapMode = 'manual';
			testStatus = 'success';
			verifiedSnapshot = providerFieldsSnapshot();
			testResult = `✓ Config verified · ${nodeAlias} issues invoices at checkout`;
			toast.success('Config verified', 'Invoices are issued at checkout.');
		} catch (err) {
			testStatus = 'error';
			nodePubkey = '';
			nodeAlias = '';
			testResult = (err as Error)?.message || 'Connection failed';
		}
	}

	/** Chip descriptor for a detection capability. */
	function capChip(mode: 'instant' | 'poll' | 'manual' | 'auto' | 'varies' | null): {
		icon: string;
		label: string;
		cls: string;
	} {
		switch (mode) {
			case 'instant':
			case 'auto':
				return {
					icon: 'lucide:zap',
					label: 'Instant detect',
					cls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
				};
			case 'poll':
				return {
					icon: 'lucide:refresh-cw',
					label: 'Auto-detect',
					cls: 'bg-sky-500/10 text-sky-600 dark:text-sky-400'
				};
			case 'varies':
				return {
					icon: 'lucide:circle-help',
					label: 'Detect: depends on provider',
					cls: 'bg-(--ui-bg-muted) text-(--ui-text-muted)'
				};
			default:
				return {
					icon: 'lucide:hand',
					label: 'Manual confirm',
					cls: 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
				};
		}
	}

	// ── Persistence ─────────────────────────────
	onMount(() => {
		if (!browser) return;
		bitosPay.load();
		try {
			const s = JSON.parse(localStorage.getItem(KEY) ?? '{}');
			if (s.rateSource) rateSource = s.rateSource;
			if (s.manualRate !== undefined) manualRate = s.manualRate;
			if (s.lightningProvider) lightningProvider = s.lightningProvider;
			if (s.lightningAddress) lightningAddress = s.lightningAddress;
			if (s.lndUrl) lndUrl = s.lndUrl;
			if (s.lndMacaroon) lndMacaroon = s.lndMacaroon;
			if (s.phoenixdUrl) phoenixdUrl = s.phoenixdUrl;
			if (s.phoenixdPass) phoenixdPass = s.phoenixdPass;
			if (s.albyApiKey) albyApiKey = s.albyApiKey;
			if (s.nwcUrl) nwcUrl = s.nwcUrl;
			if (s.blinkApiKey) blinkApiKey = s.blinkApiKey;
			if (s.blinkWalletId) blinkWalletId = s.blinkWalletId;
			if (s.strikeApiKey) strikeApiKey = s.strikeApiKey;
			if (s.defaultMemo) defaultMemo = s.defaultMemo;
			if (s.defaultExpiry !== undefined) defaultExpiry = s.defaultExpiry;
			if (s.minAmount !== undefined) minAmount = s.minAmount;
			if (s.maxAmount !== undefined) maxAmount = s.maxAmount;
			if (s.receiptShowSats !== undefined) receiptShowSats = s.receiptShowSats;
			if (s.currency) currency = s.currency;
		} catch {
			/* */
		}

		// Load cached rate
		try {
			const raw = localStorage.getItem('bnos-os:btc-rate');
			if (raw) {
				const { rate } = JSON.parse(raw);
				if (rate && rate > 0) effectiveRate = rate;
			}
		} catch {
			/* */
		}
		saved = snapshot();
		updateCacheAge();

		// Auto-refresh stale rate
		if (rateSource === 'auto' && effectiveRate === 0) {
			refreshRates();
		}
	});

	async function save() {
		if (!browser) return;
		const settings = {
			rateSource,
			manualRate,
			lightningProvider,
			lightningAddress,
			lndUrl,
			lndMacaroon,
			phoenixdUrl,
			phoenixdPass,
			albyApiKey,
			nwcUrl,
			blinkApiKey,
			blinkWalletId,
			strikeApiKey,
			defaultMemo,
			defaultExpiry,
			minAmount,
			maxAmount,
			receiptShowSats,
			currency
		};
		localStorage.setItem(KEY, JSON.stringify(settings));
		saved = snapshot();
		await syncPaymentSettingsToNostr('settings.bitcoin', settings);
		toast.success(t('settings.toastBitcoinSaved'));
	}

	function onPaymentSettingsSync() {
		try {
			const s = JSON.parse(localStorage.getItem(KEY) ?? '{}');
			if (s.rateSource) rateSource = s.rateSource;
			if (s.manualRate !== undefined) manualRate = s.manualRate;
			if (s.lightningProvider !== undefined) lightningProvider = s.lightningProvider;
			if (s.lightningAddress !== undefined) lightningAddress = s.lightningAddress;
			if (s.lndUrl !== undefined) lndUrl = s.lndUrl;
			if (s.lndMacaroon !== undefined) lndMacaroon = s.lndMacaroon;
			if (s.phoenixdUrl !== undefined) phoenixdUrl = s.phoenixdUrl;
			if (s.phoenixdPass !== undefined) phoenixdPass = s.phoenixdPass;
			if (s.albyApiKey !== undefined) albyApiKey = s.albyApiKey;
			if (s.nwcUrl !== undefined) nwcUrl = s.nwcUrl;
			if (s.blinkApiKey !== undefined) blinkApiKey = s.blinkApiKey;
			if (s.blinkWalletId !== undefined) blinkWalletId = s.blinkWalletId;
			if (s.strikeApiKey !== undefined) strikeApiKey = s.strikeApiKey;
			if (s.defaultMemo !== undefined) defaultMemo = s.defaultMemo;
			if (s.defaultExpiry !== undefined) defaultExpiry = s.defaultExpiry;
			if (s.minAmount !== undefined) minAmount = s.minAmount;
			if (s.maxAmount !== undefined) maxAmount = s.maxAmount;
			if (s.receiptShowSats !== undefined) receiptShowSats = s.receiptShowSats;
			if (s.currency !== undefined) currency = s.currency;
		} catch {
			/* keep current form values */
		}
	}

	async function loadFromRelay() {
		await dataSync.manualPaymentSettingsSync();
		if (dataSync.status === 'done') toast.success('Settings loaded from relay');
	}

	onMount(() => {
		if (!browser) return;
		window.addEventListener(PAYMENT_SETTINGS_SYNC_EVENT, onPaymentSettingsSync);
		return () => window.removeEventListener(PAYMENT_SETTINGS_SYNC_EVENT, onPaymentSettingsSync);
	});

	async function resetAll() {
		if (!browser) return;
		if (
			!(await confirm({
				title: t('common.resetBitcoin'),
				message: t('common.bitcoinResetMsg'),
				tone: 'danger',
				icon: 'lucide:rotate-ccw',
				confirmText: t('settings.resetAll')
			}))
		)
			return;
		localStorage.removeItem(KEY);
		rateSource = 'auto';
		manualRate = 0;
		lightningProvider = '';
		lightningAddress = '';
		lndUrl = '';
		lndMacaroon = '';
		phoenixdUrl = '';
		phoenixdPass = '';
		albyApiKey = '';
		nwcUrl = '';
		blinkApiKey = '';
		blinkWalletId = '';
		strikeApiKey = '';
		defaultMemo = 'Payment';
		defaultExpiry = 3600;
		minAmount = 0;
		maxAmount = 0;
		receiptShowSats = false;
		nodePubkey = '';
		nodeAlias = '';
		testStatus = 'idle';
		testResult = '';
		testCapMode = null;
		verifiedSnapshot = '';
		saved = snapshot();
		toast.info('Settings reset');
	}
</script>

<svelte:head><title>{t('settings.bitcoin')} · {t('common.settings')}</title></svelte:head>

<div class="space-y-5">
	<PageHeader
		icon="lucide:bitcoin"
		accent="amber"
		title={t('settings.bitcoin')}
		description={t('settings.bitcoinDesc')}
	>
		{#snippet actions()}
			<Button
				variant="ghost"
				color="neutral"
				size="sm"
				icon="lucide:cloud-download"
				onclick={loadFromRelay}
				disabled={dataSync.status === 'syncing'}>Load from relay</Button
			>
		{/snippet}
	</PageHeader>

	<!-- ═══ Exchange Rate ═══ -->
	<section class="surface-card divide-y divide-(--ui-border-muted)">
		<div class="flex items-center justify-between px-5 py-3">
			<div class="flex items-center gap-2">
				<Icon name="lucide:trending-up" class="size-4 text-primary-500" />
				<h2 class="font-display text-[14px] font-semibold">{t('settings.exchangeRate')}</h2>
			</div>
			<div class="flex items-center gap-2">
				{#if cacheAgeLabel}
					<span class="text-[10px] text-(--ui-text-dimmed)">{cacheAgeLabel}</span>
				{/if}
				<Button
					variant="ghost"
					size="icon-sm"
					icon="lucide:refresh-cw"
					onclick={() => refreshRates()}
					disabled={rateLoading}
				/>
			</div>
		</div>

		<!-- Current rate display -->
		<div class="px-5 py-4">
			<div class="flex items-center justify-between rounded-xl bg-(--ui-bg-muted) p-4">
				<div>
					<p class="text-[10px] font-bold text-(--ui-text-dimmed) uppercase">BTC/USD</p>
					<p class="font-display text-lg font-black">
						${(effectiveDisplay || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}
					</p>
				</div>
				<div class="text-right">
					<p class="text-[10px] font-bold text-(--ui-text-dimmed) uppercase">
						{t('common.source')}
					</p>
					<p
						class="text-[13px] font-bold {rateSource === 'auto'
							? 'text-emerald-500'
							: 'text-amber-500'}"
					>
						{rateSource === 'auto' ? 'Auto' : 'Manual'}
					</p>
				</div>
			</div>

			{#if rateError}
				<div class="mt-3 rounded-xl bg-(--tone-error-bg) p-3 text-[12px] text-(--tone-error-text)">
					{rateError}
				</div>
			{/if}
		</div>

		<!-- Rate source selector -->
		<div class="px-5 py-4">
			<div class="mb-2 block text-[11px] font-bold tracking-wider text-(--ui-text-muted) uppercase">
				{t('settings.rateSource')}
			</div>
			<div class="grid grid-cols-2 gap-2">
				<button
					type="button"
					class="inline-flex items-center justify-center gap-1.5 rounded-xl border px-4 py-2.5 text-[13px] font-semibold transition-all {rateSource ===
					'auto'
						? 'border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
						: 'border-(--ui-border) text-(--ui-text-muted) hover:bg-(--ui-bg-accented)'}"
					onclick={() => (rateSource = 'auto')}
				>
					<Icon name="lucide:cloud-download" class="size-4" />
					Auto
				</button>
				<button
					type="button"
					class="inline-flex items-center justify-center gap-1.5 rounded-xl border px-4 py-2.5 text-[13px] font-semibold transition-all {rateSource ===
					'manual'
						? 'border-amber-500 bg-amber-500/10 text-amber-600 dark:text-amber-400'
						: 'border-(--ui-border) text-(--ui-text-muted) hover:bg-(--ui-bg-accented)'}"
					onclick={() => (rateSource = 'manual')}
				>
					<Icon name="lucide:pencil" class="size-4" />
					Manual
				</button>
			</div>

			{#if rateSource === 'manual'}
				<div class="mt-3">
					<label
						for="bitcoin-manual-rate"
						class="mb-1.5 block text-[11px] font-bold tracking-wider text-(--ui-text-muted) uppercase"
						>{t('settings.manualRate')}</label
					>
					<Input
						id="bitcoin-manual-rate"
						bind:value={manualRate}
						type="number"
						placeholder="100000"
						class="w-full"
					/>
					<p class="mt-1 text-[10px] text-(--ui-text-dimmed)">
						{t('settings.manualRateDesc')}
					</p>
				</div>
			{/if}
		</div>
	</section>

	<!-- ═══ Lightning Backend ═══ -->
	<section class="surface-card divide-y divide-(--ui-border-muted)">
		<div class="flex items-center justify-between px-5 py-3">
			<div class="flex items-center gap-2">
				<Icon name="lucide:zap" class="size-4 text-amber-500" />
				<h2 class="font-display text-[14px] font-semibold">{t('settings.lightningBackend')}</h2>
			</div>
			{#if connPill === 'verified'}
				<span
					class="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-400"
				>
					<Icon name="lucide:badge-check" class="size-3" />
					Verified
				</span>
			{:else if connPill === 'testing'}
				<span
					class="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-600 dark:text-amber-400"
				>
					<Icon name="lucide:loader-circle" class="size-3 animate-spin" />
					Testing…
				</span>
			{:else if connPill === 'error'}
				<span
					class="inline-flex items-center gap-1 rounded-full bg-(--tone-error-bg) px-2 py-0.5 text-[10px] font-bold text-(--tone-error-text)"
				>
					<span class="size-1.5 rounded-full bg-(--tone-error-text)"></span>
					Error
				</span>
			{:else if connPill === 'unverified'}
				<span
					class="inline-flex items-center gap-1 rounded-full bg-(--ui-bg-muted) px-2 py-0.5 text-[10px] font-bold text-(--ui-text-muted)"
				>
					<span class="size-1.5 rounded-full bg-(--ui-text-dimmed)"></span>
					Not verified
				</span>
			{/if}
		</div>

		<!-- Provider selector -->
		<div class="px-5 py-4">
			<div class="mb-2 block text-[11px] font-bold tracking-wider text-(--ui-text-muted) uppercase">
				{t('settings.selectProvider')}
			</div>
			<div
				class="grid gap-2 sm:grid-cols-2"
				role="radiogroup"
				aria-label={t('settings.selectProvider')}
			>
				{#each providerOptions as opt (opt.id)}
					{@const chip = capChip(
						opt.detect === 'varies' && connectionVerified && lightningProvider === 'lnaddress'
							? (testCapMode ?? 'varies')
							: opt.detect
					)}
					<button
						type="button"
						role="radio"
						aria-checked={lightningProvider === opt.id}
						class="rounded-xl border p-3 text-left transition-all {lightningProvider === opt.id
							? 'border-amber-500 bg-amber-500/10'
							: 'border-(--ui-border) hover:bg-(--ui-bg-accented)'}"
						onclick={() => (lightningProvider = opt.id)}
					>
						<div class="flex items-start gap-2.5">
							<span
								class="grid size-8 shrink-0 place-items-center rounded-lg {lightningProvider ===
								opt.id
									? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
									: 'bg-(--ui-bg-muted) text-(--ui-text-muted)'}"
							>
								<Icon name={opt.icon} class="size-4" />
							</span>
							<div class="min-w-0 flex-1">
								<div class="flex items-center gap-1.5">
									<span class="truncate text-[12.5px] font-semibold">{opt.label}</span>
									{#if opt.id === 'lnaddress'}
										<span
											class="shrink-0 rounded-full bg-amber-500/15 px-1.5 py-px text-[9px] font-bold text-amber-700 dark:text-amber-300"
											>Recommended</span
										>
									{/if}
									{#if lightningProvider === opt.id}
										<Icon
											name="lucide:circle-check-big"
											class="ml-auto size-3.5 shrink-0 text-amber-500"
										/>
									{/if}
								</div>
								<p class="mt-0.5 truncate text-[10.5px] text-(--ui-text-dimmed)">{opt.desc}</p>
								<span
									class="mt-1.5 inline-flex items-center gap-1 rounded-full px-1.5 py-px text-[9.5px] font-semibold {chip.cls}"
								>
									<Icon name={chip.icon} class="size-2.5" />{chip.label}
								</span>
							</div>
						</div>
					</button>
				{/each}
				<!-- None option -->
				<button
					type="button"
					role="radio"
					aria-checked={!lightningProvider}
					class="rounded-xl border px-4 py-3 text-left transition-all {!lightningProvider
						? 'border-(--ui-border) bg-(--ui-bg-muted)'
						: 'border-(--ui-border) hover:bg-(--ui-bg-accented)'}"
					onclick={() => (lightningProvider = '')}
				>
					<span class="text-[12.5px] font-semibold text-(--ui-text-muted)">{t('common.none')}</span>
					<p class="mt-0.5 text-[10.5px] text-(--ui-text-dimmed)">Cash-only checkout</p>
				</button>
			</div>
		</div>

		<!-- Provider-specific config -->
		{#if lightningProvider === 'lnd'}
			<div class="space-y-3 px-5 py-4">
				<div>
					<label
						for="bitcoin-lnd-url"
						class="mb-1.5 block text-[11px] font-bold tracking-wider text-(--ui-text-muted) uppercase"
						>{t('settings.lndRestUrl')}</label
					>
					<Input
						id="bitcoin-lnd-url"
						bind:value={lndUrl}
						placeholder="https://127.0.0.1:8080"
						class="w-full"
					/>
					<p class="mt-1 text-[10px] text-(--ui-text-dimmed)">REST endpoint of your LND node</p>
				</div>
				<div>
					<label
						for="bitcoin-macaroon"
						class="mb-1.5 block text-[11px] font-bold tracking-wider text-(--ui-text-muted) uppercase"
						>{t('settings.macaroonHex')}</label
					>
					<Input
						id="bitcoin-macaroon"
						bind:value={lndMacaroon}
						type="password"
						placeholder="020105…"
						class="w-full"
					/>
					<p class="mt-1 text-[10px] text-(--ui-text-dimmed)">Invoice macaroon in hex format</p>
				</div>
			</div>
		{:else if lightningProvider === 'phoenixd'}
			<div class="space-y-3 px-5 py-4">
				<div>
					<label
						for="bitcoin-phoenixd-url"
						class="mb-1.5 block text-[11px] font-bold tracking-wider text-(--ui-text-muted) uppercase"
						>{t('settings.phoenixdUrl')}</label
					>
					<Input
						id="bitcoin-phoenixd-url"
						bind:value={phoenixdUrl}
						placeholder="http://127.0.0.1:9740"
						class="w-full"
					/>
					<p class="mt-1 text-[10px] text-(--ui-text-dimmed)">Phoenix daemon API endpoint</p>
				</div>
				<div>
					<label
						for="bitcoin-phoenixd-pass"
						class="mb-1.5 block text-[11px] font-bold tracking-wider text-(--ui-text-muted) uppercase"
						>{t('common.password', undefined)}</label
					>
					<Input
						id="bitcoin-phoenixd-pass"
						bind:value={phoenixdPass}
						type="password"
						placeholder="••••••••"
						class="w-full"
					/>
					<p class="mt-1 text-[10px] text-(--ui-text-dimmed)">Phoenix daemon HTTP password</p>
				</div>
			</div>
		{:else if lightningProvider === 'alby'}
			<div class="px-5 py-4">
				<label
					for="bitcoin-alby-key"
					class="mb-1.5 block text-[11px] font-bold tracking-wider text-(--ui-text-muted) uppercase"
					>{t('settings.albyApiKey')}</label
				>
				<Input
					id="bitcoin-alby-key"
					bind:value={albyApiKey}
					type="password"
					placeholder="alby-api-key"
					class="w-full"
				/>
				<p class="mt-1 text-[10px] text-(--ui-text-dimmed)">Get your API key from getalby.com</p>
			</div>
		{:else if lightningProvider === 'nwc'}
			<div class="px-5 py-4">
				<label
					for="bitcoin-nwc-url"
					class="mb-1.5 block text-[11px] font-bold tracking-wider text-(--ui-text-muted) uppercase"
					>{t('settings.nwcRelayUrl')}</label
				>
				<Input
					id="bitcoin-nwc-url"
					bind:value={nwcUrl}
					placeholder="nostr+walletconnect://…"
					class="w-full"
				/>
				<p class="mt-1 text-[10px] text-(--ui-text-dimmed)">
					Nostr Wallet Connect string from your wallet — paid invoices are detected automatically
					(NIP-47 push + polling)
				</p>
			</div>
		{:else if lightningProvider === 'lnaddress'}
			<div class="space-y-3 px-5 py-4">
				<div>
					<label
						for="bitcoin-lightning-address"
						class="mb-1.5 block text-[11px] font-bold tracking-wider text-(--ui-text-muted) uppercase"
						>{t('settings.lightningAddressHeading')}</label
					>
					<Input
						id="bitcoin-lightning-address"
						bind:value={lightningAddress}
						placeholder="store@bitdigo.com"
						class="w-full"
					/>
					<p class="mt-1 text-[10px] text-(--ui-text-dimmed)">
						Get one free at
						<a
							href="https://getalby.com"
							target="_blank"
							rel="noopener"
							class="font-semibold text-primary-600 hover:underline dark:text-primary-400"
							>getalby.com</a
						>, walletofsatoshi.com, or use your own node's address. At checkout the POS fetches a
						real amount-locked BOLT11 invoice via LNURL-pay.
					</p>
				</div>
				{#if lightningAddress && (lightningAddress.includes('@') || lightningAddress
							.toLowerCase()
							.startsWith('lnurl'))}
					<div
						class="rounded-lg bg-amber-500/5 p-2.5 text-[10.5px] text-amber-700 dark:text-amber-300"
					>
						<Icon name="lucide:shield-check" class="-mt-0.5 mr-1 inline size-3" />Single source of
						truth — this address also powers the POS Lightning checkout & Pay QR preview.
					</div>
				{/if}
			</div>
		{:else if lightningProvider === 'blink'}
			<div class="space-y-3 px-5 py-4">
				<div>
					<label
						for="bitcoin-blink-key"
						class="mb-1.5 block text-[11px] font-bold tracking-wider text-(--ui-text-muted) uppercase"
						>{t('settings.blinkApiKey')}</label
					>
					<Input
						id="bitcoin-blink-key"
						bind:value={blinkApiKey}
						type="password"
						placeholder="blink-api-key"
						class="w-full"
					/>
					<p class="mt-1 text-[10px] text-(--ui-text-dimmed)">
						Blink (Galoy) API access token — “Test connection” checks it live and can auto-fill the
						wallet id below
					</p>
				</div>
				<div>
					<label
						for="bitcoin-wallet-id"
						class="mb-1.5 block text-[11px] font-bold tracking-wider text-(--ui-text-muted) uppercase"
						>{t('settings.walletId')}</label
					>
					<Input
						id="bitcoin-wallet-id"
						bind:value={blinkWalletId}
						placeholder={t('settings.autoDiscover')}
						class="w-full"
					/>
					<p class="mt-1 text-[10px] text-(--ui-text-dimmed)">
						BTC wallet ID for invoice generation
					</p>
				</div>
			</div>
		{:else if lightningProvider === 'bitos-pay-live'}
			<div class="space-y-3 px-5 py-4">
				{#if bitosPay.liveConnection}
					<div class="rounded-xl border border-red-500/30 bg-red-500/5 p-3 text-[12px]">
						<div class="flex items-center gap-2">
							<span
								class="rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-bold text-red-600 dark:text-red-400"
							>
								LIVE · SELF-HOSTED
							</span>
							<p class="font-semibold text-(--ui-text)">{bitosPay.liveConnection.merchantName}</p>
						</div>
						<p class="mt-1 font-mono text-[11px] text-(--ui-text-muted)">
							{bitosPay.liveConnection.merchantId} · {bitosPay.liveConnection.baseUrl}
						</p>
					</div>
					<p class="text-[11px] text-(--ui-text-dimmed)">
						POS Lightning sales will create LIVE payment intents on this workspace's self-hosted
						BitOS Pay.
					</p>
				{:else if bitosPay.liveStatus?.configured && bitosPay.liveStatus.merchant}
					<div class="rounded-xl border border-red-500/30 bg-red-500/5 p-3 text-[12px]">
						<div class="flex items-center gap-2">
							<span
								class="rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-bold text-red-600 dark:text-red-400"
							>
								LIVE · SERVER PROXY
							</span>
							<p class="font-semibold text-(--ui-text)">{bitosPay.liveStatus.merchant.name}</p>
						</div>
						<p class="mt-1 font-mono text-[11px] text-(--ui-text-muted)">
							{bitosPay.liveStatus.merchant.id} · {bitosPay.liveStatus.keyPrefix}
						</p>
					</div>
					<p class="text-[11px] text-(--ui-text-dimmed)">
						Real Lightning payments run through the BNOS server proxy; bp_live_ never reaches the
						browser.
					</p>
				{:else}
					<p class="text-[12px] text-(--tone-warning-text)">
						Connect your self-hosted Live BitOS Pay in Settings → BitOS Pay (Live tab) first.
					</p>
				{/if}
				<div>
					<Button size="sm" icon="lucide:settings" href={resolve('/settings/bitos-pay')}>
						{t('settings.bitosPay')}
					</Button>
				</div>
			</div>
		{:else if lightningProvider === 'bitos-pay'}
			<div class="space-y-3 px-5 py-4">
				{#if bitosPay.connection?.apiKey}
					<div class="rounded-xl bg-(--ui-bg-muted) p-3 text-[12px]">
						<p class="font-semibold text-(--ui-text)">{bitosPay.connection.workspaceName}</p>
						<p class="mt-0.5 font-mono text-[11px] text-(--ui-text-muted)">
							{bitosPay.connection.merchantId} · {bitosPay.connection.baseUrl}
						</p>
					</div>
					<p class="text-[11px] text-(--ui-text-dimmed)">
						POS Lightning sales will create BitOS Pay sandbox payment intents and auto-confirm when
						settled.
					</p>
				{:else}
					<p class="text-[12px] text-(--tone-warning-text)">
						Connect this workspace and store a sandbox API key in Settings → BitOS Pay first.
					</p>
				{/if}
				<div>
					<Button size="sm" icon="lucide:settings" href={resolve('/settings/bitos-pay')}>
						{t('settings.bitosPay')}
					</Button>
				</div>
			</div>
		{:else if lightningProvider === 'strike'}
			<div class="px-5 py-4">
				<label
					for="bitcoin-strike-key"
					class="mb-1.5 block text-[11px] font-bold tracking-wider text-(--ui-text-muted) uppercase"
					>{t('settings.strikeApiKey')}</label
				>
				<Input
					id="bitcoin-strike-key"
					bind:value={strikeApiKey}
					type="password"
					placeholder="strike-api-key"
					class="w-full"
				/>
				<p class="mt-1 text-[10px] text-(--ui-text-dimmed)">Strike API key for BTC payments</p>
			</div>
		{/if}

		<!-- Unified connection test: one button + inline status for every provider -->
		{#if lightningProvider}
			<div class="space-y-2.5 px-5 py-4">
				<div class="flex flex-wrap items-center justify-between gap-2">
					<div class="flex min-w-0 flex-wrap items-center gap-1.5">
						{#if connPill === 'verified'}
							{@const chip = capChip(testCapMode)}
							<Icon name="lucide:badge-check" class="size-4 shrink-0 text-emerald-500" />
							<span class="text-[12px] font-semibold text-emerald-600 dark:text-emerald-400"
								>Connected</span
							>
							{#if testCapMode}
								<span
									class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold {chip.cls}"
								>
									<Icon name={chip.icon} class="size-2.5" />{chip.label}
								</span>
							{/if}
						{:else if connPill === 'unverified'}
							<Icon name="lucide:circle-dashed" class="size-4 shrink-0 text-(--ui-text-dimmed)" />
							<span class="text-[12px] font-semibold text-(--ui-text-muted)">Not verified yet</span>
						{:else if connPill === 'error'}
							<Icon name="lucide:circle-x" class="size-4 shrink-0 text-(--tone-error-text)" />
							<span class="text-[12px] font-semibold text-(--tone-error-text)">Test failed</span>
						{/if}
					</div>
					<Button
						color="primary"
						variant="subtle"
						size="sm"
						icon={testStatus === 'loading' ? 'lucide:loader-circle' : 'lucide:plug'}
						onclick={testConnection}
						disabled={testStatus === 'loading'}
					>
						{testStatus === 'loading'
							? 'Testing…'
							: connectionVerified
								? 'Test again'
								: 'Test connection'}
					</Button>
				</div>
				{#if testResult}
					<div
						class="rounded-lg p-2.5 text-[12px] font-medium {connectionVerified
							? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
							: testStatus === 'error'
								? 'bg-(--tone-error-bg) text-(--tone-error-text)'
								: 'bg-(--ui-bg-muted) text-(--ui-text-muted)'}"
					>
						{testResult}
					</div>
				{:else if connPill === 'unverified'}
					<p class="text-[10.5px] text-(--ui-text-dimmed)">
						{#if lightningProvider === 'lnaddress'}
							Runs a live LNURL-pay resolution and reports whether payments auto-detect.
						{:else if lightningProvider === 'nwc'}
							Opens a live NIP-47 handshake (read-only) and reports the detection mode.
						{:else if lightningProvider === 'bitos-pay-live'}
							Verifies the server-side BITOS_PAY_LIVE_API_KEY via /api/bitos-pay/status.
						{:else if lightningProvider === 'bitos-pay'}
							Checks your saved sandbox API key against BitOS Pay (/v1/merchants/me).
						{:else if lightningProvider === 'blink'}
							Checks the API key against Blink and auto-discovers your BTC wallet id.
						{:else}
							Verifies the config fields. Live invoice calls run at checkout.
						{/if}
					</p>
				{/if}
			</div>
		{/if}

		<!-- Node info -->
		{#if connectionVerified && nodePubkey}
			<div class="px-5 py-4">
				<div class="space-y-1.5 rounded-xl bg-(--ui-bg-muted) p-3">
					<div class="flex items-center justify-between gap-2">
						<span class="text-[10px] font-bold text-(--ui-text-dimmed) uppercase">Pubkey</span>
						<span class="max-w-[16rem] truncate font-mono text-[11px] text-(--ui-text-muted)"
							>{nodePubkey}</span
						>
					</div>
					{#if nodeAlias}
						<div class="flex items-center justify-between gap-2">
							<span class="text-[10px] font-bold text-(--ui-text-dimmed) uppercase">Alias</span>
							<span class="text-[12px] font-semibold text-(--ui-text)">{nodeAlias}</span>
						</div>
					{/if}
				</div>
			</div>
		{/if}
	</section>

	<!-- ═══ Lightning Receive QR ═══ -->
	{#if lightningAddress}
		<section class="surface-card divide-y divide-(--ui-border-muted)">
			<div class="flex items-center gap-2 px-5 py-3">
				<Icon name="lucide:qr-code" class="size-4 text-amber-500" />
				<h2 class="font-display text-[14px] font-semibold">{t('settings.lightningReceiveQr')}</h2>
			</div>
			<div class="flex flex-col items-center gap-3 px-5 py-6 sm:flex-row sm:items-start sm:gap-6">
				<div class="rounded-2xl border border-(--ui-border) bg-white p-3 shadow-sm">
					<QrCode value={`lightning:${lightningAddress}`} size={176} badge="lightning" />
				</div>
				<div class="flex-1">
					<p class="text-[13px] font-bold text-amber-600 dark:text-amber-400">
						lightning:{lightningAddress}
					</p>
					<p class="mt-1 text-[12px] text-(--ui-text-muted)">
						A static QR customers can scan with any Lightning wallet. For amount-locked invoices at
						checkout, this address is reused by the POS “Show QR” flow.
					</p>
					<a
						href={resolve('/settings/pay-qr')}
						class="mt-3 inline-flex items-center gap-1 text-[11.5px] font-semibold text-primary-600 hover:underline dark:text-primary-400"
					>
						<Icon name="lucide:arrow-right" class="size-3.5" />Manage Pay QR
					</a>
				</div>
			</div>
		</section>
	{/if}

	<!-- ═══ Payment Settings ═══ -->
	<section class="surface-card divide-y divide-(--ui-border-muted)">
		<div class="flex items-center gap-2 px-5 py-3">
			<Icon name="lucide:settings-2" class="size-4 text-primary-500" />
			<h2 class="font-display text-[14px] font-semibold">{t('settings.paymentSettings')}</h2>
		</div>
		<div class="grid grid-cols-1 gap-4 px-5 py-4 sm:grid-cols-2">
			<label class="block">
				<span class="mb-1.5 block text-[12px] font-semibold text-(--ui-text-muted)"
					>{t('settings.defaultMemo')}</span
				>
				<Input bind:value={defaultMemo} placeholder={t('pos.payment')} class="w-full" />
				<span class="mt-1 block text-[10px] leading-snug text-(--ui-text-dimmed)">
					{t('settings.defaultMemoDesc')}
				</span>
			</label>
			<label class="block">
				<span class="mb-1.5 block text-[12px] font-semibold text-(--ui-text-muted)"
					>{t('settings.defaultExpiry')}</span
				>
				<Input bind:value={defaultExpiry} type="number" placeholder="3600" class="w-full" />
			</label>
			<label class="block">
				<span class="mb-1.5 block text-[12px] font-semibold text-(--ui-text-muted)"
					>{t('settings.minAmount', { currency })}</span
				>
				<Input
					bind:value={minAmount}
					type="number"
					placeholder={t('settings.noLimit')}
					class="w-full"
				/>
			</label>
			<label class="block">
				<span class="mb-1.5 block text-[12px] font-semibold text-(--ui-text-muted)"
					>{t('settings.maxAmount', { currency })}</span
				>
				<Input
					bind:value={maxAmount}
					type="number"
					placeholder={t('settings.noLimit')}
					class="w-full"
				/>
			</label>
		</div>
	</section>

	<!-- ═══ Receipt ═══ -->
	<section class="surface-card divide-y divide-(--ui-border-muted)">
		<div class="flex items-center gap-2 px-5 py-3">
			<Icon name="lucide:receipt" class="size-4 text-primary-500" />
			<h2 class="font-display text-[14px] font-semibold">{t('settings.receipt')}</h2>
		</div>
		<div class="flex items-center justify-between gap-4 px-5 py-4">
			<div>
				<div class="text-[13px] font-semibold">{t('settings.showSatsOnReceipt')}</div>
				<p class="text-[11px] text-(--ui-text-dimmed)">
					{t('settings.showSatsOnReceiptDesc')}
				</p>
			</div>
			<Switch bind:checked={receiptShowSats} label={t('settings.showSatsOnReceipt')} />
		</div>
	</section>

	<!-- ═══ Conversion Preview ═══ -->
	<section class="surface-card divide-y divide-(--ui-border-muted)">
		<div class="flex items-center gap-2 px-5 py-3">
			<Icon name="lucide:calculator" class="size-4 text-primary-500" />
			<h2 class="font-display text-[14px] font-semibold">{t('settings.conversionPreview')}</h2>
		</div>
		<div class="px-5 py-4">
			<div class="flex items-end gap-3">
				<div class="flex-1">
					<label
						for="bitcoin-preview-amount"
						class="mb-1.5 block text-[11px] font-bold tracking-wider text-(--ui-text-muted) uppercase"
					>
						Amount ({currency})
					</label>
					<Input
						id="bitcoin-preview-amount"
						bind:value={previewAmount}
						type="number"
						class="w-full"
					/>
				</div>
				<div class="flex items-center pb-2.5">
					<Icon name="lucide:arrow-right" class="size-4 text-(--ui-text-dimmed)" />
				</div>
				<div class="flex-1">
					<div
						class="mb-1.5 block text-[11px] font-bold tracking-wider text-(--ui-text-muted) uppercase"
					>
						{t('settings.satoshis')}
					</div>
					<div
						class="flex h-9.5 items-center rounded-lg border border-amber-500/20 bg-amber-500/10 px-3"
					>
						<span class="text-[13px] font-black text-amber-600 dark:text-amber-400">
							{formatSat(previewSats)}
						</span>
					</div>
				</div>
			</div>
		</div>
	</section>

	<!-- ═══ Danger Zone ═══ -->
	<section class="surface-card danger-surface divide-y divide-(--ui-border-muted)">
		<div class="flex items-center gap-2 px-5 py-3">
			<Icon name="lucide:triangle-alert" class="size-4 text-(--tone-error-text)" />
			<h2 class="font-display text-[14px] font-semibold text-(--tone-error-text)">
				{t('settings.dangerZone')}
			</h2>
		</div>
		<div class="flex items-center justify-between gap-4 px-5 py-4">
			<div>
				<div class="text-[13px] font-semibold">{t('settings.resetBitcoinSettings')}</div>
				<p class="text-[11px] text-(--ui-text-dimmed)">
					{t('settings.resetBitcoinSettingsDesc')}
				</p>
			</div>
			<Button color="error" variant="subtle" size="sm" icon="lucide:rotate-ccw" onclick={resetAll}
				>Reset</Button
			>
		</div>
	</section>

	<SaveBar visible={dirty} onsave={save} ondiscard={discardChanges} />
</div>
