import React, { useState, useEffect, useCallback } from 'react';
import {
  Shield,
  Lock,
  Users,
  Activity,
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
  ArrowLeft
} from 'lucide-react';

interface AdminProfile {
  id?: string;
  _id?: string;
  username: string;
  displayName?: string;
  role: string;
}

interface ManagedUser {
  id?: string;
  _id?: string;
  username: string;
  displayName?: string;
  role: 'user' | 'admin';
  status?: 'active' | 'suspended';
  isOnline?: boolean;
  createdAt?: string;
}

interface AdminStats {
  totalUsers: number;
  onlineUsers: number;
  totalMessages: number;
  totalGroups: number;
}

interface AuditEntry {
  id?: string;
  _id?: string;
  event: string;
  actor?: string;
  details?: string;
  createdAt: string;
}

export default function AdminPage() {
  const [token, setToken] = useState<string | null>(() => sessionStorage.getItem('cw_admin_token'));
  const [adminUser, setAdminUser] = useState<AdminProfile | null>(() => {
    const raw = sessionStorage.getItem('cw_admin_user');
    return raw ? JSON.parse(raw) : null;
  });

  // Admin Login State
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState('');

  // Dashboard State
  const [tab, setTab] = useState<'users' | 'audit'>('users');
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
  const [logs, setLogs] = useState<AuditEntry[]>([]);

  const fetchAdminData = useCallback(async (authToken: string) => {
    setLoading(true);
    setDashError('');
    const headers = { Authorization: `Bearer ${authToken}` };

    try {
      const [statsRes, usersRes, logsRes] = await Promise.allSettled([
        fetch('/api/admin/stats', { headers }),
        fetch('/api/admin/users', { headers }),
        fetch('/api/admin/logs', { headers })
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
        setUsers(Array.isArray(u) ? u : u.users ?? []);
      }

      if (logsRes.status === 'fulfilled' && logsRes.value.ok) {
        const l = await logsRes.value.json();
        setLogs(Array.isArray(l) ? l : l.logs ?? []);
      }
    } catch {
      setDashError('Failed to synchronize admin telemetry from server.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (token) {
      fetchAdminData(token);
    }
  }, [token, fetchAdminData]);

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
    const uid = target.id || target._id;
    if (!uid) return;
    const nextStatus = target.status === 'suspended' ? 'active' : 'suspended';

    setUsers((prev) =>
      prev.map((u) => ((u.id || u._id) === uid ? { ...u, status: nextStatus } : u))
    );

    try {
      const res = await fetch(`/api/admin/users/${uid}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ status: nextStatus })
      });
      if (!res.ok) fetchAdminData(token);
    } catch {
      fetchAdminData(token);
    }
  }

  async function handleDeleteUser(target: ManagedUser) {
    if (!token) return;
    const uid = target.id || target._id;
    if (!uid) return;
    if (!window.confirm(`Permanently delete @${target.username} and their encrypted vault?`)) return;

    try {
      const res = await fetch(`/api/admin/users/${uid}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        setUsers((prev) => prev.filter((u) => (u.id || u._id) !== uid));
      }
    } catch {
      setDashError('Could not delete user.');
    }
  }

  // 1. ADMIN LOGIN GATE
  if (!token || !adminUser) {
    return (
      <div className="min-h-screen bg-[#070b14] text-slate-100 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-[#0f1626] border border-slate-800 rounded-2xl p-7 shadow-2xl">
          <div className="flex items-center gap-3 mb-6">
            <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-sky-400 to-indigo-600 flex items-center justify-center shadow-lg shadow-sky-500/20">
              <Shield className="w-5 h-5 text-white" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight">CipherWire Admin</h1>
              <p className="text-[11px] font-mono text-sky-400">ZERO-KNOWLEDGE CONTROL PLANE</p>
            </div>
          </div>

          <form onSubmit={handleAdminLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                Admin Username
              </label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                autoComplete="username"
                required
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#070b14] border border-slate-700/80 text-sm focus:outline-none focus:border-sky-400"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-400 mb-1.5">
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
                  className="w-full px-3.5 py-2.5 pr-10 rounded-xl bg-[#070b14] border border-slate-700/80 text-sm focus:outline-none focus:border-sky-400"
                />
                <button
                  type="button"
                  onClick={() => setShowPass((p) => !p)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={authLoading}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-600 hover:opacity-95 text-white font-semibold text-sm flex items-center justify-center gap-2 transition disabled:opacity-50 cursor-pointer"
            >
              {authLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
              {authLoading ? 'Verifying Credentials...' : 'Sign In to Admin Console'}
            </button>
          </form>

          {authError && (
            <div
              role="alert"
              className="mt-4 p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
              <span>{authError}</span>
            </div>
          )}

          <div className="mt-6 pt-4 border-t border-slate-800/80 flex items-center justify-between text-xs text-slate-400">
            <a href="/" className="inline-flex items-center gap-1.5 text-sky-400 hover:text-sky-300">
              <ArrowLeft className="w-3.5 h-3.5" /> Back to User Portal
            </a>
            <span className="font-mono text-[11px] text-slate-500">Metadata Only</span>
          </div>
        </div>
      </div>
    );
  }

  // 2. ADMIN DASHBOARD
  const filteredUsers = users.filter(
    (u) =>
      u.username.toLowerCase().includes(search.toLowerCase()) ||
      (u.displayName || '').toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="min-h-screen bg-[#070b14] text-slate-100">
      <header className="px-6 py-4 border-b border-slate-800 bg-[#0f1626] flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-sky-400 to-indigo-600 flex items-center justify-center">
            <Shield className="w-4 h-4 text-white" />
          </div>
          <div>
            <h1 className="font-bold text-base leading-tight">CipherWire Pro — Admin Console</h1>
            <p className="text-[11px] font-mono text-slate-400">
              Signed in as @{adminUser.username} • Zero-Knowledge Enforced
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => fetchAdminData(token)}
            className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="px-3 py-2 rounded-xl bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </header>

      <main className="max-w-6xl mx-auto p-6 space-y-6">
        {/* Zero-Knowledge Notice */}
        <div className="p-4 rounded-2xl bg-sky-500/10 border border-sky-500/25 flex items-center gap-3 text-xs text-sky-200">
          <Lock className="w-4 h-4 text-sky-400 shrink-0" />
          <span>
            <strong>Zero-Knowledge Guarantee:</strong> All direct messages, group chats, and P2P
            file streams remain encrypted end-to-end (RSA-2048 + AES-256-GCM). Administrators can
            only audit account metadata and system health.
          </span>
        </div>

        {dashError && (
          <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs">
            {dashError}
          </div>
        )}

        {/* KPI Cards */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-5 rounded-2xl bg-[#0f1626] border border-slate-800">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Registered Identities</span>
              <Users className="w-4 h-4 text-sky-400" />
            </div>
            <p className="text-3xl font-bold mt-2">{stats.totalUsers || users.length}</p>
          </div>

          <div className="p-5 rounded-2xl bg-[#0f1626] border border-slate-800">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Active Connections</span>
              <Radio className="w-4 h-4 text-emerald-400" />
            </div>
            <p className="text-3xl font-bold mt-2">{stats.onlineUsers}</p>
          </div>

          <div className="p-5 rounded-2xl bg-[#0f1626] border border-slate-800">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Encrypted Packets Stored</span>
              <MessageSquare className="w-4 h-4 text-indigo-400" />
            </div>
            <p className="text-3xl font-bold mt-2">{stats.totalMessages}</p>
          </div>

          <div className="p-5 rounded-2xl bg-[#0f1626] border border-slate-800">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Encrypted Rooms / Groups</span>
              <Activity className="w-4 h-4 text-amber-400" />
            </div>
            <p className="text-3xl font-bold mt-2">{stats.totalGroups}</p>
          </div>
        </section>

        {/* Tabs & Filter */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex gap-1.5 p-1 rounded-xl bg-[#0f1626] border border-slate-800">
            <button
              type="button"
              onClick={() => setTab('users')}
              className={`px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer transition ${
                tab === 'users' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Users ({users.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('audit')}
              className={`px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer transition ${
                tab === 'audit' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Security Audit Logs
            </button>
          </div>

          {tab === 'users' && (
            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search @username or name..."
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-[#0f1626] border border-slate-800 text-xs focus:outline-none focus:border-sky-400"
              />
            </div>
          )}
        </div>

        {/* Users Table */}
        {tab === 'users' ? (
          <section className="rounded-2xl bg-[#0f1626] border border-slate-800 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-900/70 text-slate-400 uppercase font-mono">
                <tr>
                  <th className="px-5 py-3.5">Identity</th>
                  <th className="px-5 py-3.5">Role</th>
                  <th className="px-5 py-3.5">Status</th>
                  <th className="px-5 py-3.5">Joined</th>
                  <th className="px-5 py-3.5 text-right">Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {filteredUsers.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-8 text-center text-slate-500">
                      {loading ? 'Loading directory...' : 'No user accounts found.'}
                    </td>
                  </tr>
                ) : (
                  filteredUsers.map((u) => {
                    const uid = u.id || u._id || u.username;
                    const suspended = u.status === 'suspended';
                    return (
                      <tr key={uid} className="hover:bg-slate-800/30">
                        <td className="px-5 py-3.5">
                          <div className="font-semibold text-slate-100">
                            {u.displayName || u.username}
                          </div>
                          <div className="text-slate-400 font-mono">@{u.username}</div>
                        </td>
                        <td className="px-5 py-3.5 capitalize">{u.role}</td>
                        <td className="px-5 py-3.5">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full font-semibold ${
                              suspended
                                ? 'bg-red-500/15 text-red-300'
                                : 'bg-emerald-500/15 text-emerald-300'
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
                        <td className="px-5 py-3.5 text-slate-400">
                          {u.createdAt ? new Date(u.createdAt).toLocaleDateString() : '—'}
                        </td>
                        <td className="px-5 py-3.5 text-right space-x-2">
                          {u.role !== 'admin' && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleToggleStatus(u)}
                                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                              >
                                {suspended ? 'Restore' : 'Suspend'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteUser(u)}
                                aria-label={`Delete ${u.username}`}
                                className="p-1.5 rounded-lg bg-red-500/15 hover:bg-red-500/30 text-red-300 cursor-pointer align-middle"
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
        ) : (
          /* Security Audit Table */
          <section className="rounded-2xl bg-[#0f1626] border border-slate-800 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-900/70 text-slate-400 uppercase font-mono">
                <tr>
                  <th className="px-5 py-3.5">Event</th>
                  <th className="px-5 py-3.5">Actor</th>
                  <th className="px-5 py-3.5">Metadata</th>
                  <th className="px-5 py-3.5">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-5 py-8 text-center text-slate-500">
                      No audit events recorded yet.
                    </td>
                  </tr>
                ) : (
                  logs.map((entry, idx) => (
                    <tr key={entry.id || entry._id || idx} className="hover:bg-slate-800/30">
                      <td className="px-5 py-3.5 font-mono text-sky-300">{entry.event}</td>
                      <td className="px-5 py-3.5">{entry.actor || 'system'}</td>
                      <td className="px-5 py-3.5 text-slate-300">{entry.details || '—'}</td>
                      <td className="px-5 py-3.5 text-slate-400">
                        {new Date(entry.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </section>
        )}
      </main>
    </div>
  );
}