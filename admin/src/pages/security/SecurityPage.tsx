import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { KeyRound, Lock, LogOut, RefreshCw, ShieldCheck, Smartphone, Unlock, UserX } from 'lucide-react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { Button } from '../../components/common/Button';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { Skeleton } from '../../components/common/Skeleton';

interface Overview {
  active_sessions: number;
  signed_in_users: { user_id: number; username: string; sessions: number; last_active: string; devices: string[] }[];
  locked_accounts: { user_id: number; username: string; name?: string; locked_until: string }[];
  failed_sign_ins: { user_id: number; username: string; name?: string; failed_login_count: number }[];
  phone_verified: number;
  users_total: number;
  suspended: number;
}

const ago = (iso?: string) => {
  if (!iso) return '—';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return new Date(iso).toLocaleDateString();
};

const Tile: React.FC<{ label: string; value: number | string; icon: React.ElementType; color: string; hint?: string }> = ({ label, value, icon: Icon, color, hint }) => (
  <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
    <div className="flex items-center justify-between">
      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">{label}</p>
      <div className="p-2 rounded-xl" style={{ background: `${color}1f`, color }}><Icon className="w-4 h-4" /></div>
    </div>
    <p className="text-2xl font-black text-slate-900 dark:text-slate-100 mt-1">{value}</p>
    {hint && <p className="text-xs text-slate-400">{hint}</p>}
  </div>
);

