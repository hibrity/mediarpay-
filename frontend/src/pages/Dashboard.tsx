import { useEffect, useState, type FormEvent } from 'react';
import { ArrowUpRight, KeyRound, LayoutDashboard, LogOut, ReceiptText, Wallet } from 'lucide-react';
import { supabase } from '../lib/supabase';

type Tenant = {
  id: string;
  brand_name: string;
  primary_color: string;
  fee_percentage: number;
  fineract_account_id: string | null;
  pix_key: string | null;
};

type Transaction = {
  id: string;
  amount: number;
  currency: string;
  status: string;
  created_at: string;
};

type LedgerSplit = {
  id: string;
  source: string;
  destination: string;
  amount: number;
  asset: string;
  created_at: string;
};

type Payout = {
  id: string;
  amount: number;
  currency: string;
  status: string;
  created_at: string;
};

function formatMoney(value: number, currency = 'BRL') {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(value);
}

export default function Dashboard() {
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [splits, setSplits] = useState<LedgerSplit[]>([]);
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [tab, setTab] = useState<'overview' | 'gateways' | 'splits' | 'payouts'>('overview');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [brandName, setBrandName] = useState('');
  const [primaryColor, setPrimaryColor] = useState('#2563eb');
  const [provider, setProvider] = useState('hyperswitch');
  const [apiKey, setApiKey] = useState('');
  const [externalMerchantId, setExternalMerchantId] = useState('');
  const [ledgerId, setLedgerId] = useState('');
  const [externalAccountId, setExternalAccountId] = useState('');
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [withdrawCurrency, setWithdrawCurrency] = useState('BRL');
  const [withdrawDestination, setWithdrawDestination] = useState('');

  async function loadData() {
    setLoading(true);
    setError(null);
    const { data: tenantData, error: tenantError } = await supabase.from('tenants').select('*').single();
    if (tenantError || !tenantData) {
      setError(tenantError?.message ?? 'Tenant não encontrado.');
      setLoading(false);
      return;
    }
    const tenantRow = tenantData as Tenant;
    setTenant(tenantRow);
    setBrandName(tenantRow.brand_name);
    setPrimaryColor(tenantRow.primary_color);
    setWithdrawDestination(tenantRow.pix_key ?? '');

    const [transactionResult, splitResult, payoutResult] = await Promise.all([
      supabase.from('transactions').select('*').order('created_at', { ascending: false }),
      supabase.from('ledger_splits').select('*').order('created_at', { ascending: false }),
      supabase.from('payout_queue').select('*').order('created_at', { ascending: false }),
    ]);
    if (transactionResult.error || splitResult.error || payoutResult.error) {
      setError(transactionResult.error?.message ?? splitResult.error?.message ?? payoutResult.error?.message ?? 'Erro ao carregar dados.');
    }
    setTransactions((transactionResult.data ?? []) as Transaction[]);
    setSplits((splitResult.data ?? []) as LedgerSplit[]);
    setPayouts((payoutResult.data ?? []) as Payout[]);
    setLoading(false);
  }

  useEffect(() => {
    void loadData();
  }, []);

  async function handleSaveGateway(event: FormEvent) {
    event.preventDefault();
    if (!tenant) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const { data: vaultSecretId, error: rpcError } = await supabase.rpc('create_tenant_gateway_secret', {
        p_provider: provider,
        p_secret: apiKey,
      });
      if (rpcError) throw rpcError;
      const { error: tenantError } = await supabase
        .from('tenants')
        .update({ brand_name: brandName, primary_color: primaryColor })
        .eq('id', tenant.id);
      if (tenantError) throw tenantError;
      const { error: insertError } = await supabase.from('tenant_gateways').insert({
        tenant_id: tenant.id,
        provider,
        external_merchant_id: externalMerchantId || null,
        ledger_id: ledgerId || null,
        external_account_id: externalAccountId || null,
        vault_secret_id: vaultSecretId as string,
      });
      if (insertError) throw insertError;
      setMessage('Gateway salvo no Vault e marca atualizada.');
      setApiKey('');
      await loadData();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha ao salvar gateway.');
    } finally {
      setSaving(false);
    }
  }

  async function handleWithdraw(event: FormEvent) {
    event.preventDefault();
    if (!tenant) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const { error: insertError } = await supabase.from('payout_queue').insert({
        tenant_id: tenant.id,
        transaction_id: null,
        destination: withdrawDestination,
        amount: Number(withdrawAmount),
        currency: withdrawCurrency,
        provider: withdrawCurrency === 'BRL' ? 'pix_cnab' : 'moov_ach',
        status: 'pending',
      });
      if (insertError) throw insertError;
      setMessage('Saque solicitado e enfileirado.');
      setWithdrawAmount('');
      await loadData();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha ao solicitar saque.');
    } finally {
      setSaving(false);
    }
  }

  const volume = transactions
    .filter((transaction) => transaction.status === 'succeeded')
    .reduce((total, transaction) => total + Number(transaction.amount), 0);
  const fees = splits
    .filter((split) => split.destination === '@mediarpay:revenue' || split.destination.includes(':fee'))
    .reduce((total, split) => total + Number(split.amount), 0);
  const paidOut = payouts
    .filter((payout) => payout.status === 'paid')
    .reduce((total, payout) => total + Number(payout.amount), 0);
  const merchantRate = 100 - 10 - Number(tenant?.fee_percentage ?? 5);
  const available = Math.max(0, volume * merchantRate / 100 - paidOut);

  if (loading) {
    return <div className="flex min-h-screen items-center justify-center bg-slate-950 text-white">Carregando dashboard...</div>;
  }

  if (!tenant) {
    return <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4 text-red-400">{error ?? 'Tenant não encontrado.'}</div>;
  }

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <header className="border-b border-slate-800 bg-slate-900">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4">
          <div className="flex items-center gap-3">
            <span className="h-8 w-8 rounded-lg" style={{ backgroundColor: tenant.primary_color }} />
            <h1 className="text-xl font-bold">{tenant.brand_name} · Mediarpay</h1>
          </div>
          <button onClick={() => void supabase.auth.signOut()} className="flex items-center gap-2 text-sm text-slate-300 hover:text-white">
            <LogOut className="h-4 w-4" /> Sair
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        <nav className="mb-6 flex flex-wrap gap-2">
          <button onClick={() => setTab('overview')} className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm ${tab === 'overview' ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-300'}`}>
            <LayoutDashboard className="h-4 w-4" /> Visão geral
          </button>
          <button onClick={() => setTab('gateways')} className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm ${tab === 'gateways' ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-300'}`}>
            <KeyRound className="h-4 w-4" /> Gateways & White-Label
          </button>
          <button onClick={() => setTab('splits')} className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm ${tab === 'splits' ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-300'}`}>
            <ReceiptText className="h-4 w-4" /> Splits & Extrato
          </button>
          <button onClick={() => setTab('payouts')} className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm ${tab === 'payouts' ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-300'}`}>
            <ArrowUpRight className="h-4 w-4" /> Saques
          </button>
        </nav>
        {error && <p className="mb-4 rounded-lg bg-red-950 p-3 text-sm text-red-300">{error}</p>}
        {message && <p className="mb-4 rounded-lg bg-emerald-950 p-3 text-sm text-emerald-300">{message}</p>}

        {tab === 'overview' && (
          <section>
            <div className="grid gap-4 md:grid-cols-3">
              <div className="rounded-2xl bg-slate-900 p-6">
                <p className="text-sm text-slate-400">Volume transacionado</p>
                <p className="mt-2 text-2xl font-bold">{formatMoney(volume)}</p>
              </div>
              <div className="rounded-2xl bg-slate-900 p-6">
                <div className="flex items-center gap-2 text-sm text-slate-400"><Wallet className="h-4 w-4" /> Saldo disponível</div>
                <p className="mt-2 text-2xl font-bold text-emerald-400">{formatMoney(available)}</p>
              </div>
              <div className="rounded-2xl bg-slate-900 p-6">
                <p className="text-sm text-slate-400">Taxas retidas</p>
                <p className="mt-2 text-2xl font-bold">{formatMoney(fees)}</p>
              </div>
            </div>
            <h2 className="mb-3 mt-8 text-lg font-semibold">Transações recentes</h2>
            <div className="overflow-x-auto rounded-2xl bg-slate-900">
              <table className="w-full text-left text-sm">
                <thead className="text-slate-400"><tr><th className="p-4">Valor</th><th className="p-4">Moeda</th><th className="p-4">Status</th><th className="p-4">Data</th></tr></thead>
                <tbody>
                  {transactions.map((transaction) => (
                    <tr key={transaction.id} className="border-t border-slate-800">
                      <td className="p-4">{formatMoney(Number(transaction.amount), transaction.currency)}</td>
                      <td className="p-4">{transaction.currency}</td>
                      <td className="p-4">{transaction.status}</td>
                      <td className="p-4">{new Date(transaction.created_at).toLocaleString('pt-BR')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {tab === 'gateways' && (
          <form onSubmit={handleSaveGateway} className="max-w-2xl rounded-2xl bg-slate-900 p-6">
            <h2 className="mb-4 text-lg font-semibold">Gateways & White-Label</h2>
            <div className="grid gap-4 md:grid-cols-2">
              <label className="text-sm text-slate-300">Nome da marca<input value={brandName} onChange={(event) => setBrandName(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white" /></label>
              <label className="text-sm text-slate-300">Cor da marca<input type="color" value={primaryColor} onChange={(event) => setPrimaryColor(event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-700 bg-slate-800" /></label>
              <label className="text-sm text-slate-300">Provedor
                <select value={provider} onChange={(event) => setProvider(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white">
                  <option value="hyperswitch">Hyperswitch</option>
                  <option value="formance">Formance Ledger</option>
                  <option value="fineract">Fineract</option>
                </select>
              </label>
              <label className="text-sm text-slate-300">Chave de API<input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} required className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white" /></label>
              <label className="text-sm text-slate-300">Merchant ID<input value={externalMerchantId} onChange={(event) => setExternalMerchantId(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white" /></label>
              <label className="text-sm text-slate-300">Ledger ID<input value={ledgerId} onChange={(event) => setLedgerId(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white" /></label>
              <label className="text-sm text-slate-300">Conta Fineract<input value={externalAccountId} onChange={(event) => setExternalAccountId(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white" /></label>
            </div>
            <p className="mt-4 text-xs text-slate-400">A chave é armazenada no Supabase Vault; somente o identificador do secret é salvo na tabela.</p>
            <button type="submit" disabled={saving} className="mt-6 rounded-lg bg-emerald-500 px-4 py-2 font-semibold text-slate-950 disabled:opacity-50">Salvar gateway</button>
          </form>
        )}

        {tab === 'splits' && (
          <section>
            <h2 className="mb-3 text-lg font-semibold">Splits & Extrato</h2>
            <div className="overflow-x-auto rounded-2xl bg-slate-900">
              <table className="w-full text-left text-sm">
                <thead className="text-slate-400"><tr><th className="p-4">Destino</th><th className="p-4">Valor</th><th className="p-4">Asset</th><th className="p-4">Data</th></tr></thead>
                <tbody>
                  {splits.map((split) => (
                    <tr key={split.id} className="border-t border-slate-800">
                      <td className="p-4 font-mono text-xs">{split.destination}</td>
                      <td className="p-4">{formatMoney(Number(split.amount), split.asset.split('/')[0])}</td>
                      <td className="p-4">{split.asset}</td>
                      <td className="p-4">{new Date(split.created_at).toLocaleString('pt-BR')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {tab === 'payouts' && (
          <section className="grid gap-6 md:grid-cols-2">
            <form onSubmit={handleWithdraw} className="rounded-2xl bg-slate-900 p-6">
              <h2 className="mb-2 text-lg font-semibold">Solicitar saque</h2>
              <p className="mb-4 text-sm text-emerald-400">Disponível: {formatMoney(available)}</p>
              <label className="mb-4 block text-sm text-slate-300">Valor<input type="number" min="0.01" step="0.01" value={withdrawAmount} onChange={(event) => setWithdrawAmount(event.target.value)} required className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white" /></label>
              <label className="mb-4 block text-sm text-slate-300">Moeda
                <select value={withdrawCurrency} onChange={(event) => setWithdrawCurrency(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white">
                  <option value="BRL">BRL</option>
                  <option value="USD">USD</option>
                </select>
              </label>
              <label className="mb-4 block text-sm text-slate-300">Destino<input value={withdrawDestination} onChange={(event) => setWithdrawDestination(event.target.value)} required className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white" /></label>
              <button type="submit" disabled={saving} className="rounded-lg bg-emerald-500 px-4 py-2 font-semibold text-slate-950 disabled:opacity-50">Solicitar transferência</button>
            </form>
            <div className="rounded-2xl bg-slate-900 p-6">
              <h2 className="mb-3 text-lg font-semibold">Saques</h2>
              <ul className="space-y-3 text-sm">
                {payouts.map((payout) => (
                  <li key={payout.id} className="flex items-center justify-between border-b border-slate-800 pb-3">
                    <span>{formatMoney(Number(payout.amount), payout.currency)}</span>
                    <span className="text-slate-400">{payout.status}</span>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
