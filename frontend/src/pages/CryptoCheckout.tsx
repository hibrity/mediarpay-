import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { CheckCircle2, Copy, Clock3 } from 'lucide-react';
import { supabase } from '../lib/supabase';

type CryptoCharge = {
  id: string;
  asset: string;
  network: string;
  wallet_address: string;
  crypto_amount: string;
  quote_rate: string;
  quote_at: string;
  expires_at: string;
  status: string;
  payment_tx_id: string | null;
};

export default function CryptoCheckout({ chargeId }: { chargeId: string }) {
  const [charge, setCharge] = useState<CryptoCharge | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function loadCharge() {
    const { data, error: rpcError } = await supabase.rpc('get_crypto_charge', { p_charge_id: chargeId });
    if (rpcError) {
      setError(rpcError.message);
      return;
    }
    if (!data) {
      setError('Cobrança não encontrada.');
      return;
    }
    setCharge(data as CryptoCharge);
    setError(null);
  }

  useEffect(() => {
    void loadCharge();
    const channel = supabase
      .channel(`crypto-charge-${chargeId}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'crypto_charges', filter: `id=eq.${chargeId}` }, (payload) => {
        const next = payload.new as Partial<CryptoCharge>;
        setCharge((previous) => previous ? { ...previous, ...next } as CryptoCharge : previous);
      })
      .subscribe();
    const interval = window.setInterval(() => void loadCharge(), 15000);
    return () => {
      void supabase.removeChannel(channel);
      window.clearInterval(interval);
    };
  }, [chargeId]);

  async function copyAddress() {
    if (!charge) return;
    await navigator.clipboard.writeText(charge.wallet_address);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  }

  if (error) {
    return <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4 text-red-400">{error}</div>;
  }
  if (!charge) {
    return <div className="flex min-h-screen items-center justify-center bg-slate-950 text-white">Carregando checkout...</div>;
  }

  const qrValue = charge.asset === 'BTC'
    ? `bitcoin:${charge.wallet_address}?amount=${charge.crypto_amount}`
    : `${charge.wallet_address}?asset=${charge.asset}&network=${charge.network}&amount=${charge.crypto_amount}`;
  const confirmed = charge.status === 'confirmed';
  const expired = charge.status === 'expired';

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-10">
      <div className="w-full max-w-md rounded-2xl bg-slate-900 p-6 shadow-xl">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-bold">Checkout Cripto</h1>
          <span className={`rounded-full px-3 py-1 text-xs ${confirmed ? 'bg-emerald-950 text-emerald-300' : expired ? 'bg-red-950 text-red-300' : 'bg-yellow-950 text-yellow-300'}`}>
            {confirmed ? 'Confirmado' : expired ? 'Expirado' : 'Aguardando pagamento'}
          </span>
        </div>
        <div className="mt-4 flex gap-2 text-xs text-slate-400">
          <span className="rounded-full bg-slate-800 px-3 py-1">{charge.asset}</span>
          <span className="rounded-full bg-slate-800 px-3 py-1">{charge.network}</span>
        </div>
        <div className="mt-6 flex justify-center rounded-xl bg-slate-950 p-4">
          <QRCodeSVG value={qrValue} size={220} bgColor="#020617" fgColor="#f8fafc" />
        </div>
        <div className="mt-6">
          <p className="text-sm text-slate-400">Valor em crypto</p>
          <p className="mt-1 text-2xl font-bold text-emerald-400">{charge.crypto_amount} {charge.asset}</p>
        </div>
        <div className="mt-4">
          <p className="text-sm text-slate-400">Endereço da carteira</p>
          <div className="mt-2 flex items-center gap-2 rounded-lg bg-slate-950 p-3">
            <code className="flex-1 break-all text-xs text-slate-300">{charge.wallet_address}</code>
            <button onClick={() => void copyAddress()} className="flex items-center gap-1 text-xs text-emerald-400">
              <Copy className="h-4 w-4" /> {copied ? 'Copiado' : 'Copiar'}
            </button>
          </div>
        </div>
        <div className="mt-4 flex items-center gap-2 text-sm text-slate-400">
          <Clock3 className="h-4 w-4" /> Cotação válida até {new Date(charge.expires_at).toLocaleString('pt-BR')}
        </div>
        {confirmed && (
          <div className="mt-4 flex items-center gap-2 rounded-lg bg-emerald-950 p-3 text-sm text-emerald-300">
            <CheckCircle2 className="h-5 w-5" /> Pagamento confirmado{charge.payment_tx_id ? ` · ${charge.payment_tx_id}` : ''}
          </div>
        )}
      </div>
    </div>
  );
}
