import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MapPin, Pencil, Plus, RefreshCw, Trash2, Users } from 'lucide-react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { Button } from '../../components/common/Button';
import { Badge } from '../../components/common/Badge';
import { Modal } from '../../components/common/Modal';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { Skeleton } from '../../components/common/Skeleton';
import { Avatar } from '../../components/common/Avatar';
import { Link } from 'react-router-dom';

interface Zone {
  location_id: number;
  location_name: string;
  latitude: number;
  longitude: number;
  radius_meters: number;
  capacity: number;
  status: string;
  crowd_count: number;
  occupancy_percentage: number;
  crowd_status: string;
}
interface Occupant { user_id: number; name: string; username: string; profile_photo_url?: string | null; seen_at?: string; place?: string | null }
const ago = (iso?: string) => {
  if (!iso) return '';
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};
type Form = { location_name: string; latitude: string; longitude: string; radius_meters: string; capacity: string; status: string };
const EMPTY: Form = { location_name: '', latitude: '', longitude: '', radius_meters: '500', capacity: '1000', status: 'ACTIVE' };
const tone = (s: string) => (s === 'HIGH' || s === 'OVERCROWDED' ? 'danger' : s === 'MODERATE' ? 'warning' : 'success');
const color = (s: string) => (s === 'HIGH' || s === 'OVERCROWDED' ? '#dc2626' : s === 'MODERATE' ? '#eab308' : '#16a34a');

/** Click on the satellite map to place the zone; the circle shows its radius. */
const PickerMap: React.FC<{ lat?: number; lon?: number; radius: number; onPick: (lat: number, lon: number) => void }> = ({ lat, lon, radius, onPick }) => {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const circle = useRef<L.Circle | null>(null);
  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current).setView(lat != null && lon != null ? [lat, lon] : [16.7, 74.45], lat != null ? 15 : 11);
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 18, attribution: 'Tiles &copy; Esri' }).addTo(m);
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 18 }).addTo(m);
    m.on('click', (e: L.LeafletMouseEvent) => onPick(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6))));
    map.current = m;
    setTimeout(() => m.invalidateSize(), 200); // modal animation
    return () => {
      m.remove();
      map.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    circle.current?.remove();
    if (lat == null || lon == null || Number.isNaN(lat) || Number.isNaN(lon)) return;
    circle.current = L.circle([lat, lon], { radius: radius || 500, color: '#00C292', weight: 2, fillOpacity: 0.2 }).addTo(m);
  }, [lat, lon, radius]);
  return <div ref={el} className="h-64 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 z-0" />;
};

