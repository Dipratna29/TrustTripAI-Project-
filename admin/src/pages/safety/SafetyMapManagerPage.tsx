/**
 * Safety Map Manager: add or remove every kind of spot the traveler app's Safety Map shows.
 *   Danger / caution zones  - mark (admin zones) or hide automatic ones built from reports
 *   SOS alerts / complaints - mark as test / invalid so they stop counting
 *   Verified facilities     - add or remove safe spots (police, hospital, safe space…)
 *   Crowd zones             - add or remove monitored places
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Crosshair, Eye, EyeOff, MapPin, Plus, RefreshCw, ShieldAlert, Trash2, X } from 'lucide-react';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { Button } from '../../components/common/Button';
import { Badge } from '../../components/common/Badge';
import { Modal } from '../../components/common/Modal';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';

type Layer = 'admin' | 'auto' | 'sos' | 'complaints' | 'facilities' | 'crowd';
type AddMode = 'danger' | 'caution' | 'facility' | 'crowd' | null;
interface Spots {
  admin_zones: any[]; report_zones: any[]; sos: any[]; complaints: any[]; facilities: any[]; crowd: any[]; window_days: number;
}
type Selected = { layer: Layer; item: any } | null;

const LAYERS: { key: Layer; label: string; color: string }[] = [
  { key: 'admin', label: 'Marked zones', color: '#b91c1c' },
  { key: 'auto', label: 'Automatic zones', color: '#f97316' },
  { key: 'sos', label: 'SOS alerts', color: '#e11d48' },
  { key: 'complaints', label: 'Complaints', color: '#f59e0b' },
  { key: 'facilities', label: 'Safe spots', color: '#16a34a' },
  { key: 'crowd', label: 'Crowd zones', color: '#3b82f6' },
];
const ADD: { key: Exclude<AddMode, null>; label: string; color: string }[] = [
  { key: 'danger', label: 'Danger zone', color: '#dc2626' },
  { key: 'caution', label: 'Caution zone', color: '#eab308' },
  { key: 'facility', label: 'Safe spot', color: '#16a34a' },
  { key: 'crowd', label: 'Crowd zone', color: '#3b82f6' },
];
const CATEGORIES = ['Police Station', 'Hospital', 'Women Safe Space', 'Tourist Assistance', 'Pharmacy', 'Fire Station'];
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const zoneColor = (level: string) => (level === 'danger' ? '#dc2626' : '#eab308');
const isCancelled = (s: any) => String(s.status || '').toUpperCase() === 'CANCELLED';
const isRejected = (c: any) => /reject/i.test(String(c.status || ''));

export const SafetyMapManagerPage: React.FC = () => {
  const { hasPermission } = useAuth();
  const canZones = hasPermission('facilities:write');
  const canSos = hasPermission('sos:write');
  const canComplaints = hasPermission('complaints:write');
  const [data, setData] = useState<Spots | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [visible, setVisible] = useState<Record<Layer, boolean>>({ admin: true, auto: true, sos: true, complaints: true, facilities: true, crowd: true });
  const [mode, setMode] = useState<AddMode>(null);
  const [draft, setDraft] = useState<{ mode: Exclude<AddMode, null>; lat: number; lon: number } | null>(null);
  const [selected, setSelected] = useState<Selected>(null);
  const [confirm, setConfirm] = useState<{ title: string; message: string; label: string; run: () => Promise<void> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Layer>('admin');

  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const groups = useRef<Partial<Record<Layer, L.LayerGroup>>>({});
  const draftMarker = useRef<L.Circle | null>(null);
  const modeRef = useRef<AddMode>(null);
  modeRef.current = mode;
  const fitted = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/api/admin/safety-spots');
      setData(res.data);
    } catch (e: any) {
      setNotice({ type: 'err', text: e.message || 'Could not load safety spots' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Map setup
  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current).setView([16.72, 74.44], 12);
    const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
    const sat = L.layerGroup([
      L.tileLayer(`${ESRI}World_Imagery/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, maxNativeZoom: 18, attribution: 'Tiles &copy; Esri, Maxar' }),
      L.tileLayer(`${ESRI}Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, maxNativeZoom: 18 }),
    ]);
    const streets = L.tileLayer(`${ESRI}World_Street_Map/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, maxNativeZoom: 18, attribution: 'Tiles &copy; Esri' });
    sat.addTo(m);
    L.control.layers({ Satellite: sat, Map: streets }, undefined, { position: 'topright' }).addTo(m);
    m.on('click', (e: L.LeafletMouseEvent) => {
      const current = modeRef.current;
      if (!current) return;
      setDraft({ mode: current, lat: Number(e.latlng.lat.toFixed(6)), lon: Number(e.latlng.lng.toFixed(6)) });
    });
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
    };
  }, []);

  // Crosshair cursor while adding
  useEffect(() => {
    if (el.current) el.current.style.cursor = mode ? 'crosshair' : '';
  }, [mode]);

  // Draw spots
  useEffect(() => {
    const m = map.current;
    if (!m || !data) return;
    Object.values(groups.current).forEach((g) => g?.remove());
    const g: Record<Layer, L.LayerGroup> = {
      admin: L.layerGroup(), auto: L.layerGroup(), sos: L.layerGroup(), complaints: L.layerGroup(), facilities: L.layerGroup(), crowd: L.layerGroup(),
    };
    const pick = (layer: Layer, item: any) => (e: L.LeafletMouseEvent) => {
      if (modeRef.current) return; // clicks place new spots while adding
      L.DomEvent.stopPropagation(e);
      setSelected({ layer, item });
      setTab(layer);
    };
    const pts: L.LatLngTuple[] = [];

    data.admin_zones.forEach((z) => {
      const c = zoneColor(z.level);
      L.circle([z.latitude, z.longitude], { radius: z.radius_m, color: c, weight: 3, fillColor: c, fillOpacity: z.active && !z.expired ? 0.32 : 0.08, dashArray: z.active && !z.expired ? undefined : '6 6' })
        .bindTooltip(`${esc(z.title)} (${z.level}${z.active ? '' : ', inactive'})`).on('click', pick('admin', z)).addTo(g.admin);
      pts.push([z.latitude, z.longitude]);
    });
    data.report_zones.forEach((z) => {
      const c = z.hidden ? '#94a3b8' : zoneColor(z.level);
      L.circle([z.latitude, z.longitude], { radius: z.radius_m, color: c, weight: 2, fillColor: c, fillOpacity: z.hidden ? 0.08 : 0.22, dashArray: z.hidden ? '4 6' : undefined })
        .bindTooltip(`Automatic ${z.level} zone · ${z.reports} reports${z.hidden ? ' · hidden' : ''}`).on('click', pick('auto', z)).addTo(g.auto);
      pts.push([z.latitude, z.longitude]);
    });
    data.sos.forEach((s) => {
      L.circleMarker([s.latitude, s.longitude], { radius: 6, color: '#fff', weight: 2, fillColor: isCancelled(s) ? '#94a3b8' : '#e11d48', fillOpacity: 1 })
        .bindTooltip(`SOS #${s.id} · ${esc(s.status)} · @${esc(s.username)}`).on('click', pick('sos', s)).addTo(g.sos);
      pts.push([s.latitude, s.longitude]);
    });
    data.complaints.forEach((c) => {
      L.circleMarker([c.latitude, c.longitude], { radius: 5, color: '#fff', weight: 1.5, fillColor: isRejected(c) ? '#94a3b8' : '#f59e0b', fillOpacity: 1 })
        .bindTooltip(`Complaint #${c.id} · ${esc(c.category)} · ${esc(c.status)}`).on('click', pick('complaints', c)).addTo(g.complaints);
    });
    data.facilities.forEach((f) => {
      L.circleMarker([f.latitude, f.longitude], { radius: 7, color: '#fff', weight: 2, fillColor: f.is_verified ? '#16a34a' : '#64748b', fillOpacity: 1 })
        .bindTooltip(`${esc(f.name)} · ${esc(f.category)}${f.is_verified ? '' : ' · unverified'}`).on('click', pick('facilities', f)).addTo(g.facilities);
    });
    data.crowd.forEach((z) => {
      const inactive = String(z.status || 'ACTIVE').toUpperCase() === 'INACTIVE';
      L.circle([z.latitude, z.longitude], { radius: z.radius_meters || 300, color: inactive ? '#94a3b8' : '#3b82f6', weight: 2, dashArray: '6 4', fillOpacity: 0.1 })
        .bindTooltip(`${esc(z.location_name)} (crowd zone${inactive ? ', inactive' : ''})`).on('click', pick('crowd', z)).addTo(g.crowd);
    });

    (Object.keys(g) as Layer[]).forEach((k) => visible[k] && g[k].addTo(m));
    groups.current = g;
    if (!fitted.current && pts.length) {
      fitted.current = true;
      const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
      const centre = L.latLng(median(pts.map((p) => p[0])), median(pts.map((p) => p[1])));
      const core = pts.filter((p) => centre.distanceTo(L.latLng(p[0], p[1])) < 300000);
      m.fitBounds(L.latLngBounds(core.length ? core : pts).pad(0.3), { maxZoom: 15 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    (Object.keys(groups.current) as Layer[]).forEach((k) => {
      const layer = groups.current[k];
      if (!layer) return;
      if (visible[k] && !m.hasLayer(layer)) layer.addTo(m);
      if (!visible[k] && m.hasLayer(layer)) layer.remove();
    });
  }, [visible]);

  // Preview circle for the spot being added
  useEffect(() => {
    const m = map.current;
    draftMarker.current?.remove();
    draftMarker.current = null;
    if (!m || !draft) return;
    const c = ADD.find((a) => a.key === draft.mode)!.color;
    draftMarker.current = L.circle([draft.lat, draft.lon], { radius: draft.mode === 'facility' ? 60 : 300, color: c, weight: 3, fillOpacity: 0.3 }).addTo(m);
  }, [draft]);

  const focus = (lat: number, lon: number) => map.current?.flyTo([lat, lon], 16, { duration: 0.6 });

  const run = async (fn: () => Promise<any>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      setNotice({ type: 'ok', text: ok });
      setSelected(null);
      setConfirm(null);
      await load();
    } catch (e: any) {
      setNotice({ type: 'err', text: e.message || 'Action failed' });
    } finally {
      setBusy(false);
    }
  };

  const counts = useMemo(() => (data ? {
    admin: data.admin_zones.length, auto: data.report_zones.length, sos: data.sos.length,
    complaints: data.complaints.length, facilities: data.facilities.length, crowd: data.crowd.length,
  } : null), [data]);

  // ------------------------------------------------------------ actions per spot
  const actionsFor = (layer: Layer, item: any): React.ReactNode => {
    switch (layer) {
      case 'admin':
        return canZones && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" leftIcon={item.active ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              onClick={() => run(() => api.patch(`/api/admin/safety-zones/${item.id}`, { active: !item.active }), item.active ? 'Zone hidden from the app.' : 'Zone shown in the app.')}>
              {item.active ? 'Deactivate' : 'Activate'}
            </Button>
            <Button size="sm" variant="danger" leftIcon={<Trash2 className="w-3.5 h-3.5" />}
              onClick={() => setConfirm({ title: `Delete "${item.title}"?`, message: 'The zone is removed from the app\'s Safety Map.', label: 'Delete zone',
                run: () => run(() => api.delete(`/api/admin/safety-zones/${item.id}`), 'Zone deleted.') })}>
              Delete
            </Button>
          </div>
        );
      case 'auto':
        return canZones && (item.hidden ? (
          <Button size="sm" variant="outline" leftIcon={<Eye className="w-3.5 h-3.5" />}
            onClick={() => run(() => api.delete(`/api/admin/safety-zones/hidden/${item.id}`), 'Automatic zone shown in the app again.')}>Show in app</Button>
        ) : (
          <Button size="sm" variant="danger" leftIcon={<EyeOff className="w-3.5 h-3.5" />}
            onClick={() => setConfirm({ title: 'Hide this automatic zone?', message: `Built from ${item.reports} reports (${item.sos_count} SOS, ${item.complaint_count} complaints). Travelers will no longer see it. Use this for zones caused by test data.`, label: 'Hide zone',
              run: () => run(() => api.post('/api/admin/safety-zones/hidden', { cell_id: item.id, reason: 'Hidden by admin from Safety Map Manager' }), 'Zone hidden from the app.') })}>
            Hide from app
          </Button>
        ));
      case 'sos':
        return canSos && !isCancelled(item) && (
          <Button size="sm" variant="danger"
            onClick={() => setConfirm({ title: `Mark SOS #${item.id} as test / cancelled?`, message: 'Cancelled alerts no longer count toward danger zones or statistics. Only do this for test or false alerts.', label: 'Mark cancelled',
              run: () => run(() => api.patch(`/api/admin/sos/${item.id}`, { status: 'CANCELLED', notes: 'Marked as test/false alert from Safety Map Manager' }), `SOS #${item.id} cancelled.`) })}>
            Mark as test / cancel
          </Button>
        );
      case 'complaints':
        return canComplaints && !isRejected(item) && (
          <Button size="sm" variant="danger"
            onClick={() => setConfirm({ title: `Mark complaint #${item.id} invalid?`, message: 'Rejected complaints no longer count toward danger zones.', label: 'Reject complaint',
              run: () => run(() => api.patch(`/api/admin/complaints/${item.id}`, { status: 'Rejected', internal_notes: 'Marked invalid from Safety Map Manager' }), `Complaint #${item.id} rejected.`) })}>
            Mark invalid
          </Button>
        );
      case 'facilities':
        return canZones && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline"
              onClick={() => run(() => api.put(`/api/admin/facilities/${item.id}`, { ...item, is_verified: !item.is_verified }), item.is_verified ? 'Marked unverified.' : 'Marked verified - travelers now see it as a safe spot.')}>
              {item.is_verified ? 'Unverify' : 'Verify'}
            </Button>
            <Button size="sm" variant="danger" leftIcon={<Trash2 className="w-3.5 h-3.5" />}
              onClick={() => setConfirm({ title: `Remove "${item.name}"?`, message: 'It disappears from the app\'s Safety Map and Women Safety screens.', label: 'Remove spot',
                run: () => run(() => api.delete(`/api/admin/facilities/${item.id}`), 'Safe spot removed.') })}>
              Remove
            </Button>
          </div>
        );
      case 'crowd':
        return canZones && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline"
              onClick={() => run(() => api.patch(`/api/admin/crowd-zones/${item.location_id}`, { status: String(item.status || 'ACTIVE').toUpperCase() === 'INACTIVE' ? 'ACTIVE' : 'INACTIVE' }), 'Crowd zone updated.')}>
              {String(item.status || 'ACTIVE').toUpperCase() === 'INACTIVE' ? 'Activate' : 'Deactivate'}
            </Button>
            <Button size="sm" variant="danger" leftIcon={<Trash2 className="w-3.5 h-3.5" />}
              onClick={() => setConfirm({ title: `Delete "${item.location_name}"?`, message: 'The crowd zone is removed from the app.', label: 'Delete zone',
                run: () => run(() => api.delete(`/api/admin/crowd-zones/${item.location_id}`), 'Crowd zone deleted.') })}>
              Delete
            </Button>
          </div>
        );
    }
  };

  const describe = (layer: Layer, item: any) => {
    switch (layer) {
      case 'admin': return { title: item.title, sub: `${item.level} · ${item.radius_m} m · ${item.active ? (item.expired ? 'expired' : 'active') : 'inactive'}`, body: item.reason };
      case 'auto': return { title: `Automatic ${item.level} zone`, sub: `${item.reports} reports (${item.sos_count} SOS, ${item.complaint_count} complaints)${item.hidden ? ' · hidden' : ''}`, body: `Latest report ${item.last_report_date || '—'}` };
      case 'sos': return { title: `SOS #${item.id} · ${item.emergency_type || 'General'}`, sub: `${item.status} · @${item.username || '—'}`, body: `${when(item.created_at)}${item.location_name ? ` · ${item.location_name}` : ''}` };
      case 'complaints': return { title: `Complaint #${item.id} · ${item.category || 'General'}`, sub: `${item.status} · @${item.username || '—'}`, body: when(item.created_at) };
      case 'facilities': return { title: item.name, sub: `${item.category}${item.is_verified ? ' · verified' : ' · unverified'}`, body: [item.address, item.phone].filter(Boolean).join(' · ') };
      case 'crowd': return { title: item.location_name, sub: `crowd zone · ${item.radius_meters} m · capacity ${item.capacity}`, body: String(item.status || 'ACTIVE') };
    }
  };

  const listFor = (layer: Layer): any[] => {
    if (!data) return [];
    return ({ admin: data.admin_zones, auto: data.report_zones, sos: data.sos, complaints: data.complaints, facilities: data.facilities, crowd: data.crowd } as Record<Layer, any[]>)[layer];
  };
  const keyOf = (layer: Layer, item: any) => `${layer}-${item.id ?? item.location_id}`;

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-slate-900 dark:text-slate-100 flex items-center gap-2"><MapPin className="w-6 h-6" /> Safety Map Manager</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">Add or remove the spots travelers see on the app's Safety Map. Changes apply in the app immediately.</p>
        </div>
        <Button variant="outline" size="sm" onClick={load} leftIcon={<RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />}>Refresh</Button>
      </div>

      {notice && (
        <div className={`p-3 rounded-xl text-sm flex items-center justify-between ${notice.type === 'ok' ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200' : 'bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-200'}`}>
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)} aria-label="Dismiss"><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* Add toolbar */}
      {(canZones) && (
        <div className="flex flex-wrap items-center gap-2 p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-500 mr-1 flex items-center gap-1"><Plus className="w-3.5 h-3.5" /> Add</span>
          {ADD.map((a) => (
            <button key={a.key} type="button" onClick={() => { setMode(mode === a.key ? null : a.key); setDraft(null); setSelected(null); }}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-bold border transition ${mode === a.key ? 'text-white' : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'}`}
              style={mode === a.key ? { background: a.color, borderColor: a.color } : undefined} aria-pressed={mode === a.key}>
              <span className="w-2.5 h-2.5 rounded-full" style={{ background: mode === a.key ? '#fff' : a.color }} /> {a.label}
            </button>
          ))}
          {mode && (
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1 ml-2">
              <Crosshair className="w-4 h-4" /> Click on the map where the {ADD.find((a) => a.key === mode)!.label.toLowerCase()} should be
              <button className="ml-2 text-brand-600" onClick={() => { setMode(null); setDraft(null); }}>Cancel</button>
            </span>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        <div className="xl:col-span-2 space-y-3">
          <div className="flex flex-wrap gap-2">
            {LAYERS.map((l) => (
              <button key={l.key} type="button" onClick={() => setVisible((v) => ({ ...v, [l.key]: !v[l.key] }))} aria-pressed={visible[l.key]}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-bold border transition ${visible[l.key] ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900' : 'bg-white text-slate-500 border-slate-200 dark:bg-slate-900 dark:border-slate-700'}`}>
                <span className="w-2.5 h-2.5 rounded-full" style={{ background: l.color }} /> {l.label} <span className="opacity-60">{counts?.[l.key] ?? '…'}</span>
              </button>
            ))}
          </div>
          <div ref={el} className="h-[620px] rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 z-0" />
          <p className="text-xs text-slate-400">Grey / dashed = hidden, cancelled, rejected or inactive (not shown in the app). Reports from the last {data?.window_days ?? 90} days.</p>
        </div>

        {/* Side panel */}
        <div className="space-y-4">
          {selected && (() => {
            const d = describe(selected.layer, selected.item)!;
            return (
              <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border-2 border-brand-500/40 shadow-sm">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">{LAYERS.find((l) => l.key === selected.layer)!.label}</p>
                    <h3 className="font-extrabold text-slate-900 dark:text-slate-100">{d.title}</h3>
                    <p className="text-xs text-slate-500 capitalize">{d.sub}</p>
                  </div>
                  <button onClick={() => setSelected(null)} aria-label="Close"><X className="w-4 h-4 text-slate-400" /></button>
                </div>
                {d.body && <p className="text-sm text-slate-600 dark:text-slate-300 mt-2">{d.body}</p>}
                <div className="mt-3">{actionsFor(selected.layer, selected.item) || <p className="text-xs text-slate-400">No action available.</p>}</div>
              </div>
            );
          })()}

          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="flex overflow-x-auto border-b border-slate-100 dark:border-slate-800">
              {LAYERS.map((l) => (
                <button key={l.key} onClick={() => setTab(l.key)}
                  className={`px-3 py-2.5 text-xs font-bold whitespace-nowrap border-b-2 ${tab === l.key ? 'border-brand-500 text-slate-900 dark:text-white' : 'border-transparent text-slate-500'}`}>
                  {l.label} ({counts?.[l.key] ?? 0})
                </button>
              ))}
            </div>
            <div className="max-h-[520px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {listFor(tab).length === 0 ? (
                <p className="p-4 text-sm text-slate-500">
                  {tab === 'admin' ? 'No marked zones. Use "Add → Danger zone" and click the map.' : 'Nothing here.'}
                </p>
              ) : listFor(tab).map((item) => {
                const d = describe(tab, item)!;
                return (
                  <button key={keyOf(tab, item)} type="button" onClick={() => { setSelected({ layer: tab, item }); focus(item.latitude, item.longitude); }}
                    className={`w-full text-left p-3 hover:bg-slate-50 dark:hover:bg-slate-800/60 ${selected && keyOf(selected.layer, selected.item) === keyOf(tab, item) ? 'bg-brand-500/5' : ''}`}>
                    <p className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">{d.title}</p>
                    <p className="text-xs text-slate-500 truncate capitalize">{d.sub}</p>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {draft && <AddSpotModal draft={draft} onClose={() => setDraft(null)} onSaved={(msg) => { setDraft(null); setMode(null); setNotice({ type: 'ok', text: msg }); load(); }} />}

      <ConfirmDialog
        isOpen={!!confirm}
        onClose={() => setConfirm(null)}
        onConfirm={() => confirm?.run()}
        title={confirm?.title || ''}
        message={confirm?.message || ''}
        confirmText={confirm?.label}
        variant="danger"
        isLoading={busy}
      />
    </div>
  );
};

/** Form for the spot being added at the clicked position. */
const AddSpotModal: React.FC<{
  draft: { mode: Exclude<AddMode, null>; lat: number; lon: number };
  onClose: () => void;
  onSaved: (message: string) => void;
}> = ({ draft, onClose, onSaved }) => {
  const isZone = draft.mode === 'danger' || draft.mode === 'caution';
  const [f, setF] = useState<Record<string, string>>({
    title: '', reason: '', radius: isZone ? '300' : '400', name: '', category: CATEGORIES[0], phone: '', address: '', capacity: '1000', expires: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF((s) => ({ ...s, [k]: e.target.value }));
  const field = 'mt-1 w-full rounded-xl border px-3 py-2 text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100';
  const err = (k: string) => (errors[k] ? <span className="text-xs text-rose-600">{errors[k]}</span> : null);

  const save = async () => {
    setSaving(true);
    setErrors({});
    try {
      if (isZone) {
        await api.post('/api/admin/safety-zones', {
          title: f.title, level: draft.mode, reason: f.reason, latitude: draft.lat, longitude: draft.lon,
          radius_m: Number(f.radius), expires_at: f.expires ? new Date(`${f.expires}T23:59:59`).toISOString() : null,
        });
        onSaved(`${draft.mode === 'danger' ? 'Danger' : 'Caution'} zone "${f.title}" added - travelers nearby now see it on the Safety Map.`);
      } else if (draft.mode === 'facility') {
        if (!f.name.trim()) {
          setErrors({ name: 'Name is required.' });
          return;
        }
        await api.post('/api/admin/facilities', {
          name: f.name.trim(), category: f.category, latitude: draft.lat, longitude: draft.lon, phone: f.phone, address: f.address, is_verified: true, status: 'ACTIVE',
        });
        onSaved(`Safe spot "${f.name}" added as verified.`);
      } else {
        await api.post('/api/admin/crowd-zones', {
          location_name: f.name, latitude: draft.lat, longitude: draft.lon, radius_meters: Number(f.radius), capacity: Number(f.capacity),
        });
        onSaved(`Crowd zone "${f.name}" added.`);
      }
    } catch (e: any) {
      const fieldErrors = e.data?.errors || {};
      const mapped: Record<string, string> = { ...fieldErrors };
      if (fieldErrors.location_name) mapped.name = fieldErrors.location_name;
      if (fieldErrors.radius_m || fieldErrors.radius_meters) mapped.radius = fieldErrors.radius_m || fieldErrors.radius_meters;
      setErrors(Object.keys(mapped).length ? mapped : { form: e.message || 'Could not save' });
    } finally {
      setSaving(false);
    }
  };

  const titles = { danger: 'Mark a danger zone', caution: 'Mark a caution zone', facility: 'Add a safe spot', crowd: 'Add a crowd zone' };
  return (
    <Modal isOpen onClose={() => !saving && onClose()} title={titles[draft.mode]} subtitle={`${draft.lat.toFixed(5)}, ${draft.lon.toFixed(5)}`} maxWidth="lg">
      <div className="space-y-3">
        {errors.form && <p className="text-sm text-rose-600">{errors.form}</p>}
        {isZone ? (
          <>
            <label className="block"><span className="text-xs font-bold">Name</span>
              <input className={`${field} ${errors.title ? 'border-rose-400' : 'border-slate-200 dark:border-slate-700'}`} value={f.title} onChange={set('title')} placeholder="e.g. Unlit underpass near bus stand" />{err('title')}</label>
            <label className="block"><span className="text-xs font-bold">Why travelers should be careful (shown in the app)</span>
              <textarea rows={3} className={`${field} ${errors.reason ? 'border-rose-400' : 'border-slate-200 dark:border-slate-700'}`} value={f.reason} onChange={set('reason')} placeholder="e.g. Several phone snatchings reported to police after dark" />{err('reason')}</label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block"><span className="text-xs font-bold">Radius (m)</span>
                <input type="number" className={`${field} border-slate-200 dark:border-slate-700`} value={f.radius} onChange={set('radius')} />{err('radius')}</label>
              <label className="block"><span className="text-xs font-bold">Show until (optional)</span>
                <input type="date" className={`${field} border-slate-200 dark:border-slate-700`} value={f.expires} onChange={set('expires')} /></label>
            </div>
          </>
        ) : draft.mode === 'facility' ? (
          <>
            <label className="block"><span className="text-xs font-bold">Name</span>
              <input className={`${field} ${errors.name ? 'border-rose-400' : 'border-slate-200 dark:border-slate-700'}`} value={f.name} onChange={set('name')} placeholder="e.g. Shivaji Nagar Police Station" />{err('name')}</label>
            <label className="block"><span className="text-xs font-bold">Type</span>
              <select className={`${field} border-slate-200 dark:border-slate-700`} value={f.category} onChange={set('category')}>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block"><span className="text-xs font-bold">Phone</span><input className={`${field} border-slate-200 dark:border-slate-700`} value={f.phone} onChange={set('phone')} placeholder="+91 …" /></label>
              <label className="block"><span className="text-xs font-bold">Address</span><input className={`${field} border-slate-200 dark:border-slate-700`} value={f.address} onChange={set('address')} /></label>
            </div>
            <p className="text-xs text-slate-500 flex items-center gap-1"><ShieldAlert className="w-3.5 h-3.5" /> Added as <b>verified</b>: travelers see it as "Verified by TrustTrip".</p>
          </>
        ) : (
          <>
            <label className="block"><span className="text-xs font-bold">Name</span>
              <input className={`${field} ${errors.name ? 'border-rose-400' : 'border-slate-200 dark:border-slate-700'}`} value={f.name} onChange={set('name')} placeholder="e.g. Panchganga Ghat" />{err('name')}</label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block"><span className="text-xs font-bold">Radius (m)</span><input type="number" className={`${field} border-slate-200 dark:border-slate-700`} value={f.radius} onChange={set('radius')} />{err('radius')}</label>
              <label className="block"><span className="text-xs font-bold">Capacity</span><input type="number" className={`${field} border-slate-200 dark:border-slate-700`} value={f.capacity} onChange={set('capacity')} />{err('capacity')}</label>
            </div>
          </>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} isLoading={saving}>Add to map</Button>
        </div>
      </div>
    </Modal>
  );
};

export default SafetyMapManagerPage;
