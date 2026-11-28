import React, { useCallback, useEffect, useState } from 'react';
import { Lock, LogOut, ShieldCheck, Smartphone, Unlock } from 'lucide-react';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { Badge } from '../../components/common/Badge';
import { Button } from '../../components/common/Button';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';

interface Security {
  username: string;
  failed_login_count: number;
  locked_until?: string | null;
  phone_verified?: boolean;
  phone_verified_at?: string | null;
  password_changed_at?: string | null;
  last_login_at?: string | null;
  sessions: { id: number; created_at: string; last_used_at?: string; expires_at: string; active: boolean; revoked_at?: string | null;
    revoked_reason?: string | null; device: string; ip?: string | null }[];
}

const dt = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

/** Sign-in security for one traveler: lockout, phone verification and app sessions. */
export const UserSecurityPanel: React.FC<{ userId: string }> = ({ userId }) => {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('users:write');
  const [data, setData] = useState<Security | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get(`/api/admin/users/${userId}/security`);
      setData(res.data);
      setError(null);
    } catch (e: any) {
      setError(e.message || 'Could not load security details');
    }
  }, [userId]);

  useEffect(() => {
    load();
  }, [load]);

  const locked = !!data?.locked_until && Date.parse(data.locked_until) > Date.now();
  const active = data?.sessions.filter((s) => s.active) || [];

  const unlock = async () => {
    setBusy(true);
    try {
      await api.post(`/api/admin/users/${userId}/unlock`);
      setNotice('Account unlocked.');
      load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const revoke = async () => {
    setBusy(true);
    try {
      const res = await api.post(`/api/admin/users/${userId}/sessions/revoke`);
      setNotice(res.message);
      setConfirm(false);
      load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <h2 className="font-extrabold text-slate-900 dark:text-slate-100 flex items-center gap-2"><ShieldCheck className="w-4 h-4" /> Sign-in & security</h2>
        {canWrite && data && (
          <div className="flex gap-2">
            {locked && <Button size="sm" variant="outline" leftIcon={<Unlock className="w-3.5 h-3.5" />} onClick={unlock} isLoading={busy}>Unlock</Button>}
            {active.length > 0 && <Button size="sm" variant="danger" leftIcon={<LogOut className="w-3.5 h-3.5" />} onClick={() => setConfirm(true)}>Sign out everywhere</Button>}
          </div>
        )}
      </div>
      {error && <p className="text-sm text-rose-600 mb-2">{error}</p>}
      {notice && <p className="text-sm text-emerald-600 mb-2">{notice}</p>}
      {data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
            <div><p className="text-xs text-slate-500">Status</p>{locked ? <Badge variant="warning" dot>Locked until {new Date(data.locked_until!).toLocaleTimeString()}</Badge> : <Badge variant="success" dot>Can sign in</Badge>}</div>
            <div><p className="text-xs text-slate-500">Wrong passwords</p><p className="font-bold">{data.failed_login_count || 0} / 5</p></div>
            <div><p className="text-xs text-slate-500">Mobile number</p>{data.phone_verified ? <Badge variant="success">Verified {data.phone_verified_at ? new Date(data.phone_verified_at).toLocaleDateString() : ''}</Badge> : <Badge variant="neutral">Not verified</Badge>}</div>
            <div><p className="text-xs text-slate-500">Password changed</p><p className="font-bold">{dt(data.password_changed_at)}</p></div>
          </div>
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mt-5 mb-2">App sessions ({active.length} active)</h3>
          {data.sessions.length === 0 ? (
            <p className="text-sm text-slate-500">No sessions recorded yet (signed in before server sessions existed, or never).</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {data.sessions.slice(0, 10).map((s) => (
                <div key={s.id} className="py-2 flex items-center gap-3 text-sm">
                  <Smartphone className={`w-4 h-4 ${s.active ? 'text-emerald-500' : 'text-slate-300'}`} />
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-slate-800 dark:text-slate-200">{s.device}{s.ip ? ` · ${s.ip}` : ''}</p>
                    <p className="text-xs text-slate-500">Signed in {dt(s.created_at)} · last used {dt(s.last_used_at)}</p>
                  </div>
                  {s.active ? <Badge variant="success" size="sm">Active</Badge> : (
                    <Badge variant="neutral" size="sm"><Lock className="w-3 h-3 inline mr-1" />{s.revoked_reason ? s.revoked_reason.replace(/_/g, ' ') : 'expired'}</Badge>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
      <ConfirmDialog
        isOpen={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={revoke}
        title={`Sign @${data?.username} out everywhere?`}
        message={`${active.length} active session(s) will end immediately. The traveler can sign in again with their password.`}
        confirmText="Sign out everywhere"
        variant="danger"
        isLoading={busy}
      />
    </section>
  );
};

export default UserSecurityPanel;
