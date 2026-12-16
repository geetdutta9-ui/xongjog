import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import AuthPage from './pages/AuthPage';
import MessengerPage from './pages/MessengerPage';
import AdminPage from './pages/AdminPage';
import type { AuthUser, IdentityKeys } from './types';

export interface ActiveSession {
  token: string;
  user: AuthUser;
  keys: IdentityKeys;
}

interface SavedSessionMeta {
  token: string;
  user: AuthUser;
}

interface SerializedKeys {
  encPrivateJwk: JsonWebKey;
  encPublicJwk: JsonWebKey;
  signPrivateJwk: JsonWebKey;
  signPublicJwk: JsonWebKey;
  rsaEncPub: string;
  rsaSignPub: string;
  fingerprint: string;
}

const SESSION_STORAGE_KEY = 'cw_session';
const KEYS_STORAGE_KEY = 'cw_unlocked_keys_jwk';

async function serializeKeys(keys: IdentityKeys): Promise<SerializedKeys> {
  return {
    encPrivateJwk: await crypto.subtle.exportKey('jwk', keys.encKeyPair.privateKey),
    encPublicJwk: await crypto.subtle.exportKey('jwk', keys.encKeyPair.publicKey),
    signPrivateJwk: await crypto.subtle.exportKey('jwk', keys.signKeyPair.privateKey),
    signPublicJwk: await crypto.subtle.exportKey('jwk', keys.signKeyPair.publicKey),
    rsaEncPub: keys.rsaEncPub,
    rsaSignPub: keys.rsaSignPub,
    fingerprint: keys.fingerprint
  };
}

async function deserializeKeys(raw: SerializedKeys): Promise<IdentityKeys> {
  const encPrivateKey = await crypto.subtle.importKey(
    'jwk',
    raw.encPrivateJwk,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    true,
    ['decrypt']
  );
  const encPublicKey = await crypto.subtle.importKey(
    'jwk',
    raw.encPublicJwk,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    true,
    ['encrypt']
  );
  const signPrivateKey = await crypto.subtle.importKey(
    'jwk',
    raw.signPrivateJwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    true,
    ['sign']
  );
  const signPublicKey = await crypto.subtle.importKey(
    'jwk',
    raw.signPublicJwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    true,
    ['verify']
  );

  return {
    encKeyPair: { privateKey: encPrivateKey, publicKey: encPublicKey },
    signKeyPair: { privateKey: signPrivateKey, publicKey: signPublicKey },
    rsaEncPub: raw.rsaEncPub,
    rsaSignPub: raw.rsaSignPub,
    fingerprint: raw.fingerprint
  };
}

export default function App() {
  const [session, setSession] = useState<ActiveSession | null>(null);
  const [checkingSaved, setCheckingSaved] = useState(true);

  useEffect(() => {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    const rawKeys = sessionStorage.getItem(KEYS_STORAGE_KEY);

    if (!raw || !rawKeys) {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
      sessionStorage.removeItem(KEYS_STORAGE_KEY);
      setCheckingSaved(false);
      return;
    }

    let parsed: SavedSessionMeta;
    let parsedKeys: SerializedKeys;
    try {
      parsed = JSON.parse(raw);
      parsedKeys = JSON.parse(rawKeys);
    } catch {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
      sessionStorage.removeItem(KEYS_STORAGE_KEY);
      setCheckingSaved(false);
      return;
    }

    if (!parsed?.token || !parsed?.user) {
      setCheckingSaved(false);
      return;
    }

    fetch('/api/auth/me', {
      headers: { Authorization: `Bearer ${parsed.token}` }
    })
      .then(async (res) => {
        if (res.status === 401 || res.status === 403) {
          throw new Error('Session expired');
        }
        const keys = await deserializeKeys(parsedKeys);
        setSession({ token: parsed.token, user: parsed.user, keys });
      })
      .catch(() => {
        sessionStorage.removeItem(SESSION_STORAGE_KEY);
        sessionStorage.removeItem(KEYS_STORAGE_KEY);
      })
      .finally(() => setCheckingSaved(false));
  }, []);

  async function handleAuthenticated(next: ActiveSession) {
    sessionStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({ token: next.token, user: next.user })
    );
    try {
      const exported = await serializeKeys(next.keys);
      sessionStorage.setItem(KEYS_STORAGE_KEY, JSON.stringify(exported));
    } catch (err) {
      console.error('Failed to persist session keys:', err);
      sessionStorage.removeItem(KEYS_STORAGE_KEY);
    }
    setSession(next);
  }

  function handleLogout() {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    sessionStorage.removeItem(KEYS_STORAGE_KEY);
    setSession(null);
  }

  if (window.location.pathname.startsWith('/admin')) {
    return <AdminPage />;
  }

  if (checkingSaved) {
    return (
      <div className="min-h-screen bg-[#070b14] text-slate-300 flex items-center justify-center gap-2 text-sm">
        <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
        Restoring session...
      </div>
    );
  }

  if (session) {
    return <MessengerPage session={session} onLogout={handleLogout} />;
  }

  return <AuthPage onAuthenticated={handleAuthenticated} />;
}