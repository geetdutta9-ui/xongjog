import React, { useState, useEffect, useCallback, useRef } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  Shield,
  Lock,
  Users,
  MessageSquare,
  Radio,
  Search,
  RefreshCw,
  LogOut,
  Eye,
  EyeOff,
  AlertCircle,
  Loader2,
  CheckCircle2,
  Ban,
  Trash2,
  ArrowLeft,
  Sun,
  Moon,
  Monitor,
  Fingerprint,
  Terminal,
  PauseCircle,
  PlayCircle,
  Flag,
  ShieldCheck
} from 'lucide-react';
import XongjogLogo from '../components/XongjogLogo';

interface AdminProfile {
  id?: string | number;
  _id?: string;
  username: string;
  displayName?: string;
  role: string;
}

interface ManagedUser {
  id?: string | number;
  _id?: string;
  username: string;
  displayName?: string;
  role: 'user' | 'admin';
  status?: 'active' | 'suspended';
  isBanned?: boolean;
  online?: boolean;
  isOnline?: boolean;
  keyFingerprint?: string;
  createdAt?: string;
}

interface AdminStats {
  totalUsers: number;
  onlineUsers: number;
  totalMessages: number;
  totalGroups: number;
}

interface AuditEntry {
  id?: string | number;
  _id?: string;
  event: string;
  actor?: string;
  details?: string;
  createdAt: string;
}

interface EncryptedRecord {
  id: number;
  packet_id: string;
  chat_type: string;
  sender: string;
  receiver: string;
  seq_num: number;
  msg_kind: string;
  iv: string;
  ciphertext: string;
  sha256_hash: string;
  was_tampered?: boolean;
  created_at: string;
}

interface AdminReportItem {
  id: number;
  reporter_username: string;
  target_type: 'user' | 'group' | 'room';
  target_id: string;
  target_label: string;
  category: string;
  details: string;
  packet_id?: string | null;
  evidence_verified?: boolean;
  status: string;
  auto_action?: string;
  unique_count?: number;
  created_at: string;
}

interface SnifferFrame {
  timestamp: string;
  type: string;
  packetId?: string;
  sender?: string;
  receiver?: string;
  summary?: string;
}

type ThemeMode = 'light' | 'dark' | 'system';

const THEME_STORAGE_KEY = 'xongjog_theme';

const BREVO_LIGHT_CANVAS: React.CSSProperties = {
  backgroundColor: '#FAF9F5',
  backgroundImage: 'radial-gradient(rgba(11, 153, 110, 0.08) 1px, transparent 1px)',
  backgroundSize: '24px 24px'
};

const BREVO_DARK_CANVAS: React.CSSProperties = {
  backgroundColor: '#101414',
  backgroundImage: 'radial-gradient(rgba(16, 185, 129, 0.09) 1px, transparent 1px)',
  backgroundSize: '24px 24px'
};

