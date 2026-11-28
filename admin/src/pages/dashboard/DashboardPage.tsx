import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertOctagon, CalendarCheck, Clock, IndianRupee, Lock, MapPin, MessageSquareWarning, RefreshCw, ShieldAlert,
  ShoppingBag, Smartphone, UserPlus, Users,
} from 'lucide-react';
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ComposedChart, Legend, Line, Pie, PieChart, ResponsiveContainer,
  Sector, Tooltip, XAxis, YAxis,
} from 'recharts';
import api from '../../lib/api';
import { Button } from '../../components/common/Button';
import { Skeleton } from '../../components/common/Skeleton';
import { SafetyMap, SafetyMapData } from '../../components/analytics/SafetyMap';
import { formatCurrency } from '../../utils/formatters';

type Dist = { name: string; value: number }[];
interface Analytics {
  period: { days: number; start: string; end: string };
  kpis: Record<string, number | null>;
  series: Record<string, number | string>[];
  distributions: {
    orders_by_status: Dist; payment_methods: Dist; complaints_by_category: Dist; complaints_by_status: Dist;
    sos_by_status: Dist; sos_by_type: Dist; sos_by_hour: { hour: number; label: string; value: number }[]; bookings_by_status: Dist;
  };
  top_items: { name: string; quantity: number; revenue: number; orders: number }[];
  top_guides: { name: string; bookings: number }[];
  crowd: { id: number; name: string; occupancy: number; count: number; capacity: number; status: string }[];
  map: SafetyMapData;
  generated_at: string;
}

const PERIODS = [7, 30, 90, 365];
const PALETTE = ['#00C292', '#3b82f6', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#64748b'];
const STATUS_COLORS: Record<string, string> = {
  pending: '#f59e0b', open: '#f59e0b', confirmed: '#3b82f6', in_progress: '#3b82f6', upcoming: '#3b82f6',
  completed: '#10b981', resolved: '#10b981', cancelled: '#94a3b8', rejected: '#ef4444',
  ACTIVE: '#e11d48', ACKNOWLEDGED: '#f59e0b', RESOLVED: '#10b981', CANCELLED: '#94a3b8',
};
const SERIES = [
  { key: 'registrations', label: 'Registrations', color: '#8b5cf6' },
  { key: 'orders', label: 'Orders', color: '#3b82f6' },
  { key: 'bookings', label: 'Guide bookings', color: '#00C292' },
  { key: 'complaints', label: 'Complaints', color: '#f59e0b' },
  { key: 'sos', label: 'SOS alerts', color: '#e11d48' },
];
const pretty = (s: string) => s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\bSos\b/, 'SOS');

const Card: React.FC<{ title: string; subtitle?: string; action?: React.ReactNode; className?: string; children: React.ReactNode }> = ({ title, subtitle, action, className = '', children }) => (
  <section className={`p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm ${className}`}>
    <div className="flex items-start justify-between gap-3 mb-4">
      <div>
        <h2 className="text-base font-extrabold text-slate-900 dark:text-slate-100">{title}</h2>
        {subtitle && <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</p>}
      </div>
      {action}
    </div>
    {children}
  </section>
);

const Empty: React.FC<{ text?: string }> = ({ text = 'No data in this period' }) => (
  <div className="h-[220px] flex items-center justify-center text-sm text-slate-400">{text}</div>
);

const tooltipStyle = { borderRadius: 12, border: '1px solid #e2e8f0', fontSize: 12, boxShadow: '0 8px 24px rgba(15,23,42,.12)' };

