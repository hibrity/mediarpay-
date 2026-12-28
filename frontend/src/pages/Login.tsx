import { useState, type FormEvent } from 'react';
import { Landmark } from 'lucide-react';
import { supabase } from '../lib/supabase';

export default function Login() {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [brandName, setBrandName] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError(null);
    setMessage(null);
    if (mode === 'login') {
      const { error: authError } = await supabase.auth.signInWithPassword({ email, password });
      if (authError) {
        setError(authError.message);
      }
    } else {
      const { data, error: authError } = await supabase.auth.signUp({
        email,
        password,
        options: { data: { brand_name: brandName } },
      });
      if (authError) {
        setError(authError.message);
      } else if (data.session) {
        setMessage('Tenant criado com sucesso.');
      } else {
        setMessage('Confirme seu e-mail para ativar o tenant.');
      }
    }
    setLoading(false);
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4">
      <form onSubmit={handleSubmit} className="w-full max-w-md rounded-2xl bg-slate-900 p-8 shadow-xl">
        <div className="mb-8 flex items-center gap-3 text-white">
          <Landmark className="h-8 w-8 text-emerald-400" />
          <h1 className="text-2xl font-bold">Mediarpay</h1>
        </div>
        <div className="mb-6 flex rounded-lg bg-slate-800 p-1">
          <button
            type="button"
            onClick={() => setMode('login')}
            className={`flex-1 rounded-md px-4 py-2 text-sm ${mode === 'login' ? 'bg-emerald-500 text-slate-950' : 'text-slate-300'}`}
          >
            Entrar
          </button>
          <button
            type="button"
            onClick={() => setMode('signup')}
            className={`flex-1 rounded-md px-4 py-2 text-sm ${mode === 'signup' ? 'bg-emerald-500 text-slate-950' : 'text-slate-300'}`}
          >
            Cadastro
          </button>
        </div>
        {mode === 'signup' && (
          <label className="mb-4 block text-sm text-slate-300">
            Nome da marca
            <input
              value={brandName}
              onChange={(event) => setBrandName(event.target.value)}
              required
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white"
            />
          </label>
        )}
        <label className="mb-4 block text-sm text-slate-300">
          E-mail
          <input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white"
          />
        </label>
        <label className="mb-6 block text-sm text-slate-300">
          Senha
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
            minLength={6}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-white"
          />
        </label>
        {error && <p className="mb-4 text-sm text-red-400">{error}</p>}
        {message && <p className="mb-4 text-sm text-emerald-400">{message}</p>}
        <button
          type="submit"
          disabled={loading}
          className="w-full rounded-lg bg-emerald-500 px-4 py-3 font-semibold text-slate-950 disabled:opacity-50"
        >
          {loading ? 'Aguarde...' : mode === 'login' ? 'Entrar' : 'Criar tenant'}
        </button>
      </form>
    </div>
  );
}