export default function AdminPage() {
  const [token, setToken] = useState<string | null>(() =>
    sessionStorage.getItem('cw_admin_token')
  );
  const [adminUser, setAdminUser] = useState<AdminProfile | null>(() => {
    const raw = sessionStorage.getItem('cw_admin_user');
    return raw ? JSON.parse(raw) : null;
  });

  // Theme State (synced with Xongjog main app)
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
  const canvasStyle = isDark ? BREVO_DARK_CANVAS : BREVO_LIGHT_CANVAS;

  const cycleTheme = () => {
    setThemeMode((prev) => (prev === 'light' ? 'dark' : prev === 'dark' ? 'system' : 'light'));
  };

  // Admin Login State
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState('');

  // Dashboard State
  const [tab, setTab] = useState<'users' | 'reports' | 'packets' | 'audit' | 'sniffer'>('users');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended' | 'online'>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [dashError, setDashError] = useState('');
  const [stats, setStats] = useState<AdminStats>({
    totalUsers: 0,
    onlineUsers: 0,
    totalMessages: 0,
    totalGroups: 0
  });
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [reports, setReports] = useState<AdminReportItem[]>([]);
  const [logs, setLogs] = useState<AuditEntry[]>([]);
  const [records, setRecords] = useState<EncryptedRecord[]>([]);

  // Live SOC Sniffer & MITM Simulator State
  const socketRef = useRef<Socket | null>(null);
  const [snifferFrames, setSnifferFrames] = useState<SnifferFrame[]>([]);
  const [holdMode, setHoldMode] = useState(false);
  const [heldPackets, setHeldPackets] = useState<
    { packetId: string; sender: string; receiver: string; seqNum: number; ciphertext: string }[]
  >([]);

  const fetchAdminData = useCallback(async (authToken: string) => {
    setLoading(true);
    setDashError('');
    const headers = { Authorization: `Bearer ${authToken}` };

    try {
      const [statsRes, usersRes, reportsRes, logsRes, auditRes] = await Promise.allSettled([
        fetch('/api/admin/stats', { headers }),
        fetch('/api/admin/users', { headers }),
        fetch('/api/admin/reports', { headers }),
        fetch('/api/admin/logs', { headers }),
        fetch('/api/admin/audit', { headers })
      ]);

      if (statsRes.status === 'fulfilled' && statsRes.value.ok) {
        const s = await statsRes.value.json();
        setStats({
          totalUsers: s.totalUsers ?? s.users ?? 0,
          onlineUsers: s.onlineUsers ?? s.online ?? 0,
          totalMessages: s.totalMessages ?? s.messages ?? 0,
          totalGroups: s.totalGroups ?? s.groups ?? 0
        });
      }

      if (usersRes.status === 'fulfilled' && usersRes.value.ok) {
        const u = await usersRes.value.json();
        const rawList: ManagedUser[] = Array.isArray(u) ? u : u.users ?? [];
        setUsers(
          rawList.map((item) => ({
            ...item,
            status: item.status || (item.isBanned ? 'suspended' : 'active'),
            online: Boolean(item.online ?? item.isOnline)
          }))
        );
      }

      if (reportsRes.status === 'fulfilled' && reportsRes.value.ok) {
        const r = await reportsRes.value.json();
        setReports(Array.isArray(r.reports) ? r.reports : []);
      }

      if (logsRes.status === 'fulfilled' && logsRes.value.ok) {
        const l = await logsRes.value.json();
        setLogs(Array.isArray(l) ? l : l.logs ?? []);
      }

      if (auditRes.status === 'fulfilled' && auditRes.value.ok) {
        const a = await auditRes.value.json();
        setRecords(Array.isArray(a.records) ? a.records : []);
      }
    } catch {
      setDashError('Failed to synchronize admin telemetry from server.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!token) return;
    fetchAdminData(token);
    const timer = window.setInterval(() => fetchAdminData(token), 15000);
    return () => window.clearInterval(timer);
  }, [token, fetchAdminData]);

  // Connect Admin SOC Socket for Real-Time Sniffer, Presence & Incoming Reports
  useEffect(() => {
    if (!token || !adminUser) return;
    const socket = io({
      auth: { token },
      transports: ['websocket']
    });
    socketRef.current = socket;

    socket.on('mitm_status', ({ holdMode: hm }: { holdMode: boolean }) => {
      setHoldMode(Boolean(hm));
    });

    socket.on('sniffer_event', (ev: SnifferFrame) => {
      setSnifferFrames((prev) => [ev, ...prev.slice(0, 49)]);
    });

    socket.on('reports_updated', () => {
      fetchAdminData(token);
    });

    socket.on(
      'sniffer_packet_held',
      (pkt: {
        packetId: string;
        sender: string;
        receiver: string;
        seqNum: number;
        ciphertext: string;
      }) => {
        setHeldPackets((prev) => [pkt, ...prev]);
      }
    );

    socket.on(
      'presence_update',
      ({ username: uname, online }: { username: string; online: boolean }) => {
        setUsers((prev) =>
          prev.map((u) => (u.username === uname ? { ...u, online, isOnline: online } : u))
        );
      }
    );

    return () => {
      socket.disconnect();
    };
  }, [token, adminUser, fetchAdminData]);

  async function handleAdminLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    setAuthLoading(true);

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Authentication failed');

      if (data.user?.role !== 'admin') {
        throw new Error('Access denied: Administrator privileges required.');
      }

      sessionStorage.setItem('cw_admin_token', data.token);
      sessionStorage.setItem('cw_admin_user', JSON.stringify(data.user));
      setToken(data.token);
      setAdminUser(data.user);
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : 'Unable to sign in');
    } finally {
      setAuthLoading(false);
    }
  }

  function handleLogout() {
    sessionStorage.removeItem('cw_admin_token');
    sessionStorage.removeItem('cw_admin_user');
    setToken(null);
    setAdminUser(null);
  }

  async function handleToggleStatus(target: ManagedUser) {
    if (!token) return;
    const nextStatus = target.status === 'suspended' ? 'active' : 'suspended';
    const nextBanned = nextStatus === 'suspended';

    setUsers((prev) =>
      prev.map((u) =>
        u.username === target.username
          ? { ...u, status: nextStatus, isBanned: nextBanned }
          : u
      )
    );

    try {
      await fetch(`/api/admin/users/${encodeURIComponent(target.username)}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ status: nextStatus, isBanned: nextBanned })
      });
      fetchAdminData(token);
    } catch {
      fetchAdminData(token);
    }
  }

  async function handleDeleteUser(target: ManagedUser) {
    if (!token) return;
    if (!window.confirm(`Permanently delete @${target.username} and revoke their access?`)) {
      return;
    }

    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(target.username)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        setUsers((prev) => prev.filter((u) => u.username !== target.username));
        fetchAdminData(token);
      } else {
        const err = await res.json().catch(() => ({}));
        setDashError(err.error || 'Could not delete user.');
      }
    } catch {
      setDashError('Could not delete user.');
    }
  }

  async function handleResolveReport(reportId: number, action: 'confirm_ban' | 'dismiss_false') {
    if (!token) return;
    try {
      const res = await fetch(`/api/admin/reports/${reportId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ action })
      });
      if (res.ok) {
        fetchAdminData(token);
      }
    } catch {
      setDashError('Failed to update report status.');
    }
  }

  const cardSurface = isDark
    ? 'bg-[#151919] border-[#242B2B]'
    : 'bg-white border-[#E7E7E1]';
  const subSurface = isDark
    ? 'bg-[#0E1111] border-[#252C2C]'
    : 'bg-[#FAF9F5] border-[#E7E7E1]';
  const borderClass = isDark ? 'border-[#242B2B]' : 'border-[#EAEAE4]';
  const textPrimary = isDark ? 'text-zinc-100' : 'text-[#1B1B1B]';
  const textMuted = isDark ? 'text-zinc-400' : 'text-[#64686E]';
  const iconBtn = isDark
    ? 'bg-[#1B2121] border-[#2A3232] text-zinc-300 hover:text-white hover:border-[#0B996E]/60'
    : 'bg-[#F5F5F0] border-[#E5E5DF] text-[#3F434A] hover:text-[#1B1B1B] hover:bg-[#ECECE5]';

  // 1. XONGJOG EMERALD ADMIN LOGIN GATE (Matches AuthPage.tsx)
  if (!token || !adminUser) {
    return (
      <div
        className={`min-h-screen w-full overflow-x-clip overflow-y-auto touch-pan-y flex flex-col justify-between px-3 py-4 sm:px-8 sm:py-6 pb-20 sm:pb-10 transition-colors duration-300 ${
          isDark ? 'bg-[#0E1111] text-zinc-100' : 'bg-[#F7F7F3] text-[#1B1B1B]'
        }`}
      >
        <header className="w-full max-w-5xl mx-auto flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <XongjogLogo />
            <div className="leading-tight min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-base sm:text-lg tracking-tight text-[#0B996E] truncate">
                  Xongjog
                </span>
                <span
                  className={`text-[10px] sm:text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${
                    isDark
                      ? 'bg-[#1D2424] text-emerald-300 border border-[#2B3535]'
                      : 'bg-[#EFECE1] text-[#524B38]'
                  }`}
                >
                  সংযোগ
                </span>
              </div>
              <p className={`text-[10px] font-medium truncate ${textMuted}`}>
                by Geetartha
              </p>
            </div>
          </div>

          <div
            className={`inline-flex items-center p-1 rounded-full border shrink-0 ${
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
                  className={`px-2.5 sm:px-3 py-1.5 rounded-full text-[11px] font-semibold flex items-center gap-1.5 transition cursor-pointer ${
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

        <main className="w-full max-w-[440px] mx-auto my-6 shrink-0">
          <div
            className={`w-full rounded-3xl border p-5 sm:p-8 transition-colors ${
              isDark
                ? 'bg-[#151919] border-[#252B2B] shadow-2xl shadow-black/40'
                : 'bg-white border-[#E7E7E1] shadow-[0_8px_30px_rgba(27,27,27,0.05)]'
            }`}
          >
            <div className="text-center mb-5">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-semibold mb-2 bg-[#0B996E]/15 text-[#0B996E]">
                <Shield className="w-3.5 h-3.5" /> Zero-Knowledge Control Plane
              </div>
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
                Admin Console
              </h1>
              <p className={`text-xs mt-1 ${textMuted}`}>
                Sign in with administrator credentials to monitor metadata and safety reports.
              </p>
            </div>

            <form onSubmit={handleAdminLogin} className="space-y-3.5">
              <div>
                <label className={`block text-xs font-semibold mb-1 ${isDark ? 'text-zinc-300' : 'text-[#2F3136]'}`}>
                  Admin Username
                </label>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="admin"
                  autoComplete="username"
                  required
                  className={`w-full h-11 px-3.5 rounded-xl border text-sm focus:outline-none focus:border-[#0B996E] ${subSurface} ${textPrimary}`}
                />
              </div>

              <div>
                <label className={`block text-xs font-semibold mb-1 ${isDark ? 'text-zinc-300' : 'text-[#2F3136]'}`}>
                  Password
                </label>
                <div className="relative">
                  <input
                    type={showPass ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter admin password"
                    autoComplete="current-password"
                    required
                    className={`w-full h-11 px-3.5 pr-11 rounded-xl border text-sm focus:outline-none focus:border-[#0B996E] ${subSurface} ${textPrimary}`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass((p) => !p)}
                    aria-label="Toggle password visibility"
                    className={`absolute right-3.5 top-1/2 -translate-y-1/2 cursor-pointer ${textMuted} hover:text-[#0B996E]`}
                  >
                    {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={authLoading}
                className={`w-full h-11 rounded-full font-semibold text-sm flex items-center justify-center gap-2 transition disabled:opacity-50 cursor-pointer mt-2 ${
                  isDark
                    ? 'bg-[#0B996E] hover:bg-[#0EA97A] text-white'
                    : 'bg-[#1B1B1B] hover:bg-[#313131] text-white'
                }`}
              >
                {authLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Lock className="w-4 h-4" />
                )}
                {authLoading ? 'Verifying Credentials...' : 'Sign In to Admin Console'}
              </button>
            </form>

            {authError && (
              <div
                role="alert"
                className={`mt-4 p-3 rounded-xl border text-xs flex items-start gap-2 ${
                  isDark
                    ? 'bg-red-950/70 border-red-500/40 text-red-200'
                    : 'bg-red-50 border-red-200 text-red-700'
                }`}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-500" />
                <span>{authError}</span>
              </div>
            )}

            <div
              className={`mt-5 pt-4 border-t flex items-center justify-between text-xs ${borderClass} ${textMuted}`}
            >
              <a
                href="/"
                className="inline-flex items-center gap-1.5 font-semibold text-[#0B996E] hover:underline"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Back to User Portal
              </a>
              <span className="font-mono text-[11px]">Metadata Only</span>
            </div>
          </div>
        </main>

        <footer
          className={`w-full text-center text-[11px] font-medium flex items-center justify-center gap-1.5 pb-2 shrink-0 ${textMuted}`}
        >
          <ShieldCheck className="w-3.5 h-3.5 text-[#0B996E] shrink-0" />
          <span>End-to-end encrypted with RSA-2048 &amp; AES-256-GCM</span>
        </footer>
      </div>
    );
  }

  // 2. XONGJOG EMERALD ADMIN DASHBOARD
  const filteredUsers = users.filter((u) => {
    const matchesQuery =
      u.username.toLowerCase().includes(search.toLowerCase()) ||
      (u.displayName || '').toLowerCase().includes(search.toLowerCase());
    if (!matchesQuery) return false;
    if (statusFilter === 'active') return u.status !== 'suspended';
    if (statusFilter === 'suspended') return u.status === 'suspended';
    if (statusFilter === 'online') return Boolean(u.online);
    return true;
  });

  const liveOnlineCount = users.filter((u) => u.role !== 'admin' && u.online).length;
  const openReportsCount = reports.filter((r) => r.status === 'open').length;

  return (
    <div
      style={canvasStyle}
      className={`fixed inset-0 overflow-y-auto overflow-x-hidden transition-colors duration-300 ${
        isDark ? 'text-zinc-100' : 'text-[#1B1B1B]'
      }`}
    >
      <header
        className={`sticky top-0 z-20 px-4 sm:px-6 py-3.5 border-b backdrop-blur-md ${
          isDark ? 'bg-[#151919]/90 border-[#242B2B]' : 'bg-white/90 border-[#E7E7E1]'
        }`}
      >
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <XongjogLogo />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="font-bold text-base tracking-tight text-[#0B996E] truncate">
                  Xongjog Admin Console
                </h1>
                <span
                  className={`hidden sm:inline-block text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                    isDark
                      ? 'bg-[#1F2727] text-emerald-300'
                      : 'bg-[#EFECE1] text-[#524B38]'
                  }`}
                >
                  সংযোগ SOC
                </span>
              </div>
              <p className={`text-[11px] font-mono truncate ${textMuted}`}>
                Signed in as @{adminUser.username} • Zero-Knowledge Enforced
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={cycleTheme}
              title={`Theme: ${themeMode.toUpperCase()}`}
              className={`w-9 h-9 rounded-full border flex items-center justify-center cursor-pointer transition ${iconBtn}`}
            >
              {themeMode === 'light' ? (
                <Sun className="w-4 h-4 text-amber-500" />
              ) : themeMode === 'dark' ? (
                <Moon className="w-4 h-4 text-emerald-400" />
              ) : (
                <Monitor className="w-4 h-4 text-[#5B5CE6]" />
              )}
            </button>
            <button
              type="button"
              onClick={() => fetchAdminData(token)}
              className={`h-9 px-3.5 rounded-full border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition ${iconBtn}`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#0B996E]' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="h-9 px-3.5 rounded-full bg-red-500/15 hover:bg-red-600 text-red-500 hover:text-white border border-red-500/30 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto p-4 sm:p-6 pb-20 space-y-6">
        {/* Zero-Knowledge Notice */}
        <div
          className={`p-4 rounded-2xl border flex items-center gap-3 text-xs ${
            isDark
              ? 'bg-[#0B996E]/15 border-[#0B996E]/35 text-emerald-200'
              : 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]'
          }`}
        >
          <Shield className="w-4 h-4 text-[#0B996E] shrink-0" />
          <span>
            <strong>Zero-Knowledge Guarantee:</strong> All direct messages, group chats,
            and P2P file streams remain encrypted end-to-end (RSA-2048 + AES-256-GCM).
            Automated moderation enforces 5+ community reports and verified critical alerts.
          </span>
        </div>

        {dashError && (
          <div className="p-3 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-500 text-xs">
            {dashError}
          </div>
        )}

        {/* KPI Cards */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className={`p-5 rounded-2xl border shadow-2xs ${cardSurface}`}>
            <div className={`flex items-center justify-between text-xs ${textMuted}`}>
              <span>Registered Identities</span>
              <Users className="w-4 h-4 text-[#0B996E]" />
            </div>
            <p className={`text-2xl sm:text-3xl font-bold mt-2 ${textPrimary}`}>
              {users.length || stats.totalUsers}
            </p>
          </div>

          <div className={`p-5 rounded-2xl border shadow-2xs ${cardSurface}`}>
            <div className={`flex items-center justify-between text-xs ${textMuted}`}>
              <span>Active Connections</span>
              <Radio className="w-4 h-4 text-emerald-500" />
            </div>
            <p className={`text-2xl sm:text-3xl font-bold mt-2 text-[#0B996E]`}>
              {liveOnlineCount || stats.onlineUsers}
            </p>
          </div>

          <div className={`p-5 rounded-2xl border shadow-2xs ${cardSurface}`}>
            <div className={`flex items-center justify-between text-xs ${textMuted}`}>
              <span>Encrypted Packets</span>
              <MessageSquare className="w-4 h-4 text-[#5B5CE6]" />
            </div>
            <p className={`text-2xl sm:text-3xl font-bold mt-2 ${textPrimary}`}>
              {stats.totalMessages}
            </p>
          </div>

          <div className={`p-5 rounded-2xl border shadow-2xs ${cardSurface}`}>
            <div className={`flex items-center justify-between text-xs ${textMuted}`}>
              <span>Safety Reports</span>
              <Flag className="w-4 h-4 text-amber-500" />
            </div>
            <p className="text-2xl sm:text-3xl font-bold mt-2 text-amber-500">
              {reports.length}
            </p>
          </div>
        </section>

        {/* Navigation Tabs & Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <div className={`flex gap-1 p-1 rounded-2xl border ${cardSurface}`}>
              {(
                [
                  { id: 'users', label: `Users (${users.length})` },
                  {
                    id: 'reports',
                    label: openReportsCount > 0 ? `Reports (${openReportsCount} open)` : `Reports (${reports.length})`
                  },
                  { id: 'packets', label: `Ciphertext Audit (${records.length})` },
                  { id: 'audit', label: `Security Logs (${logs.length})` },
                  { id: 'sniffer', label: 'Live SOC Sniffer' }
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer transition ${
                    tab === item.id
                      ? 'bg-[#0B996E] text-white shadow-xs'
                      : `${textMuted} hover:text-[#0B996E]`
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {tab === 'users' && (
              <div className={`flex gap-1 p-1 rounded-2xl border text-xs ${cardSurface}`}>
                {(['all', 'online', 'active', 'suspended'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setStatusFilter(f)}
                    className={`px-3 py-1.5 rounded-xl capitalize cursor-pointer transition ${
                      statusFilter === f
                        ? isDark
                          ? 'bg-[#0B996E]/20 text-emerald-300 font-semibold'
                          : 'bg-[#DCFCE7] text-[#065F46] font-semibold'
                        : textMuted
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            )}
          </div>

          {tab === 'users' && (
            <div className="relative w-full sm:w-72">
              <Search
                className={`w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 ${textMuted}`}
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search @username or name..."
                className={`w-full h-10 pl-9 pr-3 rounded-full border text-xs focus:outline-none focus:border-[#0B996E] ${cardSurface} ${textPrimary}`}
              />
            </div>
          )}
        </div>

        {/* TAB 1: USERS TABLE */}
        {tab === 'users' && (
          <section className={`rounded-3xl border overflow-x-auto shadow-2xs ${cardSurface}`}>
            <table className="w-full text-left text-xs">
              <thead
                className={`uppercase font-mono border-b ${borderClass} ${
                  isDark ? 'bg-[#0E1111] text-zinc-400' : 'bg-[#FAF9F5] text-[#64686E]'
                }`}
              >
                <tr>
                  <th className="px-5 py-3.5">Identity</th>
                  <th className="px-5 py-3.5">RSA-2048 Key</th>
                  <th className="px-5 py-3.5">Status</th>
                  <th className="px-5 py-3.5">Joined</th>
                  <th className="px-5 py-3.5 text-right">Controls</th>
                </tr>
              </thead>
              <tbody className={`divide-y ${isDark ? 'divide-[#242B2B]' : 'divide-[#EAEAE4]'}`}>
                {filteredUsers.length === 0 ? (
                  <tr>
                    <td colSpan={5} className={`px-5 py-10 text-center ${textMuted}`}>
                      {loading ? 'Loading directory...' : 'No user accounts match this filter.'}
                    </td>
                  </tr>
                ) : (
                  filteredUsers.map((u) => {
                    const uid = u.id || u._id || u.username;
                    const suspended = u.status === 'suspended';
                    return (
                      <tr
                        key={uid}
                        className={isDark ? 'hover:bg-white/[0.02]' : 'hover:bg-[#FAF9F5]'}
                      >
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-2.5">
                            <div
                              className={`relative w-9 h-9 rounded-full flex items-center justify-center font-bold text-xs shrink-0 ${
                                isDark
                                  ? 'bg-[#1D2A26] text-emerald-300'
                                  : 'bg-[#DCFCE7] text-[#065F46]'
                              }`}
                            >
                              {(u.displayName || u.username).charAt(0).toUpperCase()}
                              <span
                                className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2 ${
                                  isDark ? 'border-[#151919]' : 'border-white'
                                } ${u.online ? 'bg-[#0B996E]' : 'bg-zinc-400'}`}
                              />
                            </div>
                            <div>
                              <div className={`font-semibold ${textPrimary}`}>
                                {u.displayName || u.username}{' '}
                                {u.role === 'admin' && (
                                  <span className="ml-1 px-1.5 py-0.5 rounded-full bg-[#EFECE1] text-[#524B38] text-[9px] font-bold">
                                    ADMIN
                                  </span>
                                )}
                              </div>
                              <div className={`font-mono text-[11px] ${textMuted}`}>
                                @{u.username} • {u.online ? 'Online' : 'Offline'}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className={`px-5 py-3.5 font-mono text-[11px] ${textMuted}`}>
                          <span className="inline-flex items-center gap-1">
                            <Fingerprint className="w-3.5 h-3.5 text-[#0B996E]" />
                            {u.keyFingerprint || 'VERIFIED'}
                          </span>
                        </td>
                        <td className="px-5 py-3.5">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-semibold ${
                              suspended
                                ? 'bg-red-500/15 text-red-500'
                                : 'bg-[#0B996E]/15 text-[#0B996E]'
                            }`}
                          >
                            {suspended ? (
                              <Ban className="w-3 h-3" />
                            ) : (
                              <CheckCircle2 className="w-3 h-3" />
                            )}
                            {suspended ? 'Suspended' : 'Active'}
                          </span>
                        </td>
                        <td className={`px-5 py-3.5 ${textMuted}`}>
                          {u.createdAt ? new Date(u.createdAt).toLocaleDateString() : '—'}
                        </td>
                        <td className="px-5 py-3.5 text-right space-x-2">
                          {u.role !== 'admin' && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleToggleStatus(u)}
                                className={`px-3 py-1.5 rounded-full border text-xs font-semibold cursor-pointer transition ${iconBtn}`}
                              >
                                {suspended ? 'Restore' : 'Suspend'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteUser(u)}
                                aria-label={`Delete ${u.username}`}
                                className="p-2 rounded-full bg-red-500/10 hover:bg-red-600 text-red-500 hover:text-white cursor-pointer align-middle transition"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </section>
        )}

        {/* TAB 2: AUTOMATED TIERED REPORTS QUEUE */}
        {tab === 'reports' && (
          <section className={`rounded-3xl border overflow-x-auto shadow-2xs ${cardSurface}`}>
            <table className="w-full text-left text-xs">
              <thead
                className={`uppercase font-mono border-b ${borderClass} ${
                  isDark ? 'bg-[#0E1111] text-zinc-400' : 'bg-[#FAF9F5] text-[#64686E]'
                }`}
              >
                <tr>
                  <th className="px-5 py-3.5">Target</th>
                  <th className="px-5 py-3.5">Category &amp; Proof</th>
                  <th className="px-5 py-3.5">Reporter &amp; Count</th>
                  <th className="px-5 py-3.5">Auto Action</th>
                  <th className="px-5 py-3.5 text-right">Resolution</th>
                </tr>
              </thead>
              <tbody className={`divide-y ${isDark ? 'divide-[#242B2B]' : 'divide-[#EAEAE4]'}`}>
                {reports.length === 0 ? (
                  <tr>
                    <td colSpan={5} className={`px-5 py-10 text-center ${textMuted}`}>
                      No community or critical reports submitted yet.
                    </td>
                  </tr>
                ) : (
                  reports.map((rpt) => {
                    const isCritical = ['csam', 'severe_threat'].includes(rpt.category);
                    return (
                      <tr key={rpt.id} className={isCritical ? 'bg-red-500/[0.04]' : ''}>
                        <td className="px-5 py-3.5">
                          <div className="font-semibold">
                            {rpt.target_label || rpt.target_id}
                          </div>
                          <div className={`font-mono text-[10px] uppercase ${textMuted}`}>
                            {rpt.target_type} • {rpt.target_id}
                          </div>
                        </td>
                        <td className="px-5 py-3.5 space-y-1">
                          <span
                            className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              isCritical
                                ? 'bg-red-500/15 text-red-500'
                                : 'bg-amber-500/15 text-amber-600'
                            }`}
                          >
                            {rpt.category}
                          </span>
                          {rpt.evidence_verified && (
                            <div className="flex items-center gap-1 text-[10px] font-mono text-[#0B996E]">
                              <ShieldCheck className="w-3 h-3" /> Packet Verified
                            </div>
                          )}
                          {rpt.details && (
                            <div className={`text-[11px] max-w-xs truncate ${textMuted}`}>
                              {rpt.details}
                            </div>
                          )}
                        </td>
                        <td className="px-5 py-3.5 font-mono text-[11px]">
                          <div>By @{rpt.reporter_username}</div>
                          <div className="text-[#0B996E] font-semibold">
                            {rpt.unique_count || 1} / 5 unique reports
                          </div>
                        </td>
                        <td className="px-5 py-3.5 font-mono text-[11px]">
                          <span className="px-2 py-0.5 rounded-full bg-slate-500/15">
                            {rpt.auto_action || 'NONE'}
                          </span>
                        </td>
                        <td className="px-5 py-3.5 text-right space-x-2">
                          {rpt.status === 'dismissed' ? (
                            <span className={`font-mono text-[11px] ${textMuted}`}>
                              Dismissed (False)
                            </span>
                          ) : rpt.status === 'resolved' ? (
                            <span className="font-mono text-[11px] text-[#0B996E] font-semibold">
                              Enforced
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => handleResolveReport(rpt.id, 'confirm_ban')}
                                className="px-3 py-1.5 rounded-full bg-red-600 hover:bg-red-700 text-white text-[11px] font-semibold cursor-pointer"
                              >
                                Confirm Ban
                              </button>
                              <button
                                type="button"
                                onClick={() => handleResolveReport(rpt.id, 'dismiss_false')}
                                className={`px-3 py-1.5 rounded-full border text-[11px] font-semibold cursor-pointer ${iconBtn}`}
                              >
                                False Report
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </section>
        )}

        {/* TAB 3: ZERO-KNOWLEDGE CIPHERTEXT AUDIT */}
        {tab === 'packets' && (
          <section className={`rounded-3xl border overflow-x-auto shadow-2xs ${cardSurface}`}>
            <table className="w-full text-left text-xs">
              <thead
                className={`uppercase font-mono border-b ${borderClass} ${
                  isDark ? 'bg-[#0E1111] text-zinc-400' : 'bg-[#FAF9F5] text-[#64686E]'
                }`}
              >
                <tr>
                  <th className="px-5 py-3.5">Route</th>
                  <th className="px-5 py-3.5">Seq</th>
                  <th className="px-5 py-3.5">AES-256-GCM Ciphertext (Unreadable)</th>
                  <th className="px-5 py-3.5">SHA-256 Integrity</th>
                </tr>
              </thead>
              <tbody className={`divide-y ${isDark ? 'divide-[#242B2B]' : 'divide-[#EAEAE4]'}`}>
                {records.length === 0 ? (
                  <tr>
                    <td colSpan={4} className={`px-5 py-10 text-center ${textMuted}`}>
                      No encrypted packets stored yet.
                    </td>
                  </tr>
                ) : (
                  records.map((r) => (
                    <tr key={r.id || r.packet_id}>
                      <td className="px-5 py-3.5 font-mono">
                        <span className="text-[#0B996E] font-semibold">@{r.sender}</span> →{' '}
                        <span>{r.chat_type === 'group' ? `group:${r.receiver}` : `@${r.receiver}`}</span>
                      </td>
                      <td className="px-5 py-3.5 font-mono">#{r.seq_num}</td>
                      <td className={`px-5 py-3.5 font-mono text-[11px] max-w-xs truncate ${textMuted}`}>
                        {r.ciphertext}
                      </td>
                      <td className="px-5 py-3.5 font-mono text-[11px] text-[#5B5CE6]">
                        {r.sha256_hash?.slice(0, 18)}...
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </section>
        )}

        {/* TAB 4: SECURITY AUDIT LOGS */}
        {tab === 'audit' && (
          <section className={`rounded-3xl border overflow-x-auto shadow-2xs ${cardSurface}`}>
            <table className="w-full text-left text-xs">
              <thead
                className={`uppercase font-mono border-b ${borderClass} ${
                  isDark ? 'bg-[#0E1111] text-zinc-400' : 'bg-[#FAF9F5] text-[#64686E]'
                }`}
              >
                <tr>
                  <th className="px-5 py-3.5">Event</th>
                  <th className="px-5 py-3.5">Actor</th>
                  <th className="px-5 py-3.5">Metadata</th>
                  <th className="px-5 py-3.5">Timestamp</th>
                </tr>
              </thead>
              <tbody className={`divide-y ${isDark ? 'divide-[#242B2B]' : 'divide-[#EAEAE4]'}`}>
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={4} className={`px-5 py-10 text-center ${textMuted}`}>
                      No audit events recorded yet.
                    </td>
                  </tr>
                ) : (
                  logs.map((entry, idx) => (
                    <tr key={entry.id || entry._id || idx}>
                      <td className="px-5 py-3.5 font-mono font-semibold text-[#0B996E]">
                        {entry.event}
                      </td>
                      <td className="px-5 py-3.5 font-mono">@{entry.actor || 'system'}</td>
                      <td className="px-5 py-3.5">{entry.details || '—'}</td>
                      <td className={`px-5 py-3.5 ${textMuted}`}>
                        {new Date(entry.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </section>
        )}

        {/* TAB 5: LIVE SOC PACKET SNIFFER & MITM LAB */}
        {tab === 'sniffer' && (
          <section className={`rounded-3xl border p-5 space-y-4 shadow-2xs ${cardSurface}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-[#0B996E]" />
                <h2 className="font-bold text-sm">Real-Time WebSocket Relay Sniffer</h2>
              </div>
              <button
                type="button"
                onClick={() =>
                  socketRef.current?.emit('mitm_set_hold', { enabled: !holdMode })
                }
                className={`h-9 px-4 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition ${
                  holdMode
                    ? 'bg-amber-500 text-white'
                    : 'bg-[#0B996E] hover:bg-[#0EA97A] text-white'
                }`}
              >
                {holdMode ? (
                  <>
                    <PauseCircle className="w-4 h-4" /> MITM Intercept Hold: ON
                  </>
                ) : (
                  <>
                    <PlayCircle className="w-4 h-4" /> Enable MITM Intercept Hold
                  </>
                )}
              </button>
            </div>

            {heldPackets.length > 0 && (
              <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 space-y-2">
                <div className="text-xs font-bold text-amber-600">
                  Held Packets ({heldPackets.length})
                </div>
                {heldPackets.map((pkt) => (
                  <div
                    key={pkt.packetId}
                    className={`p-3 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs ${subSurface}`}
                  >
                    <span className="font-mono">
                      Frame #{pkt.seqNum}: @{pkt.sender} → @{pkt.receiver}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          socketRef.current?.emit('mitm_release_packet', {
                            packetId: pkt.packetId
                          });
                          setHeldPackets((prev) =>
                            prev.filter((p) => p.packetId !== pkt.packetId)
                          );
                        }}
                        className="px-3 py-1 rounded-full bg-[#0B996E] text-white font-semibold cursor-pointer"
                      >
                        Forward Clean
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          socketRef.current?.emit('mitm_release_packet', {
                            packetId: pkt.packetId,
                            tamperedCiphertext: `${pkt.ciphertext.slice(0, -4)}XXXX`
                          });
                          setHeldPackets((prev) =>
                            prev.filter((p) => p.packetId !== pkt.packetId)
                          );
                        }}
                        className="px-3 py-1 rounded-full bg-amber-600 text-white font-semibold cursor-pointer"
                      >
                        Tamper Bits
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          socketRef.current?.emit('mitm_release_packet', {
                            packetId: pkt.packetId,
                            drop: true
                          });
                          setHeldPackets((prev) =>
                            prev.filter((p) => p.packetId !== pkt.packetId)
                          );
                        }}
                        className="px-3 py-1 rounded-full bg-red-600 text-white font-semibold cursor-pointer"
                      >
                        Drop
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div
              className={`rounded-2xl border p-3.5 max-h-96 overflow-y-auto space-y-2 font-mono text-xs ${subSurface}`}
            >
              {snifferFrames.length === 0 ? (
                <div className={`py-8 text-center ${textMuted}`}>
                  Listening for live encrypted frames on the relay...
                </div>
              ) : (
                snifferFrames.map((f, i) => (
                  <div key={i} className={`pb-2 border-b last:border-b-0 ${borderClass}`}>
                    <div className="flex items-center justify-between text-[10px] opacity-75">
                      <span className="text-[#0B996E] font-bold">{f.type}</span>
                      <span>{new Date(f.timestamp).toLocaleTimeString()}</span>
                    </div>
                    <div className="mt-0.5">{f.summary}</div>
                  </div>
                ))
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}