import { useEffect, useState } from 'react';
import { Bitcoin, CreditCard, ShieldCheck, Zap } from 'lucide-react';

type Rates = Record<string, Record<string, number>>;

export default function CryptoLanding() {
  const [amount, setAmount] = useState('100');
  const [asset, setAsset] = useState('USDT-TRC20');
  const [rates, setRates] = useState<Rates>({});

  useEffect(() => {
    fetch('https://api.coingecko.com/api/v3/simple/price?ids=tether,usd-coin,bitcoin&vs_currencies=brl')
      .then((response) => response.json())
      .then((data) => setRates(data))
      .catch(() => setRates({}));
  }, []);

  const coinId = asset.startsWith('USDT') ? 'tether' : asset === 'USDC' ? 'usd-coin' : 'bitcoin';
  const rate = rates[coinId]?.brl;
  const cryptoAmount = rate && Number(amount) > 0 ? (Number(amount) / rate).toFixed(8) : '—';
  const functionsUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/crypto-create-charge`;

  function startCryptoSignup() {
    localStorage.setItem('mediarpay:cryptoSignup', 'true');
    window.location.hash = '#/';
  }

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <header className="border-b border-slate-800 bg-slate-900">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4">
          <div className="flex items-center gap-3">
            <Bitcoin className="h-7 w-7 text-emerald-400" />
            <span className="text-xl font-bold">Mediarpay Cripto</span>
          </div>
          <button onClick={startCryptoSignup} className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950">
            Criar Conta Cripto Grátis
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-12">
        <section className="max-w-3xl">
          <h1 className="text-4xl font-bold leading-tight">Aceite USDT, USDC e Bitcoin na sua loja virtual</h1>
          <p className="mt-4 text-lg text-slate-400">
            Receba direto na carteira do lojista em modo Non-Custodial, sem intermediadores e sem custódia das chaves.
          </p>
          <div className="mt-6 flex flex-wrap gap-3 text-sm">
            <span className="rounded-full bg-slate-800 px-3 py-1">USDT TRC-20</span>
            <span className="rounded-full bg-slate-800 px-3 py-1">USDT Polygon</span>
            <span className="rounded-full bg-slate-800 px-3 py-1">USDC</span>
            <span className="rounded-full bg-slate-800 px-3 py-1">Bitcoin</span>
          </div>
        </section>

        <section className="mt-10 grid gap-4 md:grid-cols-3">
          <div className="rounded-2xl bg-slate-900 p-6"><CreditCard className="h-6 w-6 text-emerald-400" /><h2 className="mt-3 font-semibold">Checkout público</h2><p className="mt-2 text-sm text-slate-400">QR Code, endereço copiável e cotação travada por 15 minutos.</p></div>
          <div className="rounded-2xl bg-slate-900 p-6"><ShieldCheck className="h-6 w-6 text-emerald-400" /><h2 className="mt-3 font-semibold">Non-Custodial</h2><p className="mt-2 text-sm text-slate-400">O valor vai direto para o endereço público cadastrado pelo lojista.</p></div>
          <div className="rounded-2xl bg-slate-900 p-6"><Zap className="h-6 w-6 text-emerald-400" /><h2 className="mt-3 font-semibold">API + Webhook</h2><p className="mt-2 text-sm text-slate-400">Integre em Shopify, WooCommerce, Nuvemshop ou site próprio.</p></div>
        </section>

        <section className="mt-10 rounded-2xl bg-slate-900 p-6">
          <h2 className="text-xl font-semibold">Simulador de taxas</h2>
          <div className="mt-4 grid gap-4 md:grid-cols-3">
            <label className="text-sm text-slate-300">Valor em BRL<input type="number" min="1" value={amount} onChange={(event) => setAmount(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white" /></label>
            <label className="text-sm text-slate-300">Ativo
              <select value={asset} onChange={(event) => setAsset(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white">
                <option value="USDT-TRC20">USDT TRC-20</option>
                <option value="USDT-Polygon">USDT Polygon</option>
                <option value="USDC">USDC</option>
                <option value="BTC">Bitcoin</option>
              </select>
            </label>
            <div className="text-sm text-slate-300">Você recebe aproximadamente<strong className="mt-1 block text-xl text-emerald-400">{cryptoAmount} {asset.split('-')[0]}</strong></div>
          </div>
          <p className="mt-3 text-xs text-slate-500">Cotação estimada via CoinGecko; o checkout travará a cotação por 15 minutos.</p>
        </section>

        <section className="mt-10 grid gap-6 md:grid-cols-2">
          <div className="rounded-2xl bg-slate-900 p-6">
            <h2 className="text-lg font-semibold">Criar cobrança via API</h2>
            <pre className="mt-4 overflow-x-auto rounded-lg bg-slate-950 p-4 text-xs text-emerald-300"><code>{`POST ${functionsUrl}\nHeader: x-api-key: SUA_API_KEY\n\n{\n  "asset": "USDT-TRC20",\n  "network": "TRON",\n  "amount_brl": 100\n}`}</code></pre>
          </div>
          <div className="rounded-2xl bg-slate-900 p-6">
            <h2 className="text-lg font-semibold">Webhook charge.confirmed</h2>
            <pre className="mt-4 overflow-x-auto rounded-lg bg-slate-950 p-4 text-xs text-emerald-300"><code>{`POST SUA_URL_DE_WEBHOOK\nHeader: x-mediarpay-signature: HMAC_SHA256\n\n{\n  "event": "charge.confirmed",\n  "charge_id": "...",\n  "tx_hash": "..."\n}`}</code></pre>
          </div>
        </section>

        <section className="mt-10 text-center">
          <button onClick={startCryptoSignup} className="rounded-xl bg-emerald-500 px-6 py-3 font-bold text-slate-950">Criar Conta Cripto Grátis</button>
        </section>
      </main>
    </div>
  );
}