/** KPI with a trend chip and a sparkline of the matching daily series. */
const Kpi: React.FC<{
  title: string; value: string | number; icon: React.ElementType; color: string; trend?: number | null;
  upIsGood?: boolean; spark?: Record<string, number | string>[]; sparkKey?: string; hint?: string; to?: string;
}> = ({ title, value, icon: Icon, color, trend, upIsGood = true, spark, sparkKey, hint, to }) => {
  const good = trend == null ? null : trend === 0 ? null : (trend > 0) === upIsGood;
  const body = (
    <div className="relative p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm hover:shadow-md transition overflow-hidden h-full">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">{title}</p>
          <p className="text-2xl font-black text-slate-900 dark:text-slate-100 mt-1 truncate">{value}</p>
        </div>
        <div className="p-2.5 rounded-xl shrink-0" style={{ background: `${color}1f`, color }}>
          <Icon className="w-5 h-5" />
        </div>
      </div>
      <div className="flex items-center gap-2 mt-2 text-xs min-h-[18px]">
        {trend != null ? (
          <span className={`font-bold px-1.5 py-0.5 rounded-md ${good === null ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' : good ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300' : 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'}`}>
            {trend > 0 ? '▲' : trend < 0 ? '▼' : '•'} {Math.abs(trend)}%
          </span>
        ) : null}
        <span className="text-slate-400 truncate">{hint ?? (trend != null ? 'vs previous period' : '')}</span>
      </div>
      {spark && sparkKey ? (
        <div className="h-10 -mx-4 -mb-4 mt-2">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={spark} margin={{ top: 2, bottom: 0, left: 0, right: 0 }}>
              <defs>
                <linearGradient id={`spark-${sparkKey}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color} stopOpacity={0.35} />
                  <stop offset="100%" stopColor={color} stopOpacity={0} />
                </linearGradient>
              </defs>
              <Area type="monotone" dataKey={sparkKey} stroke={color} strokeWidth={2} fill={`url(#spark-${sparkKey})`} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      ) : null}
    </div>
  );
  return to ? <Link to={to} className="block">{body}</Link> : body;
};

/** Donut whose hovered slice grows and shows its value in the centre. */
const Donut: React.FC<{ data: Dist; colors?: (name: string, i: number) => string; centerLabel: string }> = ({ data, colors, centerLabel }) => {
  const [active, setActive] = useState(0);
  const total = data.reduce((s, d) => s + d.value, 0);
  if (!total) return <Empty />;
  const shown = data[active] || data[0];
  return (
    <div className="relative h-[240px]">
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie
            data={data.map((d) => ({ ...d, label: pretty(d.name) }))}
            dataKey="value" nameKey="label" innerRadius={62} outerRadius={88} paddingAngle={2}
            activeIndex={active}
            activeShape={(p: any) => <Sector {...p} outerRadius={p.outerRadius + 8} />}
            onMouseEnter={(_, i) => setActive(i)}
          >
            {data.map((d, i) => <Cell key={d.name} fill={colors ? colors(d.name, i) : PALETTE[i % PALETTE.length]} stroke="none" />)}
          </Pie>
          <Legend verticalAlign="bottom" height={36} iconType="circle" wrapperStyle={{ fontSize: 12 }} />
          <Tooltip contentStyle={tooltipStyle} />
        </PieChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-x-0 top-[78px] text-center">
        <div className="text-2xl font-black text-slate-900 dark:text-slate-100">{shown.value}</div>
        <div className="text-[11px] text-slate-500 truncate px-16">{pretty(shown.name)} · {Math.round((shown.value / total) * 100)}%</div>
        <div className="text-[10px] text-slate-400">{centerLabel}</div>
      </div>
    </div>
  );
};

export const DashboardPage: React.FC = () => {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Record<string, boolean>>({});

  const load = useCallback(async (refresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get('/api/admin/analytics', { days, ...(refresh ? { refresh: 1 } : {}) });
      if (!res.success) throw new Error(res.message || 'Failed to load analytics');
      setData(res.data);
    } catch (err: any) {
      setError(err.message || 'Could not load analytics');
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    load();
  }, [load]);

  const k = data?.kpis || {};
  const series = data?.series || [];
  const fmt = (n: number | null | undefined) => (n == null ? '—' : n.toLocaleString());
  const hourMax = useMemo(() => Math.max(1, ...(data?.distributions.sos_by_hour || []).map((h) => h.value)), [data]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900 dark:text-slate-100 tracking-tight">Safety & Operations Dashboard</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Live figures from the TrustTrip app{data ? ` · ${data.period.start} → ${data.period.end}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex p-1 rounded-xl bg-slate-100 dark:bg-slate-800" role="tablist" aria-label="Period">
            {PERIODS.map((p) => (
              <button
                key={p}
                type="button"
                role="tab"
                aria-selected={days === p}
                onClick={() => setDays(p)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${days === p ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'}`}
              >
                {p === 365 ? '1 year' : `${p} days`}
              </button>
            ))}
          </div>
          <Button variant="outline" size="sm" onClick={() => load(true)} isLoading={loading}
            leftIcon={<RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />}>
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-sm flex items-center justify-between">
          <span>{error}</span>
          <Button size="sm" variant="ghost" onClick={() => load(true)}>Retry</Button>
        </div>
      )}

      {!data && loading ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-32 rounded-2xl" />)}
        </div>
      ) : data ? (
        <>
          {/* Live alert strip */}
          {(k.sos_open || 0) > 0 || (k.danger_zones || 0) > 0 || (k.locked_accounts || 0) > 0 ? (
            <div className="flex flex-wrap gap-2">
              {(k.sos_open || 0) > 0 && (
                <Link to="/sos" className="flex items-center gap-2 px-3 py-2 rounded-xl bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 text-sm font-bold">
                  <ShieldAlert className="w-4 h-4" /> {k.sos_open} SOS awaiting response
                </Link>
              )}
              {(k.danger_zones || 0) > 0 && (
                <a href="#safety-map" className="flex items-center gap-2 px-3 py-2 rounded-xl bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300 text-sm font-bold">
                  <MapPin className="w-4 h-4" /> {k.danger_zones} danger zone{k.danger_zones === 1 ? '' : 's'} on the app map
                </a>
              )}
              {(k.locked_accounts || 0) > 0 && (
                <Link to="/security" className="flex items-center gap-2 px-3 py-2 rounded-xl bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 text-sm font-bold">
                  <Lock className="w-4 h-4" /> {k.locked_accounts} locked account{k.locked_accounts === 1 ? '' : 's'}
                </Link>
              )}
            </div>
          ) : null}

          {/* KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Kpi title="New travelers" value={fmt(k.new_users)} icon={UserPlus} color="#8b5cf6" trend={k.new_users_trend} spark={series} sparkKey="registrations" to="/users" />
            <Kpi title="Revenue" value={formatCurrency(k.revenue || 0)} icon={IndianRupee} color="#00C292" trend={k.revenue_trend} spark={series} sparkKey="revenue" to="/payments" />
            <Kpi title="Orders" value={fmt(k.orders)} icon={ShoppingBag} color="#3b82f6" trend={k.orders_trend} spark={series} sparkKey="orders" to="/orders"
              hint={k.avg_order_value ? `avg ${formatCurrency(k.avg_order_value)}` : undefined} />
            <Kpi title="SOS alerts" value={fmt(k.sos)} icon={AlertOctagon} color="#e11d48" trend={k.sos_trend} upIsGood={false} spark={series} sparkKey="sos" to="/sos" />
            <Kpi title="Complaints" value={fmt(k.complaints)} icon={MessageSquareWarning} color="#f59e0b" trend={k.complaints_trend} upIsGood={false} spark={series} sparkKey="complaints" to="/complaints"
              hint={k.complaint_resolution_rate != null ? `${k.complaint_resolution_rate}% closed` : undefined} />
            <Kpi title="Guide bookings" value={fmt(k.bookings)} icon={CalendarCheck} color="#14b8a6" trend={k.bookings_trend} spark={series} sparkKey="bookings" to="/guide-bookings" />
            <Kpi title="SOS response (median)" value={k.sos_median_response_min != null ? `${k.sos_median_response_min} min` : '—'} icon={Clock} color="#f97316"
              hint={`${fmt(k.sos_open)} open now`} to="/sos" />
            <Kpi title="Travelers" value={fmt(k.users_total)} icon={Users} color="#64748b"
              hint={`${fmt(k.signed_in_now)} signed in · ${fmt(k.verified_phones)} verified`} to="/security" />
          </div>

          {/* Activity trends */}
          <Card title="Activity over time" subtitle="Click a legend item to show or hide a series">
            <div className="h-[320px]">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={series} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                  <defs>
                    {SERIES.map((s) => (
                      <linearGradient key={s.key} id={`grad-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={s.color} stopOpacity={0.25} />
                        <stop offset="100%" stopColor={s.color} stopOpacity={0} />
                      </linearGradient>
                    ))}
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#94a3b8' }} tickLine={false} axisLine={false} minTickGap={24} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#94a3b8' }} tickLine={false} axisLine={false} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Legend iconType="circle" wrapperStyle={{ fontSize: 12, cursor: 'pointer' }}
                    onClick={(e: any) => setHidden((h) => ({ ...h, [e.dataKey]: !h[e.dataKey] }))} />
                  {SERIES.map((s, i) =>
                    i < 2 ? (
                      <Area key={s.key} type="monotone" dataKey={s.key} name={s.label} stroke={s.color} strokeWidth={2}
                        fill={`url(#grad-${s.key})`} hide={hidden[s.key]} />
                    ) : (
                      <Line key={s.key} type="monotone" dataKey={s.key} name={s.label} stroke={s.color} strokeWidth={2} dot={false} hide={hidden[s.key]} />
                    )
                  )}
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </Card>

          <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
            <Card title="Revenue" subtitle="Confirmed and delivered orders (COD + online)" className="xl:col-span-2">
              <div className="h-[260px]">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={series} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="rev" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#00C292" stopOpacity={0.4} />
                        <stop offset="100%" stopColor="#00C292" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#94a3b8' }} tickLine={false} axisLine={false} minTickGap={24} />
                    <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} tickLine={false} axisLine={false} tickFormatter={(v) => `₹${v >= 1000 ? `${Math.round(v / 1000)}k` : v}`} />
                    <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => formatCurrency(Number(v))} />
                    <Area type="monotone" dataKey="revenue" name="Revenue" stroke="#00C292" strokeWidth={2.5} fill="url(#rev)" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </Card>
            <Card title="Payment methods" subtitle="Orders in period">
              <Donut data={data.distributions.payment_methods} centerLabel="orders" />
            </Card>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <Card title="Orders by status">
              <Donut data={data.distributions.orders_by_status} colors={(n, i) => STATUS_COLORS[n] || PALETTE[i]} centerLabel="orders" />
            </Card>
            <Card title="Complaint status" subtitle={k.complaint_resolution_rate != null ? `${k.complaint_resolution_rate}% resolved or closed` : undefined}>
              <Donut data={data.distributions.complaints_by_status} colors={(n, i) => STATUS_COLORS[n] || PALETTE[i]} centerLabel="complaints" />
            </Card>
            <Card title="Guide bookings">
              <Donut data={data.distributions.bookings_by_status} colors={(n, i) => STATUS_COLORS[n] || PALETTE[i]} centerLabel="bookings" />
            </Card>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <Card title="Complaints by category" action={<Link to="/complaints" className="text-xs font-bold text-brand-600">Open</Link>}>
              {data.distributions.complaints_by_category.length ? (
                <div style={{ height: Math.max(200, data.distributions.complaints_by_category.length * 38) }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.distributions.complaints_by_category} layout="vertical" margin={{ left: 20, right: 20 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                      <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                      <YAxis type="category" dataKey="name" width={140} tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} />
                      <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'rgba(148,163,184,.12)' }} />
                      <Bar dataKey="value" name="Complaints" radius={[0, 8, 8, 0]}>
                        {data.distributions.complaints_by_category.map((d, i) => (
                          <Cell key={d.name} fill={/safety|harass|women|theft/i.test(d.name) ? '#ef4444' : PALETTE[(i + 1) % PALETTE.length]} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : <Empty />}
            </Card>

            <Card title="When SOS alerts happen" subtitle="By hour of day (local time) - plan responder cover">
              {(k.sos || 0) > 0 ? (
                <div className="h-[240px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.distributions.sos_by_hour} margin={{ top: 10, right: 0, left: -20, bottom: 0 }}>
                      <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#94a3b8' }} interval={2} tickLine={false} axisLine={false} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                      <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'rgba(225,29,72,.08)' }} />
                      <Bar dataKey="value" name="SOS alerts" radius={[6, 6, 0, 0]}>
                        {data.distributions.sos_by_hour.map((h) => (
                          <Cell key={h.hour} fill={`rgba(225,29,72,${0.2 + 0.8 * (h.value / hourMax)})`} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : <Empty text="No SOS alerts in this period" />}
            </Card>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
            <Card title="Top selling safety gear" className="xl:col-span-2" action={<Link to="/inventory" className="text-xs font-bold text-brand-600">Inventory</Link>}>
              {data.top_items.length ? (
                <div className="h-[260px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.top_items} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748b' }} interval={0} tickLine={false} axisLine={false}
                        tickFormatter={(v: string) => (v.length > 14 ? `${v.slice(0, 13)}…` : v)} />
                      <YAxis yAxisId="r" tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} tickFormatter={(v) => `₹${v >= 1000 ? `${Math.round(v / 1000)}k` : v}`} />
                      <YAxis yAxisId="q" orientation="right" allowDecimals={false} tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                      <Tooltip contentStyle={tooltipStyle} formatter={(v: any, n: any) => (n === 'Revenue' ? formatCurrency(Number(v)) : v)} />
                      <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
                      <Bar yAxisId="r" dataKey="revenue" name="Revenue" fill="#00C292" radius={[8, 8, 0, 0]} />
                      <Bar yAxisId="q" dataKey="quantity" name="Units" fill="#3b82f6" radius={[8, 8, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : <Empty />}
            </Card>
            <Card title="SOS by type">
              <Donut data={data.distributions.sos_by_type} colors={(_, i) => ['#e11d48', '#f97316', '#f59e0b', '#8b5cf6', '#64748b'][i % 5]} centerLabel="alerts" />
            </Card>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <Card title="Crowd zones right now" subtitle="Live occupancy of monitored places shown in the app" action={<Link to="/crowd-zones" className="text-xs font-bold text-brand-600">Manage</Link>}>
              {data.crowd.length ? (
                <div className="space-y-3">
                  {data.crowd.map((z) => {
                    const color = z.status === 'HIGH' || z.status === 'OVERCROWDED' ? '#dc2626' : z.status === 'MODERATE' ? '#eab308' : '#16a34a';
                    return (
                      <div key={z.id}>
                        <div className="flex justify-between text-sm mb-1">
                          <span className="font-semibold text-slate-800 dark:text-slate-200">{z.name}</span>
                          <span className="font-bold" style={{ color }}>{z.occupancy}% · {z.count}/{z.capacity}</span>
                        </div>
                        <div className="h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div className="h-full rounded-full transition-all" style={{ width: `${Math.min(100, z.occupancy)}%`, background: color }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : <Empty text="No crowd zones configured" />}
            </Card>
            <Card title="Most booked guides" action={<Link to="/guide-bookings" className="text-xs font-bold text-brand-600">Bookings</Link>}>
              {data.top_guides.length ? (
                <div className="h-[240px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.top_guides} layout="vertical" margin={{ left: 10, right: 20 }}>
                      <XAxis type="number" allowDecimals={false} hide />
                      <YAxis type="category" dataKey="name" width={130} tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} />
                      <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'rgba(148,163,184,.12)' }} />
                      <Bar dataKey="bookings" name="Bookings" fill="#14b8a6" radius={[0, 8, 8, 0]} label={{ position: 'right', fontSize: 12, fill: '#64748b' }} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : <Empty />}
            </Card>
          </div>

          <div id="safety-map">
            <Card
              title="Safety map"
              subtitle="SOS alerts and complaints in this period, the danger/caution zones travelers see in the app (last 90 days), verified facilities and crowd zones"
              action={<Link to="/safety-map" className="inline-flex items-center gap-1 text-xs font-bold text-brand-600"><Smartphone className="w-3.5 h-3.5" /> Manage spots</Link>}
            >
              <SafetyMap data={data.map} />
            </Card>
          </div>
          <p className="text-xs text-slate-400 text-center">Updated {new Date(data.generated_at).toLocaleString()}</p>
        </>
      ) : null}
    </div>
  );
};

export default DashboardPage;