export const SecurityPage: React.FC = () => {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('users:write');
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [revokeFor, setRevokeFor] = useState<{ user_id: number; username: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/api/admin/security/overview');
      setData(res.data);
    } catch (e: any) {
      setNotice(e.message || 'Could not load security data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const unlock = async (u: { user_id: number; username: string }) => {
    try {
      await api.post(`/api/admin/users/${u.user_id}/unlock`);
      setNotice(`@${u.username} can sign in again.`);
      load();
    } catch (e: any) {
      setNotice(e.message);
    }
  };

  const revoke = async () => {
    if (!revokeFor) return;
    setBusy(true);
    try {
      const res = await api.post(`/api/admin/users/${revokeFor.user_id}/sessions/revoke`);
      setNotice(`@${revokeFor.username}: ${res.message}`);
      setRevokeFor(null);
      load();
    } catch (e: any) {
      setNotice(e.message);
    } finally {
      setBusy(false);
    }
  };

  const verifiedPct = data && data.users_total ? Math.round((data.phone_verified / data.users_total) * 100) : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900 dark:text-slate-100">Account Security</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">Traveler sign-ins from the mobile app: sessions, lockouts after 5 wrong passwords, and phone verification.</p>
        </div>
        <Button variant="outline" size="sm" onClick={load} leftIcon={<RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />}>Refresh</Button>
      </div>

      {notice && <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 text-sm">{notice}</div>}

      {!data ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 rounded-2xl" />)}</div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Tile label="Active sessions" value={data.active_sessions} icon={Smartphone} color="#3b82f6" hint={`${data.signed_in_users.length} travelers signed in`} />
            <Tile label="Locked accounts" value={data.locked_accounts.length} icon={Lock} color="#f59e0b" hint="15-minute lockout" />
            <Tile label="Failed sign-ins" value={data.failed_sign_ins.reduce((s, u) => s + u.failed_login_count, 0)} icon={KeyRound} color="#ef4444" hint={`${data.failed_sign_ins.length} accounts`} />
            <Tile label="Suspended" value={data.suspended} icon={UserX} color="#64748b" hint="by administrators" />
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
            <section className="xl:col-span-2 p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
              <h2 className="font-extrabold text-slate-900 dark:text-slate-100 mb-3">Signed in now</h2>
              {data.signed_in_users.length === 0 ? (
                <p className="text-sm text-slate-500">No active sessions.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.signed_in_users.map((u) => (
                    <div key={u.user_id} className="py-3 flex items-center gap-3">
                      <div className="w-9 h-9 rounded-full bg-brand-500/10 text-brand-600 flex items-center justify-center font-black text-sm">
                        {u.username?.[0]?.toUpperCase()}
                      </div>
                      <div className="flex-1 min-w-0">
                        <Link to={`/users/${u.user_id}`} className="font-bold text-slate-900 dark:text-slate-100 hover:underline">@{u.username}</Link>
                        <p className="text-xs text-slate-500">{u.sessions} session{u.sessions === 1 ? '' : 's'} · {u.devices.join(', ')} · active {ago(u.last_active)}</p>
                      </div>
                      {canWrite && (
                        <Button size="sm" variant="ghost" leftIcon={<LogOut className="w-3.5 h-3.5" />} onClick={() => setRevokeFor(u)}>Sign out everywhere</Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
              <h2 className="font-extrabold text-slate-900 dark:text-slate-100">Verified mobile numbers</h2>
              <p className="text-xs text-slate-500 mb-2">Needed for SMS password recovery</p>
              <div className="relative h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={[{ name: 'Verified', value: data.phone_verified }, { name: 'Not verified', value: Math.max(0, data.users_total - data.phone_verified) }]}
                      dataKey="value" innerRadius={55} outerRadius={75} startAngle={90} endAngle={-270} stroke="none">
                      <Cell fill="#00C292" />
                      <Cell fill="#e2e8f0" />
                    </Pie>
                    <Tooltip />
                  </PieChart>
                </ResponsiveContainer>
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                  <span className="text-2xl font-black text-slate-900 dark:text-slate-100">{verifiedPct}%</span>
                  <span className="text-xs text-slate-500">{data.phone_verified} of {data.users_total}</span>
                </div>
              </div>
            </section>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <section className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
              <h2 className="font-extrabold text-slate-900 dark:text-slate-100 mb-3 flex items-center gap-2"><Lock className="w-4 h-4" /> Locked accounts</h2>
              {data.locked_accounts.length === 0 ? (
                <p className="text-sm text-slate-500 flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-emerald-500" /> No locked accounts.</p>
              ) : data.locked_accounts.map((u) => (
                <div key={u.user_id} className="py-2 flex items-center gap-3">
                  <div className="flex-1">
                    <Link to={`/users/${u.user_id}`} className="font-bold hover:underline">@{u.username}</Link>
                    <p className="text-xs text-slate-500">Locked until {new Date(u.locked_until).toLocaleTimeString()}</p>
                  </div>
                  {canWrite && <Button size="sm" variant="outline" leftIcon={<Unlock className="w-3.5 h-3.5" />} onClick={() => unlock(u)}>Unlock</Button>}
                </div>
              ))}
            </section>
            <section className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
              <h2 className="font-extrabold text-slate-900 dark:text-slate-100 mb-3 flex items-center gap-2"><KeyRound className="w-4 h-4" /> Recent wrong passwords</h2>
              {data.failed_sign_ins.length === 0 ? (
                <p className="text-sm text-slate-500">No failed sign-ins since the last successful ones.</p>
              ) : data.failed_sign_ins.map((u) => (
                <div key={u.user_id} className="py-2 flex items-center gap-3">
                  <Link to={`/users/${u.user_id}`} className="flex-1 font-bold hover:underline">@{u.username}</Link>
                  <div className="w-32 h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div className="h-full bg-rose-500" style={{ width: `${Math.min(100, (u.failed_login_count / 5) * 100)}%` }} />
                  </div>
                  <span className="text-xs font-bold text-rose-600 w-10 text-right">{u.failed_login_count}/5</span>
                </div>
              ))}
            </section>
          </div>
        </>
      )}

      <ConfirmDialog
        isOpen={!!revokeFor}
        onClose={() => setRevokeFor(null)}
        onConfirm={revoke}
        title={`Sign @${revokeFor?.username} out everywhere?`}
        message="Every phone signed in to this account is signed out immediately. They can sign in again with their password."
        confirmText="Sign out everywhere"
        variant="danger"
        isLoading={busy}
      />
    </div>
  );
};

export default SecurityPage;
