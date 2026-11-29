import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Crosshair, MapPin, RefreshCw, Search, Users } from 'lucide-react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import api from '../../lib/api';
import { Button } from '../../components/common/Button';
import { Avatar } from '../../components/common/Avatar';
import { Skeleton } from '../../components/common/Skeleton';

interface Person {
  user_id: number;
  name: string;
  username: string;
  profile_photo_url?: string | null;
  status: string;
  latitude: number;
  longitude: number;
  accuracy_m?: number | null;
  source: 'gps' | 'manual';
  seen_at?: string;
  place?: string | null;
  live: boolean;
  zones: string[];
}
interface Zone { location_id: number; location_name: string; latitude: number; longitude: number; radius_meters: number }
interface MapData {
  live_minutes: number;
  summary: { total_users: number; with_location: number; manual_only: number; live: number; in_zones: number; without_location: number };
  users: Person[];
  zones: Zone[];
}
type Filter = 'all' | 'live' | 'zones' | 'manual';

const REFRESH_MS = 60_000;
const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

function ago(iso?: string): string {
  if (!iso) return 'unknown';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d < 31 ? `${d} day${d === 1 ? '' : 's'} ago` : new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

const ring = (p: Person) => (p.source === 'manual' ? '#f59e0b' : p.live ? '#16a34a' : '#94a3b8');

function markerIcon(p: Person): L.DivIcon {
  const initials = esc((p.name || p.username || '?').split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join(''));
  const inner = p.profile_photo_url
    ? `<img src="${esc(p.profile_photo_url)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:50%" onerror="this.remove()"/>`
    : '';
  const style = `width:34px;height:34px;border-radius:50%;border:3px ${p.source === 'manual' ? 'dashed' : 'solid'} ${ring(p)};` +
    `background:#0f766e;color:#fff;font:700 12px/28px Arial;text-align:center;box-shadow:0 2px 6px rgba(0,0,0,.35);overflow:hidden`;
  const pulse = p.live ? `<span style="position:absolute;right:-2px;bottom:-2px;width:11px;height:11px;border-radius:50%;background:#22c55e;border:2px solid #fff"></span>` : '';
  return L.divIcon({ className: '', iconSize: [34, 34], iconAnchor: [17, 17], popupAnchor: [0, -16],
    html: `<div style="position:relative"><div style="${style}">${inner || initials}</div>${pulse}</div>` });
}

function popupHtml(p: Person): string {
  const where = p.source === 'manual' ? 'Place chosen in the app (not GPS)' : p.live ? 'Live GPS position' : 'Last GPS position';
  return `<div style="min-width:190px;font:13px Arial">
    <b>${esc(p.name)}</b> <span style="color:#64748b">@${esc(p.username)}</span><br/>
    <span style="color:${ring(p)};font-weight:700">${where}</span> · ${esc(ago(p.seen_at))}<br/>
    ${p.place ? `${esc(p.place)}<br/>` : ''}
    ${p.zones.length ? `In: <b>${p.zones.map(esc).join(', ')}</b><br/>` : ''}
    ${p.accuracy_m ? `<span style="color:#64748b">±${Math.round(p.accuracy_m)} m</span><br/>` : ''}
    <a href="/users/${p.user_id}">Open profile →</a>
  </div>`;
}

/** Bounds of the main cluster, ignoring far-away outliers (e.g. emulator test positions). */
function clusterBounds(points: [number, number][]): L.LatLngBounds | null {
  if (!points.length) return null;
  const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const c = L.latLng(med(points.map((p) => p[0])), med(points.map((p) => p[1])));
  const near = points.filter((p) => c.distanceTo(L.latLng(p[0], p[1])) < 300_000);
  return L.latLngBounds(near.length ? near : points);
}

export const UserMapPage: React.FC = () => {
  const [data, setData] = useState<MapData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const markers = useRef<Map<number, L.Marker>>(new Map());
  const fitted = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get<MapData & { success: boolean }>('/api/admin/user-map');
      setData(res);
      setError(null);
    } catch (err: any) {
      setError(err?.status === 403 ? 'You need permission to view users to see their locations.' : err.message || 'Could not load user locations.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  // Map once
  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current).setView([20.6, 78.9], 5);
    const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
    const satellite = L.layerGroup([
      L.tileLayer(`${ESRI}World_Imagery/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, maxNativeZoom: 18, attribution: 'Tiles &copy; Esri, Maxar, Earthstar Geographics' }),
      L.tileLayer(`${ESRI}Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, maxNativeZoom: 18 }),
    ]);
    const streets = L.tileLayer(`${ESRI}World_Street_Map/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, maxNativeZoom: 18, attribution: 'Tiles &copy; Esri' });
    streets.addTo(m);
    L.control.layers({ Map: streets, Satellite: satellite }, undefined, { position: 'topright' }).addTo(m);
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
    };
  }, []);

  const visible = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return data.users.filter((p) => {
      if (filter === 'live' && !p.live) return false;
      if (filter === 'zones' && !(p.live && p.zones.length)) return false;
      if (filter === 'manual' && p.source !== 'manual') return false;
      return !q || `${p.name} ${p.username} ${p.place || ''} ${p.zones.join(' ')}`.toLowerCase().includes(q);
    });
  }, [data, filter, query]);

  // Draw zones and people
  useEffect(() => {
    const m = map.current;
    if (!m || !data) return;
    layer.current?.remove();
    const g = L.layerGroup();
    markers.current.clear();
    data.zones.forEach((z) => {
      L.circle([z.latitude, z.longitude], { radius: z.radius_meters, color: '#2563eb', weight: 2, fillOpacity: 0.08, dashArray: '6 4' })
        .bindTooltip(esc(z.location_name), { direction: 'center', opacity: 0.85 })
        .addTo(g);
    });
    visible.forEach((p) => {
      const mk = L.marker([p.latitude, p.longitude], { icon: markerIcon(p), zIndexOffset: p.live ? 1000 : 0 }).bindPopup(popupHtml(p));
      mk.addTo(g);
      markers.current.set(p.user_id, mk);
    });
    g.addTo(m);
    layer.current = g;
    if (!fitted.current && visible.length) {
      const b = clusterBounds(visible.map((p) => [p.latitude, p.longitude]));
      if (b) m.fitBounds(b.pad(0.2), { maxZoom: 15 });
      fitted.current = true;
    }
  }, [data, visible]);

  const focus = (p: Person) => {
    const m = map.current;
    const mk = markers.current.get(p.user_id);
    if (!m || !mk) return;
    m.flyTo([p.latitude, p.longitude], Math.max(m.getZoom(), 16), { duration: 0.8 });
    setTimeout(() => mk.openPopup(), 850);
  };

  const fitAll = () => {
    const b = clusterBounds(visible.map((p) => [p.latitude, p.longitude]));
    if (b && map.current) map.current.fitBounds(b.pad(0.2), { maxZoom: 15 });
  };

  const s = data?.summary;
  const chips: { key: Filter; label: string; count?: number }[] = [
    { key: 'all', label: 'Everyone', count: data?.users.length },
    { key: 'live', label: 'Live now', count: s?.live },
    { key: 'zones', label: 'In crowd zones', count: s?.in_zones },
    { key: 'manual', label: 'Chosen places', count: s?.manual_only },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900 dark:text-slate-100 flex items-center gap-2"><MapPin className="w-6 h-6 text-brand-600" /> User Map</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Last known location of every traveler. <b>Live</b> means a GPS check-in in the last {data?.live_minutes ?? 30} minutes; updates every minute.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={load} leftIcon={<RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />}>Refresh</Button>
      </div>

      {error && <div className="p-3 rounded-xl bg-amber-50 text-amber-800 text-sm">{error}</div>}

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {[
          { label: 'Live now', value: s?.live, tone: 'text-emerald-600' },
          { label: 'In crowd zones', value: s?.in_zones, tone: 'text-blue-600' },
          { label: 'With GPS location', value: s?.with_location, tone: 'text-slate-900 dark:text-slate-100' },
          { label: 'Chosen place only', value: s?.manual_only, tone: 'text-amber-600' },
          { label: 'No location yet', value: s?.without_location, tone: 'text-slate-400' },
        ].map((k) => (
          <div key={k.label} className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <p className="text-xs font-semibold text-slate-500">{k.label}</p>
            {data ? <p className={`text-2xl font-black ${k.tone}`}>{k.value ?? 0}</p> : <Skeleton className="h-7 w-12 mt-1" />}
          </div>
        ))}
      </div>

      <div className="flex flex-col md:flex-row md:items-center gap-3">
        <div className="flex flex-wrap gap-2">
          {chips.map((c) => (
            <button key={c.key} onClick={() => setFilter(c.key)}
              className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-colors ${filter === c.key
                ? 'bg-brand-600 text-white border-brand-600' : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-brand-400'}`}>
              {c.label}{c.count != null ? ` · ${c.count}` : ''}
            </button>
          ))}
        </div>
        <div className="md:ml-auto relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, place or zone"
            className="pl-9 pr-3 py-2 w-full md:w-72 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100" />
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 relative rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800">
          <div ref={el} className="h-[560px] w-full z-0" />
          <button onClick={fitAll} title="Fit everyone on the map"
            className="absolute left-3 bottom-3 z-[400] px-3 py-1.5 rounded-lg bg-white/95 text-slate-700 text-xs font-bold shadow flex items-center gap-1">
            <Crosshair className="w-3.5 h-3.5" /> Fit all
          </button>
          <div className="absolute right-3 bottom-3 z-[400] px-3 py-2 rounded-lg bg-white/95 text-[11px] text-slate-600 shadow space-y-1">
            <div className="flex items-center gap-2"><span className="w-3 h-3 rounded-full border-2 border-emerald-600" /> Live GPS</div>
            <div className="flex items-center gap-2"><span className="w-3 h-3 rounded-full border-2 border-slate-400" /> Older GPS</div>
            <div className="flex items-center gap-2"><span className="w-3 h-3 rounded-full border-2 border-dashed border-amber-500" /> Chosen place</div>
            <div className="flex items-center gap-2"><span className="w-3 h-3 rounded-full border-2 border-dashed border-blue-600" /> Crowd zone</div>
          </div>
        </div>

        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col max-h-[560px]">
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center gap-2 text-sm font-bold text-slate-700 dark:text-slate-200">
            <Users className="w-4 h-4" /> {visible.length} traveler{visible.length === 1 ? '' : 's'}
          </div>
          <div className="overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
            {loading && !data
              ? [0, 1, 2, 3].map((i) => <div key={i} className="p-3"><Skeleton className="h-10" /></div>)
              : visible.length === 0
              ? <p className="p-6 text-sm text-center text-slate-500">No travelers match this filter.</p>
              : visible.map((p) => (
                <button key={p.user_id} onClick={() => focus(p)} className="w-full text-left p-3 flex items-center gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/60">
                  <div className="relative">
                    <Avatar src={p.profile_photo_url} name={p.name} />
                    {p.live && <span className="absolute -right-0.5 -bottom-0.5 w-3 h-3 rounded-full bg-emerald-500 border-2 border-white dark:border-slate-900" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">{p.name}</p>
                    <p className="text-xs text-slate-500 truncate">
                      {p.source === 'manual' ? 'Chosen: ' : ''}{p.place || `${p.latitude.toFixed(4)}, ${p.longitude.toFixed(4)}`}
                    </p>
                    {p.live && p.zones.length > 0 && <p className="text-[11px] font-semibold text-blue-600 truncate">In {p.zones.join(', ')}</p>}
                  </div>
                  <div className="text-right shrink-0">
                    <p className={`text-[11px] font-bold ${p.live ? 'text-emerald-600' : p.source === 'manual' ? 'text-amber-600' : 'text-slate-400'}`}>{ago(p.seen_at)}</p>
                    <Link to={`/users/${p.user_id}`} onClick={(e) => e.stopPropagation()} className="text-[11px] text-brand-600 font-semibold">Profile</Link>
                  </div>
                </button>
              ))}
          </div>
        </div>
      </div>
      <p className="text-xs text-slate-400">
        Positions come from the TrustTrip app while it is open: a check-in every few minutes and whenever the GPS location changes. Saved GPS places are rounded to about 100 m. Only admins who can view users see this page.
      </p>
    </div>
  );
};

export default UserMapPage;
