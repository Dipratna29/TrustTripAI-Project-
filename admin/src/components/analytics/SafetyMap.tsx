import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

export interface SafetyMapData {
  sos: { id: number; latitude: number; longitude: number; status: string; type?: string; username?: string; created_at?: string; location_name?: string }[];
  complaints: { id: number; latitude: number; longitude: number; category?: string; status?: string; created_at?: string }[];
  zones: { id: string; level: 'danger' | 'caution'; latitude: number; longitude: number; radius_m: number; reports: number; sos_count: number; complaint_count: number; last_report_date?: string }[];
  facilities: { id: number; name: string; category?: string; latitude: number; longitude: number; is_verified?: boolean }[];
  crowd: { id: number; name: string; latitude: number; longitude: number; radius_m?: number; occupancy: number; status: string; count: number; capacity?: number }[];
  admin_zones?: { id: number; title: string; level: 'danger' | 'caution'; latitude: number; longitude: number; radius_m: number; reason?: string }[];
}

type LayerKey = 'zones' | 'sos' | 'complaints' | 'facilities' | 'crowd';

const LAYERS: { key: LayerKey; label: string; color: string }[] = [
  { key: 'zones', label: 'Danger / caution zones', color: '#dc2626' },
  { key: 'sos', label: 'SOS alerts', color: '#f43f5e' },
  { key: 'complaints', label: 'Complaints', color: '#f59e0b' },
  { key: 'facilities', label: 'Verified facilities', color: '#16a34a' },
  { key: 'crowd', label: 'Crowd zones', color: '#5B8DEF' },
];

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const crowdColor = (s: string) => (s === 'HIGH' || s === 'OVERCROWDED' ? '#dc2626' : s === 'MODERATE' ? '#eab308' : '#16a34a');