export const CrowdZonesPage: React.FC = () => {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('facilities:write');
  const canSeePeople = hasPermission('users:read');
  const [peopleZone, setPeopleZone] = useState<Zone | null>(null);
  const [people, setPeople] = useState<Occupant[] | null>(null);
  const [peopleError, setPeopleError] = useState<string | null>(null);

  const showPeople = async (z: Zone) => {
    setPeopleZone(z);
    setPeople(null);
    setPeopleError(null);
    try {
      const res = await api.get(`/api/admin/crowd-zones/${z.location_id}/people`);
      setPeople(res.people || []);
    } catch (e: any) {
      setPeopleError(e.message || 'Could not load the people in this zone');
    }
  };
  const [zones, setZones] = useState<Zone[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Zone | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Form>(EMPTY);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [toDelete, setToDelete] = useState<Zone | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get('/api/admin/crowd-zones');
      setZones(res.data || []);
    } catch (e: any) {
      setError(e.message || 'Could not load crowd zones');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 30000); // live occupancy
    return () => clearInterval(t);
  }, [load]);

  const openNew = () => {
    setEditing(null);
    setForm(EMPTY);
    setFieldErrors({});
    setOpen(true);
  };
  const openEdit = (z: Zone) => {
    setEditing(z);
    setForm({
      location_name: z.location_name, latitude: String(z.latitude), longitude: String(z.longitude),
      radius_meters: String(z.radius_meters), capacity: String(z.capacity), status: z.status || 'ACTIVE',
    });
    setFieldErrors({});
    setOpen(true);
  };

  const save = async () => {
    setSaving(true);
    setFieldErrors({});
    const body = {
      location_name: form.location_name, latitude: Number(form.latitude), longitude: Number(form.longitude),
      radius_meters: Number(form.radius_meters), capacity: Number(form.capacity), status: form.status,
    };
    try {
      if (editing) await api.put(`/api/admin/crowd-zones/${editing.location_id}`, body);
      else await api.post('/api/admin/crowd-zones', body);
      setOpen(false);
      load();
    } catch (e: any) {
      setFieldErrors(e.data?.errors || { form: e.message || 'Could not save' });
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await api.delete(`/api/admin/crowd-zones/${toDelete.location_id}`);
      setToDelete(null);
      load();
    } catch (e: any) {
      setError(e.message || 'Could not delete');
    } finally {
      setDeleting(false);
    }
  };

  const input = (key: keyof Form, label: string, type = 'text', hint?: string) => (
    <label className="block">
      <span className="text-xs font-bold text-slate-600 dark:text-slate-300">{label}</span>
      <input
        type={type}
        value={form[key]}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        className={`mt-1 w-full rounded-xl border px-3 py-2 text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 ${fieldErrors[key] ? 'border-rose-400' : 'border-slate-200 dark:border-slate-700'}`}
      />
      {fieldErrors[key] ? <span className="text-xs text-rose-600">{fieldErrors[key]}</span> : hint ? <span className="text-xs text-slate-400">{hint}</span> : null}
    </label>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900 dark:text-slate-100">Crowd Zones</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">Monitored places shown on the app's Crowd and Safety Map screens. Occupancy counts travelers whose GPS check-in from the last 30 minutes is inside the zone.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={load} leftIcon={<RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />}>Refresh</Button>
          {canWrite && <Button size="sm" onClick={openNew} leftIcon={<Plus className="w-4 h-4" />}>Add zone</Button>}
        </div>
      </div>

      {error && <div className="p-3 rounded-xl bg-amber-50 text-amber-800 text-sm">{error}</div>}

      {loading && !zones.length ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-44 rounded-2xl" />)}</div>
      ) : zones.length === 0 ? (
        <div className="p-10 text-center rounded-2xl border border-dashed border-slate-300 dark:border-slate-700">
          <MapPin className="w-8 h-8 mx-auto text-slate-400" />
          <p className="mt-2 font-bold text-slate-700 dark:text-slate-200">No crowd zones yet</p>
          <p className="text-sm text-slate-500">Add busy places (markets, ghats, stations) so travelers can see how crowded they are.</p>
          {canWrite && <Button className="mt-4" size="sm" onClick={openNew}>Add the first zone</Button>}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {zones.map((z) => (
            <div key={z.location_id} className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="font-extrabold text-slate-900 dark:text-slate-100 truncate">{z.location_name}</h3>
                  <p className="text-xs text-slate-500">{z.latitude.toFixed(4)}, {z.longitude.toFixed(4)} · radius {z.radius_meters} m</p>
                </div>
                <Badge variant={z.status === 'ACTIVE' ? tone(z.crowd_status) as any : 'neutral'} dot>
                  {z.status === 'ACTIVE' ? z.crowd_status : 'INACTIVE'}
                </Badge>
              </div>
              <div className="mt-4">
                <div className="flex justify-between text-sm mb-1">
                  <span className="flex items-center gap-1 text-slate-600 dark:text-slate-300"><Users className="w-4 h-4" /> {z.crowd_count} / {z.capacity}</span>
                  <span className="font-black" style={{ color: color(z.crowd_status) }}>{z.occupancy_percentage}%</span>
                </div>
                <div className="h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div className="h-full rounded-full transition-all" style={{ width: `${Math.min(100, z.occupancy_percentage)}%`, background: color(z.crowd_status) }} />
                </div>
              </div>
              <div className="flex gap-2 mt-4">
                <a className="text-xs font-bold text-brand-600 self-center" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${z.latitude},${z.longitude}`}>Open map ↗</a>
                {canSeePeople && z.status === 'ACTIVE' && (
                  <button onClick={() => showPeople(z)} disabled={!z.crowd_count}
                    className="text-xs font-bold text-blue-600 disabled:text-slate-400 self-center flex items-center gap-1">
                    <Users className="w-3.5 h-3.5" /> {z.crowd_count ? `${z.crowd_count} inside` : 'Nobody inside'}
                  </button>
                )}
                {canWrite && (
                  <div className="ml-auto flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => openEdit(z)} leftIcon={<Pencil className="w-3.5 h-3.5" />}>Edit</Button>
                    <Button size="sm" variant="ghost" onClick={() => setToDelete(z)} leftIcon={<Trash2 className="w-3.5 h-3.5" />}>Delete</Button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal isOpen={open} onClose={() => !saving && setOpen(false)} title={editing ? 'Edit crowd zone' : 'Add crowd zone'}
        subtitle="Click on the map to place the zone" maxWidth="2xl">
        <div className="space-y-4">
          <PickerMap
            key={editing?.location_id ?? 'new'}
            lat={form.latitude ? Number(form.latitude) : undefined}
            lon={form.longitude ? Number(form.longitude) : undefined}
            radius={Number(form.radius_meters)}
            onPick={(lat, lon) => setForm((f) => ({ ...f, latitude: String(lat), longitude: String(lon) }))}
          />
          {fieldErrors.form && <p className="text-sm text-rose-600">{fieldErrors.form}</p>}
          {input('location_name', 'Name', 'text', 'e.g. Panchganga Ghat')}
          <div className="grid grid-cols-2 gap-3">
            {input('latitude', 'Latitude', 'number')}
            {input('longitude', 'Longitude', 'number')}
            {input('radius_meters', 'Radius (m)', 'number', '50 - 5000')}
            {input('capacity', 'Capacity (people)', 'number')}
          </div>
          <label className="block">
            <span className="text-xs font-bold text-slate-600 dark:text-slate-300">Status</span>
            <select value={form.status} onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))}
              className="mt-1 w-full rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
              <option value="ACTIVE">Active (shown in the app)</option>
              <option value="INACTIVE">Inactive (hidden)</option>
            </select>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
            <Button onClick={save} isLoading={saving}>{editing ? 'Save changes' : 'Create zone'}</Button>
          </div>
        </div>
      </Modal>

      <Modal isOpen={!!peopleZone} onClose={() => setPeopleZone(null)} title={`People in ${peopleZone?.location_name || ''}`}
        subtitle="Travelers whose latest GPS check-in is inside this zone's radius">
        {peopleError ? (
          <p className="text-sm text-rose-600">{peopleError}</p>
        ) : people === null ? (
          <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div>
        ) : people.length === 0 ? (
          <p className="text-sm text-slate-500">Nobody is inside this zone right now.</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800 max-h-96 overflow-y-auto">
            {people.map((p) => (
              <li key={p.user_id} className="py-2.5 flex items-center gap-3">
                <Avatar src={p.profile_photo_url} name={p.name} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">{p.name}</p>
                  <p className="text-xs text-slate-500 truncate">@{p.username}{p.place ? ` · ${p.place}` : ''}</p>
                </div>
                <div className="text-right">
                  <p className="text-[11px] font-bold text-emerald-600">{ago(p.seen_at)}</p>
                  <Link to={`/users/${p.user_id}`} className="text-[11px] font-semibold text-brand-600">Profile</Link>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-between items-center pt-4">
          <Link to="/user-map" className="text-xs font-bold text-brand-600">Open User Map →</Link>
          <Button variant="ghost" onClick={() => setPeopleZone(null)}>Close</Button>
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={!!toDelete}
        onClose={() => setToDelete(null)}
        onConfirm={remove}
        title={`Delete "${toDelete?.location_name}"?`}
        message="The zone disappears from the app's Crowd and Safety Map screens. Past check-in history is kept."
        confirmText="Delete zone"
        variant="danger"
        isLoading={deleting}
      />
    </div>
  );
};

export default CrowdZonesPage;
