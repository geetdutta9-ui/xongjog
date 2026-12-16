import React, { useEffect, useState } from 'react';
import {
  Lock,
  KeyRound,
  Eye,
  EyeOff,
  CheckCircle2,
  XCircle,
  AlertCircle,
  Loader2,
  Mail,
  AtSign,
  Sun,
  Moon,
  Monitor,
  ArrowLeft,
  ShieldAlert,
  ShieldCheck
} from 'lucide-react';
import { generateIdentityAndVault, unlockIdentityVault } from '../crypto/engine';
import XongjogLogo from '../components/XongjogLogo';
import type { AuthUser, IdentityKeys } from '../types';

interface AuthPageProps {
  onAuthenticated: (session: { token: string; user: AuthUser; keys: IdentityKeys }) => void;
}

type AuthView = 'login' | 'register' | 'forgot';
type ThemeMode = 'light' | 'dark' | 'system';
type OtpStatus = 'idle' | 'checking' | 'verified' | 'invalid';

const THEME_STORAGE_KEY = 'xongjog_theme';

export default function AuthPage({ onAuthenticated }: AuthPageProps) {
  const [view, setView] = useState<AuthView>('login');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Theme State: Defaults to crisp Brevo Light Mode
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
    return 'light';
  });

  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false
  );

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    localStorage.setItem(THEME_STORAGE_KEY, themeMode);
  }, [themeMode]);

  const isDark = themeMode === 'dark' || (themeMode === 'system' && systemDark);

  // Sign In State
  const [loginId, setLoginId] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [showLoginPass, setShowLoginPass] = useState(false);

  // Create Account State
  const [regName, setRegName] = useState('');
  const [regId, setRegId] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regOtp, setRegOtp] = useState('');
  const [regOtpStatus, setRegOtpStatus] = useState<OtpStatus>('idle');
  const [regOtpFeedback, setRegOtpFeedback] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpNotice, setOtpNotice] = useState('');
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [regPass, setRegPass] = useState('');
  const [regConfirm, setRegConfirm] = useState('');
  const [showRegPass, setShowRegPass] = useState(false);

  // Forgot Password State
  const [resetIdentifier, setResetIdentifier] = useState('');
  const [resetResolvedEmail, setResetResolvedEmail] = useState('');
  const [resetOtp, setResetOtp] = useState('');
  const [resetOtpStatus, setResetOtpStatus] = useState<OtpStatus>('idle');
  const [resetOtpFeedback, setResetOtpFeedback] = useState('');
  const [resetOtpSent, setResetOtpSent] = useState(false);
  const [resetOtpBusy, setResetOtpBusy] = useState(false);
  const [resetOtpNotice, setResetOtpNotice] = useState('');
  const [resetCooldown, setResetCooldown] = useState(0);
  const [resetPass, setResetPass] = useState('');
  const [resetConfirm, setResetConfirm] = useState('');
  const [showResetPass, setShowResetPass] = useState(false);

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const t = window.setTimeout(() => setOtpCooldown((c) => c - 1), 1000);
    return () => window.clearTimeout(t);
  }, [otpCooldown]);

  useEffect(() => {
    if (resetCooldown <= 0) return;
    const t = window.setTimeout(() => setResetCooldown((c) => c - 1), 1000);
    return () => window.clearTimeout(t);
  }, [resetCooldown]);

  const getStrength = (pw: string) => {
    let score = 0;
    if (pw.length >= 4) score++;
    if (pw.length >= 8) score++;
    if (/[A-Z]/.test(pw) && /[0-9]/.test(pw)) score++;
    if (/[^A-Za-z0-9]/.test(pw)) score++;
    return score;
  };

  const strength = getStrength(regPass);
  const resetStrength = getStrength(resetPass);
  const strengthLabels = ['At least 4 chars', 'Weak', 'Fair', 'Strong', 'Very Strong'];
  const strengthColors = [
    isDark ? 'bg-[#262D2D]' : 'bg-[#E5E5DF]',
    'bg-red-500',
    'bg-amber-500',
    'bg-[#5B5CE6]',
    'bg-[#0B996E]'
  ];

  async function verifyOtpLive(purpose: 'register' | 'reset', email: string, code: string) {
    const setStatus = purpose === 'register' ? setRegOtpStatus : setResetOtpStatus;
    const setFeedback = purpose === 'register' ? setRegOtpFeedback : setResetOtpFeedback;

    setStatus('checking');
    setFeedback('Checking code...');

    try {
      const res = await fetch('/api/auth/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purpose, email: email.trim().toLowerCase(), otp: code })
      });
      const data = await res.json();
      if (res.ok && data.valid) {
        setStatus('verified');
        setFeedback('Verified');
      } else {
        setStatus('invalid');
        setFeedback(data.message || 'Wrong OTP code');
      }
    } catch {
      setStatus('invalid');
      setFeedback('Unable to verify OTP');
    }
  }

  async function handleSendOtp() {
    setError('');
    setOtpNotice('');
    setRegOtp('');
    setRegOtpStatus('idle');
    setRegOtpFeedback('');
    const cleanEmail = regEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return setError('Enter a valid Gmail or email address first.');
    }

    setOtpBusy(true);
    try {
      const res = await fetch('/api/auth/send-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not send OTP');
      setOtpSent(true);
      setOtpCooldown(30);
      setOtpNotice(data.message || `6-digit code sent to ${cleanEmail}`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to send OTP');
    } finally {
      setOtpBusy(false);
    }
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: loginId.trim().replace(/^@/, ''),
          password: loginPass
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sign in failed');

      if (data.user.role === 'admin') {
        throw new Error('Invalid Xongjog ID or password.');
      }

      if (!data.user.encryptedVault || !data.user.vaultIv || !data.user.vaultSalt) {
        throw new Error('Encrypted key vault missing for this account.');
      }

      const keys = await unlockIdentityVault(
        loginPass,
        data.user.encryptedVault,
        data.user.vaultIv,
        data.user.vaultSalt,
        data.user.rsaEncPub,
        data.user.rsaSignPub
      );

      onAuthenticated({ token: data.token, user: data.user, keys });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to sign in');
    } finally {
      setLoading(false);
    }
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    const cleanId = regId.trim().toLowerCase().replace(/^@/, '');
    const cleanEmail = regEmail.trim().toLowerCase();

    if (!/^[a-z0-9_]{3,30}$/.test(cleanId)) {
      return setError('Xongjog ID must be 3–30 chars (letters, numbers, underscores only).');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return setError('Please enter a valid email address.');
    }
    if (!otpSent || !/^\d{6}$/.test(regOtp.trim())) {
      return setError('Click "Send OTP" and enter the 6-digit verification code.');
    }
    if (regOtpStatus === 'invalid') {
      return setError('Wrong 6-digit OTP code. Please enter the correct code.');
    }
    if (regPass.length < 4) {
      return setError('Password must be at least 4 characters.');
    }
    if (regPass !== regConfirm) {
      return setError('Passwords do not match.');
    }

    setLoading(true);
    try {
      const vault = await generateIdentityAndVault(regPass);

      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: cleanId,
          displayName: regName.trim() || cleanId,
          email: cleanEmail,
          otp: regOtp.trim(),
          password: regPass,
          rsaEncPub: vault.rsaEncPub,
          rsaSignPub: vault.rsaSignPub,
          encryptedVault: vault.encryptedVault,
          vaultIv: vault.vaultIv,
          vaultSalt: vault.vaultSalt
        })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Registration failed');

      onAuthenticated({ token: data.token, user: data.user, keys: vault.keys });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to create account');
    } finally {
      setLoading(false);
    }
  }

  async function handleSendResetOtp() {
    setError('');
    setResetOtpNotice('');
    setResetOtp('');
    setResetOtpStatus('idle');
    setResetOtpFeedback('');
    const identifier = resetIdentifier.trim();
    if (!identifier) {
      return setError('Enter your registered email or Xongjog ID first.');
    }

    setResetOtpBusy(true);
    try {
      const res = await fetch('/api/auth/forgot-password/send-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not send reset OTP');

      setResetResolvedEmail(data.resolvedEmail || identifier.toLowerCase());
      setResetOtpSent(true);
      setResetCooldown(30);
      setResetOtpNotice(data.message || '6-digit reset code sent.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to send reset OTP');
    } finally {
      setResetOtpBusy(false);
    }
  }

  async function handleResetPassword(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    if (!resetOtpSent || !/^\d{6}$/.test(resetOtp.trim())) {
      return setError('Click "Send OTP" and enter the 6-digit verification code.');
    }
    if (resetOtpStatus === 'invalid') {
      return setError('Wrong 6-digit OTP code. Please enter the correct code.');
    }
    if (resetPass.length < 4) {
      return setError('New password must be at least 4 characters.');
    }
    if (resetPass !== resetConfirm) {
      return setError('Passwords do not match.');
    }

    setLoading(true);
    try {
      const vault = await generateIdentityAndVault(resetPass);

      const res = await fetch('/api/auth/forgot-password/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resolvedEmail: resetResolvedEmail,
          otp: resetOtp.trim(),
          newPassword: resetPass,
          rsaEncPub: vault.rsaEncPub,
          rsaSignPub: vault.rsaSignPub,
          encryptedVault: vault.encryptedVault,
          vaultIv: vault.vaultIv,
          vaultSalt: vault.vaultSalt
        })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Password reset failed');

      onAuthenticated({ token: data.token, user: data.user, keys: vault.keys });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to reset password');
    } finally {
      setLoading(false);
    }
  }

  // Brevo-inspired clean light tokens + refined dark emerald companion
  const inputClass = isDark
    ? 'bg-[#0E1111] border-[#262D2D] text-zinc-100 placeholder-zinc-500 focus:border-[#0B996E] focus:ring-2 focus:ring-[#0B996E]/20'
    : 'bg-[#FAF9F5] border-[#DFDFD7] text-[#1B1B1B] placeholder-[#8A8D93] focus:bg-white focus:border-[#0B996E] focus:ring-2 focus:ring-[#0B996E]/15';

  const primaryBtnClass = isDark
    ? 'bg-[#0B996E] hover:bg-[#0EA97A] text-white'
    : 'bg-[#1B1B1B] hover:bg-[#313131] text-white';

  const softPillBtnClass = isDark
    ? 'bg-[#1E2525] hover:bg-[#0B996E] text-emerald-300 hover:text-white border border-[#2C3535]'
    : 'bg-[#EEF2FF] hover:bg-[#E0E7FF] text-[#3730A3] border border-[#DCE3FB]';

  const getOtpBoxBorder = (status: OtpStatus) => {
    if (status === 'verified') {
      return isDark
        ? 'bg-[#0E1111] border-emerald-500 text-emerald-300 focus:border-emerald-400'
        : 'bg-[#ECFDF5] border-[#0B996E] text-[#065F46] focus:border-[#0B996E]';
    }
    if (status === 'invalid') {
      return isDark
        ? 'bg-[#0E1111] border-red-500 text-red-300 focus:border-red-400'
        : 'bg-red-50 border-red-400 text-red-800 focus:border-red-500';
    }
    return isDark
      ? 'bg-[#0E1111] border-[#0B996E]/70 text-white placeholder-zinc-600 focus:border-[#0B996E]'
      : 'bg-[#FAF9F5] border-[#0B996E]/60 text-[#1B1B1B] placeholder-[#9CA3AF] focus:bg-white focus:border-[#0B996E]';
  };

  const renderOtpBadge = (status: OtpStatus, feedback: string) => {
    if (status === 'checking') {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#5B5CE6]">
          <Loader2 className="w-3 h-3 animate-spin" /> {feedback}
        </span>
      );
    }
    if (status === 'verified') {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0B996E]">
          <CheckCircle2 className="w-3.5 h-3.5" /> {feedback}
        </span>
      );
    }
    if (status === 'invalid') {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-500">
          <XCircle className="w-3.5 h-3.5" /> {feedback}
        </span>
      );
    }
    return null;
  };

  const labelClass = isDark ? 'text-zinc-300' : 'text-[#2F3136]';
  const mutedClass = isDark ? 'text-zinc-400' : 'text-[#64686E]';

  return (
    <div
      className={`min-h-[100dvh] w-full flex flex-col justify-between px-4 py-5 sm:px-8 sm:py-7 transition-colors duration-300 ${
        isDark ? 'bg-[#0E1111] text-zinc-100' : 'bg-[#F7F7F3] text-[#1B1B1B]'
      }`}
    >
      <style>{`
        @keyframes cwSlideFromLeft {
          0% { opacity: 0; transform: translateX(-14px); }
          100% { opacity: 1; transform: translateX(0); }
        }
        @keyframes cwSlideFromRight {
          0% { opacity: 0; transform: translateX(14px); }
          100% { opacity: 1; transform: translateX(0); }
        }
        .cw-anim-left { animation: cwSlideFromLeft 240ms cubic-bezier(0.22, 1, 0.36, 1) both; }
        .cw-anim-right { animation: cwSlideFromRight 240ms cubic-bezier(0.22, 1, 0.36, 1) both; }
      `}</style>

      {/* Top Bar: Brevo-Clean Brand Wordmark + Theme Switcher */}
      <header className="w-full max-w-5xl mx-auto flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <XongjogLogo />
          <div className="leading-tight">
            <div className="flex items-center gap-2">
              <span className="font-bold text-lg tracking-tight text-[#0B996E]">Xongjog</span>
              <span
                className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                  isDark
                    ? 'bg-[#1D2424] text-emerald-300 border border-[#2B3535]'
                    : 'bg-[#EFECE1] text-[#524B38]'
                }`}
              >
                সংযোগ
              </span>
            </div>
            <p className={`text-[10px] font-medium ${mutedClass}`}>by Geetartha</p>
          </div>
        </div>

        <div
          className={`inline-flex items-center p-1 rounded-full border ${
            isDark
              ? 'bg-[#151919] border-[#252B2B]'
              : 'bg-white border-[#E5E5DF] shadow-xs'
          }`}
          role="group"
          aria-label="Theme selector"
        >
          {(
            [
              { id: 'light', label: 'Light', icon: Sun },
              { id: 'dark', label: 'Dark', icon: Moon },
              { id: 'system', label: 'System', icon: Monitor }
            ] as const
          ).map(({ id, label, icon: Icon }) => {
            const active = themeMode === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setThemeMode(id)}
                className={`px-3 py-1.5 rounded-full text-[11px] font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                  active
                    ? isDark
                      ? 'bg-[#0B996E] text-white'
                      : 'bg-[#DCFCE7] text-[#065F46]'
                    : isDark
                    ? 'text-zinc-400 hover:text-zinc-100'
                    : 'text-[#64686E] hover:text-[#1B1B1B]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{label}</span>
              </button>
            );
          })}
        </div>
      </header>

      {/* Center Single Premium Card */}
      <main className="w-full max-w-[440px] mx-auto my-6">
        <div
          className={`w-full rounded-3xl border p-6 sm:p-8 transition-colors ${
            isDark
              ? 'bg-[#151919] border-[#252B2B] shadow-2xl shadow-black/40'
              : 'bg-white border-[#E7E7E1] shadow-[0_8px_30px_rgba(27,27,27,0.05)]'
          }`}
        >
          {/* Smooth Mint Pill Switcher */}
          {view !== 'forgot' && (
            <div
              className={`relative grid grid-cols-2 p-1 rounded-full border mb-6 ${
                isDark ? 'bg-[#0E1111] border-[#252B2B]' : 'bg-[#F5F5F0] border-[#E7E7E1]'
              }`}
            >
              <div
                className={`absolute top-1 bottom-1 left-1 w-[calc(50%-4px)] rounded-full transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  view === 'register' ? 'translate-x-full' : 'translate-x-0'
                } ${
                  isDark
                    ? 'bg-[#0B996E]'
                    : 'bg-[#DCFCE7] border border-[#B9F2CC]'
                }`}
              />
              <button
                type="button"
                onClick={() => {
                  setView('login');
                  setError('');
                }}
                className={`relative z-10 h-9 text-xs font-semibold rounded-full transition-colors cursor-pointer ${
                  view === 'login'
                    ? isDark
                      ? 'text-white'
                      : 'text-[#065F46]'
                    : mutedClass
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setView('register');
                  setError('');
                }}
                className={`relative z-10 h-9 text-xs font-semibold rounded-full transition-colors cursor-pointer ${
                  view === 'register'
                    ? isDark
                      ? 'text-white'
                      : 'text-[#065F46]'
                    : mutedClass
                }`}
              >
                Create Account
              </button>
            </div>
          )}

          <div className="overflow-hidden">
            {view === 'login' ? (
              <form key="login-form" onSubmit={handleLogin} className="space-y-4 cw-anim-left">
                <div className="text-center mb-3">
                  <h1 className="text-2xl font-bold tracking-tight">Welcome back</h1>
                  <p className={`text-xs mt-1.5 ${mutedClass}`}>
                    Enter your Xongjog ID or email to unlock your private vault.
                  </p>
                </div>

                <div>
                  <label className={`block text-xs font-semibold mb-1.5 ${labelClass}`}>
                    Xongjog ID or Email
                  </label>
                  <div className="relative">
                    <AtSign
                      className={`w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 ${mutedClass}`}
                    />
                    <input
                      type="text"
                      value={loginId}
                      onChange={(e) => setLoginId(e.target.value)}
                      placeholder="geet2005"
                      autoComplete="username"
                      required
                      className={`w-full h-11 pl-10 pr-3.5 rounded-xl border text-base sm:text-sm focus:outline-none transition ${inputClass}`}
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className={`text-xs font-semibold ${labelClass}`}>Password</label>
                    <button
                      type="button"
                      onClick={() => {
                        setResetIdentifier(loginId.trim());
                        setResetOtp('');
                        setResetOtpStatus('idle');
                        setResetOtpFeedback('');
                        setResetOtpSent(false);
                        setResetOtpNotice('');
                        setResetPass('');
                        setResetConfirm('');
                        setError('');
                        setView('forgot');
                      }}
                      className="text-xs font-semibold text-[#5B5CE6] hover:underline transition cursor-pointer"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      type={showLoginPass ? 'text' : 'password'}
                      value={loginPass}
                      onChange={(e) => setLoginPass(e.target.value)}
                      placeholder="Enter your password"
                      autoComplete="current-password"
                      required
                      className={`w-full h-11 px-3.5 pr-11 rounded-xl border text-base sm:text-sm focus:outline-none transition ${inputClass}`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowLoginPass((v) => !v)}
                      aria-label="Toggle password visibility"
                      className={`absolute right-3.5 top-1/2 -translate-y-1/2 cursor-pointer ${mutedClass} hover:text-[#0B996E]`}
                    >
                      {showLoginPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className={`w-full h-11 rounded-full font-semibold text-sm flex items-center justify-center gap-2 transition disabled:opacity-50 cursor-pointer mt-2 ${primaryBtnClass}`}
                >
                  {loading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Lock className="w-4 h-4" />
                  )}
                  {loading ? 'Unlocking Vault...' : 'Sign In'}
                </button>
              </form>
            ) : view === 'register' ? (
              <form
                key="register-form"
                onSubmit={handleRegister}
                className="space-y-3.5 cw-anim-right"
              >
                <div className="text-center mb-1">
                  <h1 className="text-2xl font-bold tracking-tight">Create your Xongjog ID</h1>
                  <p className={`text-xs mt-1 ${mutedClass}`}>
                    Verify your email once — encryption keys stay private on your device.
                  </p>
                </div>

                <div>
                  <label className={`block text-xs font-semibold mb-1 ${labelClass}`}>
                    Full Name
                  </label>
                  <input
                    type="text"
                    value={regName}
                    onChange={(e) => setRegName(e.target.value)}
                    placeholder="Geetartha Dutta"
                    className={`w-full h-10 px-3.5 rounded-xl border text-base sm:text-sm focus:outline-none transition ${inputClass}`}
                  />
                </div>

                <div>
                  <label className={`flex justify-between text-xs font-semibold mb-1 ${labelClass}`}>
                    <span>Unique Xongjog ID</span>
                    <span className={`text-[11px] font-normal ${mutedClass}`}>
                      letters, numbers, _
                    </span>
                  </label>
                  <div className="relative">
                    <AtSign
                      className={`w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 ${mutedClass}`}
                    />
                    <input
                      type="text"
                      value={regId}
                      onChange={(e) => setRegId(e.target.value)}
                      placeholder="geet_it"
                      autoComplete="username"
                      required
                      className={`w-full h-10 pl-10 pr-3.5 rounded-xl border text-base sm:text-sm focus:outline-none transition ${inputClass}`}
                    />
                  </div>
                </div>

                <div>
                  <label className={`block text-xs font-semibold mb-1 ${labelClass}`}>
                    Email Address
                  </label>
                  <div className="flex gap-2">
                    <div className="relative flex-1 min-w-0">
                      <Mail
                        className={`w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 ${mutedClass}`}
                      />
                      <input
                        type="email"
                        value={regEmail}
                        onChange={(e) => {
                          setRegEmail(e.target.value);
                          if (otpSent) {
                            setOtpSent(false);
                            setRegOtp('');
                            setRegOtpStatus('idle');
                            setRegOtpFeedback('');
                          }
                        }}
                        placeholder="you@gmail.com"
                        autoComplete="email"
                        required
                        className={`w-full h-10 pl-10 pr-3 rounded-xl border text-base sm:text-sm focus:outline-none transition ${inputClass}`}
                      />
                    </div>
                    <button
                      type="button"
                      disabled={otpBusy || otpCooldown > 0 || !regEmail.trim()}
                      onClick={handleSendOtp}
                      className={`h-10 px-4 rounded-xl text-xs font-semibold shrink-0 transition cursor-pointer disabled:opacity-50 ${softPillBtnClass}`}
                    >
                      {otpBusy
                        ? 'Sending...'
                        : otpCooldown > 0
                        ? `${otpCooldown}s`
                        : otpSent
                        ? 'Resend'
                        : 'Send OTP'}
                    </button>
                  </div>
                  {otpNotice && (
                    <p className="mt-1.5 text-[11px] font-medium text-[#0B996E] leading-snug">
                      {otpNotice}
                    </p>
                  )}
                </div>

                {otpSent && (
                  <div className="cw-anim-right">
                    <div className="flex items-center justify-between mb-1">
                      <label className={`text-xs font-semibold ${labelClass}`}>
                        6-Digit Email OTP
                      </label>
                      {renderOtpBadge(regOtpStatus, regOtpFeedback)}
                    </div>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={regOtp}
                      onChange={(e) => {
                        const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
                        setRegOtp(digits);
                        if (digits.length < 6) {
                          setRegOtpStatus('idle');
                          setRegOtpFeedback('');
                        } else {
                          verifyOtpLive('register', regEmail, digits);
                        }
                      }}
                      placeholder="• • • • • •"
                      required
                      className={`w-full h-11 px-3.5 rounded-xl border text-center font-mono text-lg tracking-[0.45em] focus:outline-none transition ${getOtpBoxBorder(
                        regOtpStatus
                      )}`}
                    />
                  </div>
                )}

                <div>
                  <label className={`block text-xs font-semibold mb-1 ${labelClass}`}>
                    Password
                  </label>
                  <div className="relative">
                    <input
                      type={showRegPass ? 'text' : 'password'}
                      value={regPass}
                      onChange={(e) => setRegPass(e.target.value)}
                      placeholder="Create a strong password"
                      autoComplete="new-password"
                      required
                      className={`w-full h-10 px-3.5 pr-11 rounded-xl border text-base sm:text-sm focus:outline-none transition ${inputClass}`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowRegPass((v) => !v)}
                      aria-label="Toggle password visibility"
                      className={`absolute right-3.5 top-1/2 -translate-y-1/2 cursor-pointer ${mutedClass} hover:text-[#0B996E]`}
                    >
                      {showRegPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>

                  <div className="mt-2">
                    <div className="grid grid-cols-4 gap-1.5 mb-1">
                      {[1, 2, 3, 4].map((level) => (
                        <div
                          key={level}
                          className={`h-1 rounded-full transition-colors ${
                            strength >= level
                              ? strengthColors[strength]
                              : isDark
                              ? 'bg-[#262D2D]'
                              : 'bg-[#E5E5DF]'
                          }`}
                        />
                      ))}
                    </div>
                    <p className={`text-[11px] ${mutedClass}`}>
                      Vault Strength:{' '}
                      <span className="font-semibold">{strengthLabels[strength]}</span>
                    </p>
                  </div>
                </div>

                <div>
                  <label
                    className={`flex items-center justify-between text-xs font-semibold mb-1 ${labelClass}`}
                  >
                    <span>Confirm Password</span>
                    {regConfirm && regConfirm === regPass && (
                      <span className="inline-flex items-center gap-1 text-[#0B996E] font-semibold">
                        <CheckCircle2 className="w-3.5 h-3.5" /> Match
                      </span>
                    )}
                  </label>
                  <input
                    type={showRegPass ? 'text' : 'password'}
                    value={regConfirm}
                    onChange={(e) => setRegConfirm(e.target.value)}
                    placeholder="Re-enter password"
                    autoComplete="new-password"
                    required
                    className={`w-full h-10 px-3.5 rounded-xl border text-base sm:text-sm focus:outline-none transition ${inputClass}`}
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className={`w-full h-11 rounded-full font-semibold text-sm flex items-center justify-center gap-2 transition disabled:opacity-50 cursor-pointer mt-2 ${primaryBtnClass}`}
                >
                  {loading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <KeyRound className="w-4 h-4" />
                  )}
                  {loading ? 'Creating Encrypted Vault...' : 'Create Xongjog Account'}
                </button>
              </form>
            ) : (
              /* FORGOT PASSWORD VIEW */
              <form
                key="forgot-form"
                onSubmit={handleResetPassword}
                className="space-y-3.5 cw-anim-right"
              >
                <button
                  type="button"
                  onClick={() => {
                    setView('login');
                    setError('');
                  }}
                  className={`inline-flex items-center gap-1.5 text-xs font-semibold hover:text-[#0B996E] cursor-pointer ${mutedClass}`}
                >
                  <ArrowLeft className="w-3.5 h-3.5" /> Back to Sign In
                </button>

                <div className="text-center">
                  <h1 className="text-2xl font-bold tracking-tight">Reset your password</h1>
                  <p className={`text-xs mt-1 ${mutedClass}`}>
                    Verify your registered email with a 6-digit OTP to set a new password.
                  </p>
                </div>

                <div>
                  <label className={`block text-xs font-semibold mb-1 ${labelClass}`}>
                    Registered Email or Xongjog ID
                  </label>
                  <div className="flex gap-2">
                    <div className="relative flex-1 min-w-0">
                      <Mail
                        className={`w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 ${mutedClass}`}
                      />
                      <input
                        type="text"
                        value={resetIdentifier}
                        onChange={(e) => {
                          setResetIdentifier(e.target.value);
                          if (resetOtpSent) {
                            setResetOtpSent(false);
                            setResetOtp('');
                            setResetOtpStatus('idle');
                            setResetOtpFeedback('');
                          }
                        }}
                        placeholder="you@gmail.com or geet_it"
                        required
                        className={`w-full h-10 pl-10 pr-3 rounded-xl border text-base sm:text-sm focus:outline-none transition ${inputClass}`}
                      />
                    </div>
                    <button
                      type="button"
                      disabled={resetOtpBusy || resetCooldown > 0 || !resetIdentifier.trim()}
                      onClick={handleSendResetOtp}
                      className={`h-10 px-4 rounded-xl text-xs font-semibold shrink-0 transition cursor-pointer disabled:opacity-50 ${softPillBtnClass}`}
                    >
                      {resetOtpBusy
                        ? 'Sending...'
                        : resetCooldown > 0
                        ? `${resetCooldown}s`
                        : resetOtpSent
                        ? 'Resend'
                        : 'Send OTP'}
                    </button>
                  </div>
                  {resetOtpNotice && (
                    <p className="mt-1.5 text-[11px] font-medium text-[#0B996E] leading-snug">
                      {resetOtpNotice}
                    </p>
                  )}
                </div>

                {resetOtpSent && (
                  <div className="space-y-3.5 cw-anim-right">
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className={`text-xs font-semibold ${labelClass}`}>
                          6-Digit Verification OTP
                        </label>
                        {renderOtpBadge(resetOtpStatus, resetOtpFeedback)}
                      </div>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={resetOtp}
                        onChange={(e) => {
                          const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
                          setResetOtp(digits);
                          if (digits.length < 6) {
                            setResetOtpStatus('idle');
                            setResetOtpFeedback('');
                          } else {
                            verifyOtpLive('reset', resetResolvedEmail, digits);
                          }
                        }}
                        placeholder="• • • • • •"
                        required
                        className={`w-full h-11 px-3.5 rounded-xl border text-center font-mono text-lg tracking-[0.45em] focus:outline-none transition ${getOtpBoxBorder(
                          resetOtpStatus
                        )}`}
                      />
                    </div>

                    <div>
                      <label className={`block text-xs font-semibold mb-1 ${labelClass}`}>
                        New Password
                      </label>
                      <div className="relative">
                        <input
                          type={showResetPass ? 'text' : 'password'}
                          value={resetPass}
                          onChange={(e) => setResetPass(e.target.value)}
                          placeholder="Create a new password"
                          autoComplete="new-password"
                          required
                          className={`w-full h-10 px-3.5 pr-11 rounded-xl border text-base sm:text-sm focus:outline-none transition ${inputClass}`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowResetPass((v) => !v)}
                          aria-label="Toggle password visibility"
                          className={`absolute right-3.5 top-1/2 -translate-y-1/2 cursor-pointer ${mutedClass} hover:text-[#0B996E]`}
                        >
                          {showResetPass ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>

                      <div className="mt-2">
                        <div className="grid grid-cols-4 gap-1.5 mb-1">
                          {[1, 2, 3, 4].map((level) => (
                            <div
                              key={level}
                              className={`h-1 rounded-full transition-colors ${
                                resetStrength >= level
                                  ? strengthColors[resetStrength]
                                  : isDark
                                  ? 'bg-[#262D2D]'
                                  : 'bg-[#E5E5DF]'
                              }`}
                            />
                          ))}
                        </div>
                        <p className={`text-[11px] ${mutedClass}`}>
                          Vault Strength:{' '}
                          <span className="font-semibold">{strengthLabels[resetStrength]}</span>
                        </p>
                      </div>
                    </div>

                    <div>
                      <label
                        className={`flex items-center justify-between text-xs font-semibold mb-1 ${labelClass}`}
                      >
                        <span>Confirm New Password</span>
                        {resetConfirm && resetConfirm === resetPass && (
                          <span className="inline-flex items-center gap-1 text-[#0B996E] font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Match
                          </span>
                        )}
                      </label>
                      <input
                        type={showResetPass ? 'text' : 'password'}
                        value={resetConfirm}
                        onChange={(e) => setResetConfirm(e.target.value)}
                        placeholder="Re-enter new password"
                        autoComplete="new-password"
                        required
                        className={`w-full h-10 px-3.5 rounded-xl border text-base sm:text-sm focus:outline-none transition ${inputClass}`}
                      />
                    </div>

                    <div
                      className={`p-3 rounded-2xl border text-[11px] flex items-start gap-2 leading-relaxed ${
                        isDark
                          ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                          : 'bg-[#FAF9F3] border-[#E7DFC6] text-[#524B38]'
                      }`}
                    >
                      <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                      <span>
                        Zero-Knowledge Vault: Resetting a forgotten password generates a fresh
                        RSA-2048 key pair for new messages.
                      </span>
                    </div>

                    <button
                      type="submit"
                      disabled={loading}
                      className={`w-full h-11 rounded-full font-semibold text-sm flex items-center justify-center gap-2 transition disabled:opacity-50 cursor-pointer ${primaryBtnClass}`}
                    >
                      {loading ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <KeyRound className="w-4 h-4" />
                      )}
                      {loading ? 'Updating Vault...' : 'Reset Password & Sign In'}
                    </button>
                  </div>
                )}
              </form>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className={`mt-4 p-3 rounded-xl border text-xs flex items-start gap-2 ${
                isDark
                  ? 'bg-red-950/70 border-red-500/40 text-red-200'
                  : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-500" />
              <span>{error}</span>
            </div>
          )}
        </div>
      </main>

      {/* Clean Encrypted Footer */}
      <footer
        className={`w-full text-center text-[11px] font-medium flex items-center justify-center gap-1.5 ${mutedClass}`}
      >
        <ShieldCheck className="w-3.5 h-3.5 text-[#0B996E]" />
        <span>End-to-end encrypted with RSA-2048 &amp; AES-256-GCM</span>
      </footer>
    </div>
  );
}