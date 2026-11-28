import React, { useCallback, useEffect, useState } from 'react';
import { BellRing, CalendarCheck } from 'lucide-react';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { DataTable, Column } from '../../components/common/DataTable';
import { Badge } from '../../components/common/Badge';
import { Button } from '../../components/common/Button';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';

interface Booking {
  id: number;
  reference: string;
  username: string;
  guide_id: number;
  guide_name: string;
  guide_languages?: string;
  booking_date?: string;
  status: string;
  created_at: string;
}

const STATUSES = ['ALL', 'Pending', 'Booked', 'Confirmed', 'Completed', 'Cancelled'];
const variant = (s: string) =>
  ({ Pending: 'warning', Booked: 'info', Confirmed: 'info', Completed: 'success', Cancelled: 'neutral' } as Record<string, any>)[s] || 'neutral';

const NEXT: Record<string, { to: string; label: string; tone: 'primary' | 'success' | 'danger' }[]> = {
  Pending: [{ to: 'Confirmed', label: 'Confirm', tone: 'primary' }, { to: 'Cancelled', label: 'Cancel', tone: 'danger' }],
  Booked: [{ to: 'Confirmed', label: 'Confirm', tone: 'primary' }, { to: 'Completed', label: 'Complete', tone: 'success' }, { to: 'Cancelled', label: 'Cancel', tone: 'danger' }],
  Confirmed: [{ to: 'Completed', label: 'Complete', tone: 'success' }, { to: 'Cancelled', label: 'Cancel', tone: 'danger' }],
  Completed: [],
  Cancelled: [],
};

export const GuideBookingsPage: React.FC = () => {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('guides:write');
  const [rows, setRows] = useState<Booking[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [status, setStatus] = useState('ALL');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<{ booking: Booking; to: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/api/admin/guide-bookings', { page, page_size: 15, status, search });
      setRows(res.data || []);
      setTotal(res.total || 0);
      setPages(res.total_pages || 1);
    } catch (e: any) {
      setNotice(e.message || 'Could not load bookings');
    } finally {
      setLoading(false);
    }
  }, [page, status, search]);

  useEffect(() => {
    load();
  }, [load]);

  const apply = async () => {
    if (!pending) return;
    setSaving(true);
    try {
      const res = await api.patch(`/api/admin/guide-bookings/${pending.booking.id}`, { status: pending.to });
      setNotice(`${pending.booking.reference} is now ${pending.to.toLowerCase()}.${res.traveler_notified ? ` @${pending.booking.username} was notified in the app.` : ''}`);
      setPending(null);
      load();
    } catch (e: any) {
      setNotice(e.message || 'Could not update the booking');
    } finally {
      setSaving(false);
    }
  };

  const columns: Column<Booking>[] = [
    { key: 'reference', header: 'Booking', render: (b) => <span className="font-bold text-slate-900 dark:text-slate-100">{b.reference}</span> },
    { key: 'username', header: 'Traveler', render: (b) => <span>@{b.username}</span> },
    {
      key: 'guide_name', header: 'Guide',
      render: (b) => (
        <div>
          <div className="font-semibold">{b.guide_name}</div>
          {b.guide_languages && <div className="text-xs text-slate-500">{b.guide_languages}</div>}
        </div>
      ),
    },
    { key: 'booking_date', header: 'Date', render: (b) => (b.booking_date ? new Date(`${b.booking_date}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—') },
    { key: 'status', header: 'Status', render: (b) => <Badge variant={variant(b.status)} dot>{b.status}</Badge> },
    { key: 'created_at', header: 'Requested', render: (b) => new Date(b.created_at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) },
    {
      key: 'actions', header: 'Actions',
      render: (b) =>
        canWrite && (NEXT[b.status] || []).length ? (
          <div className="flex gap-1">
            {(NEXT[b.status] || []).map((n) => (
              <Button key={n.to} size="sm" variant={n.tone === 'danger' ? 'ghost' : n.tone === 'success' ? 'success' : 'primary'}
                onClick={() => setPending({ booking: b, to: n.to })}>
                {n.label}
              </Button>
            ))}
          </div>
        ) : <span className="text-xs text-slate-400">—</span>,
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-black text-slate-900 dark:text-slate-100 flex items-center gap-2"><CalendarCheck className="w-6 h-6" /> Guide Bookings</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">Bookings travelers make in the app. Every status change is sent to the traveler as an in-app and push notification.</p>
      </div>
      {notice && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 text-sm flex items-center gap-2">
          <BellRing className="w-4 h-4" /> {notice}
        </div>
      )}
      <DataTable
        columns={columns}
        data={rows}
        total={total}
        page={page}
        totalPages={pages}
        isLoading={loading}
        onPageChange={setPage}
        onSearch={(q) => { setSearch(q); setPage(1); }}
        searchValue={search}
        searchPlaceholder="Search by traveler username…"
        exportFilename="guide-bookings"
        emptyTitle="No bookings"
        emptyDescription="Guide bookings from the app will appear here."
        filters={
          <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}
            className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
            {STATUSES.map((s) => <option key={s} value={s}>{s === 'ALL' ? 'All statuses' : s}</option>)}
          </select>
        }
      />
      <ConfirmDialog
        isOpen={!!pending}
        onClose={() => setPending(null)}
        onConfirm={apply}
        title={`Mark ${pending?.booking.reference} as ${pending?.to.toLowerCase()}?`}
        message={`@${pending?.booking.username} will get a notification in the TrustTrip app about their booking with ${pending?.booking.guide_name}.`}
        confirmText={`Yes, ${pending?.to.toLowerCase()}`}
        variant={pending?.to === 'Cancelled' ? 'danger' : 'primary'}
        isLoading={saving}
      />
    </div>
  );
};

export default GuideBookingsPage;