/** Satellite safety map for admins (Esri imagery, key-less). Individual SOS points are visible to admins only. */
export const SafetyMap: React.FC<{ data: SafetyMapData; height?: number }> = ({ data, height = 460 }) => {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const groups = useRef<Partial<Record<LayerKey, L.LayerGroup>>>({});
  const [visible, setVisible] = useState<Record<LayerKey, boolean>>({ zones: true, sos: true, complaints: false, facilities: true, crowd: true });

  // Create the map once
  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: true, attributionControl: true }).setView([20.6, 78.9], 5);
    const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
    const satellite = L.layerGroup([
      L.tileLayer(`${ESRI}World_Imagery/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, maxNativeZoom: 18, attribution: 'Tiles &copy; Esri, Maxar, Earthstar Geographics' }),
      L.tileLayer(`${ESRI}Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, maxNativeZoom: 18 }),
    ]);
    const streets = L.tileLayer(`${ESRI}World_Street_Map/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, maxNativeZoom: 18, attribution: 'Tiles &copy; Esri' });
    satellite.addTo(m);
    L.control.layers({ Satellite: satellite, Map: streets }, undefined, { position: 'topright' }).addTo(m);
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
      groups.current = {};
    };
  }, []);

  // (Re)draw data layers
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    Object.values(groups.current).forEach((g) => g?.remove());
    const g: Partial<Record<LayerKey, L.LayerGroup>> = {
      zones: L.layerGroup(), sos: L.layerGroup(), complaints: L.layerGroup(), facilities: L.layerGroup(), crowd: L.layerGroup(),
    };
    const bounds: L.LatLngExpression[] = [];

    data.zones.forEach((z) => {
      const color = z.level === 'danger' ? '#dc2626' : '#eab308';
      L.circle([z.latitude, z.longitude], { radius: z.radius_m, color, weight: 2, fillColor: color, fillOpacity: z.level === 'danger' ? 0.3 : 0.22 })
        .bindPopup(`<b>${z.level === 'danger' ? 'Danger zone' : 'Caution area'}</b><br/>${z.reports} reports (${z.sos_count} SOS, ${z.complaint_count} complaints)<br/>Latest: ${esc(z.last_report_date)}`)
        .addTo(g.zones!);
      bounds.push([z.latitude, z.longitude]);
    });
    (data.admin_zones || []).forEach((z) => {
      const color = z.level === 'danger' ? '#b91c1c' : '#ca8a04';
      L.circle([z.latitude, z.longitude], { radius: z.radius_m, color, weight: 3, fillColor: color, fillOpacity: 0.32 })
        .bindPopup(`<b>${esc(z.title)}</b> (marked ${z.level} zone)<br/>${esc(z.reason)}<br/><a href="/safety-map">Manage</a>`)
        .addTo(g.zones!);
      bounds.push([z.latitude, z.longitude]);
    });
    data.sos.forEach((s) => {
      const active = s.status === 'ACTIVE' || s.status === 'ACKNOWLEDGED';
      L.circleMarker([s.latitude, s.longitude], { radius: active ? 9 : 6, color: '#fff', weight: 2, fillColor: active ? '#e11d48' : '#fb7185', fillOpacity: 1 })
        .bindPopup(`<b>SOS #${s.id}</b> · ${esc(s.status)}<br/>${esc(s.type || 'General SOS')} · @${esc(s.username)}<br/>${when(s.created_at)}<br/><a href="/sos">Open SOS console</a>`)
        .addTo(g.sos!);
      bounds.push([s.latitude, s.longitude]);
    });
    data.complaints.forEach((c) => {
      L.circleMarker([c.latitude, c.longitude], { radius: 5, color: '#fff', weight: 1.5, fillColor: '#f59e0b', fillOpacity: 1 })
        .bindPopup(`<b>Complaint CMP-${c.id}</b><br/>${esc(c.category)} · ${esc(c.status)}<br/>${when(c.created_at)}`)
        .addTo(g.complaints!);
    });
    data.facilities.forEach((f) => {
      L.circleMarker([f.latitude, f.longitude], { radius: 6, color: '#fff', weight: 2, fillColor: f.is_verified ? '#16a34a' : '#64748b', fillOpacity: 1 })
        .bindPopup(`<b>${esc(f.name)}</b><br/>${esc(f.category)}${f.is_verified ? ' · verified' : ' · unverified'}`)
        .addTo(g.facilities!);
    });
    data.crowd.forEach((z) => {
      const color = crowdColor(z.status);
      L.circle([z.latitude, z.longitude], { radius: z.radius_m || 300, color, weight: 2, dashArray: '6 4', fillColor: color, fillOpacity: 0.12 })
        .bindPopup(`<b>${esc(z.name)}</b><br/>Crowd ${esc(z.status.toLowerCase())} · ${z.occupancy}% (${z.count}/${z.capacity ?? '?'})`)
        .addTo(g.crowd!);
    });

    (Object.keys(g) as LayerKey[]).forEach((k) => visible[k] && g[k]!.addTo(m));
    groups.current = g;
    // Zoom to where most activity is: keep points within 800 km of the median position, so a few
    // far-away records (e.g. Android-emulator test data at Google HQ) don't zoom the map out to the world.
    const pts = bounds as L.LatLngTuple[];
    if (pts.length) {
      const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
      const centre = L.latLng(median(pts.map((p) => p[0])), median(pts.map((p) => p[1])));
      const core = pts.filter((p) => centre.distanceTo(L.latLng(p[0], p[1])) < 800000);
      m.fitBounds(L.latLngBounds(core.length ? core : pts).pad(0.2), { maxZoom: 14 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  // Toggle layers without redrawing
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    (Object.keys(groups.current) as LayerKey[]).forEach((k) => {
      const layer = groups.current[k];
      if (!layer) return;
      if (visible[k] && !m.hasLayer(layer)) layer.addTo(m);
      if (!visible[k] && m.hasLayer(layer)) layer.remove();
    });
  }, [visible]);

  const counts = useMemo(
    () => ({ zones: data.zones.length + (data.admin_zones?.length || 0), sos: data.sos.length, complaints: data.complaints.length, facilities: data.facilities.length, crowd: data.crowd.length }),
    [data]
  );

  return (
    <div>
      <div className="flex flex-wrap gap-2 mb-3">
        {LAYERS.map((l) => (
          <button
            key={l.key}
            type="button"
            onClick={() => setVisible((v) => ({ ...v, [l.key]: !v[l.key] }))}
            aria-pressed={visible[l.key]}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-bold border transition ${
              visible[l.key]
                ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 dark:border-white'
                : 'bg-white text-slate-600 border-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-700'
            }`}
          >
            <span className="w-2.5 h-2.5 rounded-full" style={{ background: l.color }} />
            {l.label} <span className="opacity-60">{counts[l.key]}</span>
          </button>
        ))}
      </div>
      <div ref={el} style={{ height }} className="w-full rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 z-0" />
    </div>
  );
};
