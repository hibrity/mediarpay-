import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './lib/supabase';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import CryptoLanding from './pages/CryptoLanding';
import CryptoCheckout from './pages/CryptoCheckout';

type Route =
  | { name: 'app' }
  | { name: 'cryptoLanding' }
  | { name: 'cryptoCheckout'; chargeId: string };

function getRoute(): Route {
  const hash = window.location.hash;
  if (hash.startsWith('#/checkout/crypto/')) {
    const chargeId = hash.split('/').pop();
    if (chargeId) {
      return { name: 'cryptoCheckout', chargeId };
    }
  }
  if (hash === '#/crypto' || hash === '#/crypto/') {
    return { name: 'cryptoLanding' };
  }

  const path = window.location.pathname;
  const checkoutMatch = path.match(/\/checkout\/crypto\/([^/?#]+)/);
  if (checkoutMatch) {
    return { name: 'cryptoCheckout', chargeId: checkoutMatch[1] };
  }
  if (/\/crypto\/?$/.test(path)) {
    return { name: 'cryptoLanding' };
  }
  return { name: 'app' };
}

export default function App() {
  const [route, setRoute] = useState<Route>(getRoute);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const updateRoute = () => setRoute(getRoute());
    window.addEventListener('hashchange', updateRoute);
    window.addEventListener('popstate', updateRoute);

    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setLoading(false);
    });

    return () => {
      window.removeEventListener('hashchange', updateRoute);
      window.removeEventListener('popstate', updateRoute);
      subscription.unsubscribe();
    };
  }, []);

  if (route.name === 'cryptoLanding') {
    return <CryptoLanding />;
  }
  if (route.name === 'cryptoCheckout') {
    return <CryptoCheckout chargeId={route.chargeId} />;
  }

  if (loading) {
    return <div className="flex min-h-screen items-center justify-center bg-slate-950 text-white">Carregando...</div>;
  }

  return session ? <Dashboard /> : <Login />;
}
