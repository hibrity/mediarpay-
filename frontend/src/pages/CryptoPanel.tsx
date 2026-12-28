import { useEffect, useState, type FormEvent } from 'react';
import { supabase } from '../lib/supabase';

type CryptoWallet = {
  id: string;
  asset: string;
  network: string;
  address: string;
  active: boolean;
};

type CryptoCharge = {
  id: string;
  provider: string;
  external_charge_id: string | null;
  asset: string;
  network: string;
  crypto_amount: string;
  status: string;
  created_at: string;
};

export default function CryptoPanel() {
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [mode, setMode] = useState<'direct' | 'dedicated'>('direct');
  const [engine, setEngine] = useState<'btcpay' | 'bitcart'>('btcpay');
  const [engineUrl, setEngineUrl] = useState('');
  const [storeId, setStoreId] = useState('');
  const [engineApiKey, setEngineApiKey] = useState('');
  const [wallets, setWallets] = useState<CryptoWallet[]>([]);
  const [charges, setCharges] = useState<CryptoCharge[]>([]);
  const [asset, setAsset] = useState('USDT-TRC20');
  const [network, setNetwork] = useState('TRON');
  const [address, setAddress] = useState('');
  const [amountBrl, setAmountBrl] = useState('100');
  const [chargeLink, setChargeLink] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function loadData() {
    setLoading(true);
    const { data: tenant, error: tenantError } = await supabase
      .from('tenants')
      .select('id,crypto_mode,crypto_webhook_url')
      .single();
    if (tenantError || !tenant) {
      setError(tenantError?.message ?? 'Tenant não encontrado.');
      setLoading(false);
      return;
    }
    setTenantId(tenant.id);
    setMode((tenant.crypto_mode as 'direct' | 'dedicated') ?? 'direct');
    setWebhookUrl(tenant.crypto_webhook_url ?? '');
    const [walletResult, chargeResult] = await Promise.all([
      supabase.from('crypto_wallets').select('*').order('created_at', { ascending: false }),
      supabase.from('crypto_charges').select('*').order('created_at', { ascending: false }).limit(10),
    ]);
    if (walletResult.error || chargeResult.error) {
      setError(walletResult.error?.message ?? chargeResult.error?.message ?? 'Erro ao carregar dados Cripto.');
    }
    setWallets((walletResult.data ?? []) as CryptoWallet[]);
    setCharges((chargeResult.data ?? []) as CryptoCharge[]);
    setLoading(false);
  }

  useEffect(() => {
    void loadData();
  }, []);

  async function handleSaveMode(event: FormEvent) {
    event.preventDefault();
    if (!tenantId) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      if (mode === 'dedicated') {
        if (!engineUrl || !storeId || !engineApiKey) {
          throw new Error('URL, Store ID e API Key do motor são obrigatórios.');
        }
        const { data: vaultSecretId, error: rpcError } = await supabase.rpc('create_tenant_gateway_secret', {
          p_provider: engine,
          p_secret: engineApiKey,
        });
        if (rpcError) throw rpcError;
        const { error: gatewayError } = await supabase.from('tenant_gateways').upsert({
          tenant_id: tenantId,
          provider: engine,
          role: 'primary',
          vault_secret_id: vaultSecretId as string,
          config: { engine_url: engineUrl, store_id: storeId },
          active: true,
        }, { onConflict: 'tenant_id,provider,role' });
        if (gatewayError) throw gatewayError;
      }
      const { error: tenantError } = await supabase
        .from('tenants')
        .update({ crypto_mode: mode, crypto_webhook_url: webhookUrl || null })
        .eq('id', tenantId);
      if (tenantError) throw tenantError;
      setMessage(`Modo ${mode === 'direct' ? 'Direto' : 'Motor Dedicado'} salvo.`);
      await loadData();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha ao salvar modo Cripto.');
    } finally {
      setSaving(false);
    }
  }

  async function handleAddWallet(event: FormEvent) {
    event.preventDefault();
    if (!tenantId) return;
    setSaving(true);
    setError(null);
    try {
      const { error: insertError } = await supabase.from('crypto_wallets').insert({
        tenant_id: tenantId,
        asset,
        network,
        address,
        label: address.slice(0, 12),
        active: true,
      });
      if (insertError) throw insertError;
      setAddress('');
      setMessage('Carteira Cripto cadastrada.');
      await loadData();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha ao cadastrar carteira.');
    } finally {
      setSaving(false);
    }
  }

  async function handleGenerateCharge(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const { data, error: functionError } = await supabase.functions.invoke('crypto-create-charge', {
        body: mode === 'direct'
          ? { asset, network, amount_brl: Number(amountBrl) }
          : { amount_brl: Number(amountBrl) },
      });
      if (functionError) throw functionError;
      const result = data as { checkoutUrl?: string };
      setChargeLink(result.checkoutUrl ?? '');
      setMessage('Cobrança Cripto criada.');
      await loadData();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha ao criar cobrança.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRotateApiKey() {
    setSaving(true);
    setError(null);
    try {
      const { data, error: rpcError } = await supabase.rpc('rotate_crypto_api_key');
      if (rpcError) throw rpcError;
      const result = data as { api_key: string; webhook_secret: string };
      setApiKey(result.api_key);
      setWebhookSecret(result.webhook_secret);
      setMessage('API Key e webhook secret gerados. Copie e guarde agora.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha ao gerar API Key.');
    } finally {
      setSaving(false);
    }
  }

  const functionsUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/crypto-create-charge`;

  if (loading) {
    return <div className="rounded-2xl bg-slate-900 p-6 text-slate-400">Carregando módulo Cripto...</div>;
  }

  return (
    <section className="space-y-6">
      <div className="rounded-2xl bg-slate-900 p-6">
        <h2 className="text-lg font-semibold">Módulo Cripto (Plug & Play)</h2>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <button onClick={() => setMode('direct')} className={`rounded-xl p-4 text-left ${mode === 'direct' ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-300'}`}>
            <strong>Modo Direto</strong>
            <p className="mt-1 text-xs">Non-Custodial On-Chain com endereços públicos de carteira.</p>
          </button>
          <button onClick={() => setMode('dedicated')} className={`rounded-xl p-4 text-left ${mode === 'dedicated' ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-300'}`}>
            <strong>Motor Dedicado</strong>
            <p className="mt-1 text-xs">BTCPay Server ou Bitcart com Greenfield API e Lightning.</p>
          </button>
        </div>
      </div>

      {error && <p className="rounded-lg bg-red-950 p-3 text-sm text-red-300">{error}</p>}
      {message && <p className="rounded-lg bg-emerald-950 p-3 text-sm text-emerald-300">{message}</p>}

      <form onSubmit={handleSaveMode} className="rounded-2xl bg-slate-900 p-6">
        <h3 className="font-semibold">Configuração do modo</h3>
        {mode === 'direct' ? (
          <p className="mt-2 text-sm text-slate-400">Cadastre seus endereços públicos abaixo. O worker do Supabase validará as confirmações on-chain ou callbacks.</p>
        ) : (
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <label className="text-sm text-slate-300">Motor
              <select value={engine} onChange={(event) => setEngine(event.target.value as 'btcpay' | 'bitcart')} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white">
                <option value="btcpay">BTCPay Server</option>
                <option value="bitcart">Bitcart</option>
              </select>
            </label>
            <label className="text-sm text-slate-300">Store ID<input value={storeId} onChange={(event) => setStoreId(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white" /></label>
            <label className="text-sm text-slate-300">URL da instância<input value={engineUrl} onChange={(event) => setEngineUrl(event.target.value)} placeholder="https://btcpay.exemplo.com" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white" /></label>
            <label className="text-sm text-slate-300">API Key do motor<input type="password" value={engineApiKey} onChange={(event) => setEngineApiKey(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white" /></label>
          </div>
        )}
        <label className="mt-4 block text-sm text-slate-300">URL do webhook da loja<input value={webhookUrl} onChange={(event) => setWebhookUrl(event.target.value)} placeholder="https://sua-loja.exemplo.com/webhooks/mediarpay" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white" /></label>
        <button type="submit" disabled={saving} className="mt-4 rounded-lg bg-emerald-500 px-4 py-2 font-semibold text-slate-950 disabled:opacity-50">Salvar configuração</button>
      </form>

      {mode === 'direct' && (
        <div className="grid gap-6 md:grid-cols-2">
          <form onSubmit={handleAddWallet} className="rounded-2xl bg-slate-900 p-6">
            <h3 className="font-semibold">Cadastrar carteira pública</h3>
            <div className="mt-4 grid gap-4">
              <label className="text-sm text-slate-300">Ativo
                <select value={asset} onChange={(event) => setAsset(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white">
                  <option value="USDT-TRC20">USDT TRC-20</option>
                  <option value="USDT-Polygon">USDT Polygon</option>
                  <option value="USDC">USDC</option>
                  <option value="BTC">Bitcoin</option>
                </select>
              </label>
              <label className="text-sm text-slate-300">Rede<input value={network} onChange={(event) => setNetwork(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white" /></label>
              <label className="text-sm text-slate-300">Endereço público<input value={address} onChange={(event) => setAddress(event.target.value)} required className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white" /></label>
              <button type="submit" disabled={saving} className="rounded-lg bg-emerald-500 px-4 py-2 font-semibold text-slate-950 disabled:opacity-50">Adicionar carteira</button>
            </div>
          </form>
          <div className="rounded-2xl bg-slate-900 p-6">
            <h3 className="font-semibold">Carteiras cadastradas</h3>
            <ul className="mt-4 space-y-3 text-sm">
              {wallets.map((wallet) => (
                <li key={wallet.id} className="border-b border-slate-800 pb-3">
                  <strong>{wallet.asset} · {wallet.network}</strong>
                  <code className="mt-1 block break-all text-xs text-slate-400">{wallet.address}</code>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <form onSubmit={handleGenerateCharge} className="rounded-2xl bg-slate-900 p-6">
        <h3 className="font-semibold">Gerar link de pagamento Cripto</h3>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {mode === 'direct' && (
            <label className="text-sm text-slate-300">Ativo
              <select value={asset} onChange={(event) => setAsset(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white">
                <option value="USDT-TRC20">USDT TRC-20</option>
                <option value="USDT-Polygon">USDT Polygon</option>
                <option value="USDC">USDC</option>
                <option value="BTC">Bitcoin</option>
              </select>
            </label>
          )}
          <label className="text-sm text-slate-300">Valor em BRL<input type="number" min="1" value={amountBrl} onChange={(event) => setAmountBrl(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white" /></label>
        </div>
        <button type="submit" disabled={saving} className="mt-4 rounded-lg bg-emerald-500 px-4 py-2 font-semibold text-slate-950 disabled:opacity-50">Gerar cobrança</button>
        {chargeLink && <p className="mt-4 break-all text-sm text-emerald-300">Link: <a href={chargeLink} target="_blank" rel="noreferrer" className="underline">{chargeLink}</a></p>}
      </form>

      <div className="rounded-2xl bg-slate-900 p-6">
        <h3 className="font-semibold">API Key e Webhook</h3>
        <button onClick={() => void handleRotateApiKey()} disabled={saving} className="mt-3 rounded-lg bg-slate-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Gerar API Key Cripto</button>
        {apiKey && <p className="mt-3 break-all rounded-lg bg-slate-950 p-3 text-xs text-emerald-300">API Key: {apiKey}</p>}
        {webhookSecret && <p className="mt-2 break-all rounded-lg bg-slate-950 p-3 text-xs text-emerald-300">Webhook secret: {webhookSecret}</p>}
        <pre className="mt-4 overflow-x-auto rounded-lg bg-slate-950 p-4 text-xs text-emerald-300"><code>{`POST ${functionsUrl}\nHeader: x-api-key: SUA_API_KEY\n\n{\n  "asset": "USDT-TRC20",\n  "network": "TRON",\n  "amount_brl": 100\n}\n\nWebhook: charge.confirmed\nHeader: x-mediarpay-signature: HMAC_SHA256`}</code></pre>
      </div>

      <div className="rounded-2xl bg-slate-900 p-6">
        <h3 className="font-semibold">Cobranças recentes</h3>
        <ul className="mt-4 space-y-3 text-sm">
          {charges.map((charge) => (
            <li key={charge.id} className="flex items-center justify-between border-b border-slate-800 pb-3">
              <span>{charge.asset} · {charge.network} · {charge.crypto_amount}</span>
              <span className="text-slate-400">{charge.status}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
