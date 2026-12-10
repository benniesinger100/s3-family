import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { isConfigured, supabase } from './lib/supabase';
import { Dashboard } from './Dashboard';
import { SignIn } from './components/SignIn';
import { GumMark } from './components/Icons';

export function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  useEffect(() => {
    if (!isConfigured) return;
    void supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  if (!isConfigured) {
    return (
      <main className="signin">
        <div className="card signin-card">
          <GumMark size={56} />
          <h1 className="signin-title">Almost there</h1>
          <p className="muted">
            Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> (see <code>apps/web/.env.example</code>), then rebuild.
          </p>
        </div>
      </main>
    );
  }
  if (session === undefined) {
    return (
      <main className="signin" aria-busy="true">
        <GumMark size={64} className="pulse" />
      </main>
    );
  }
  if (!session) return <SignIn />;
  return <Dashboard key={session.user.id} session={session} />;
}
