import React, { useRef, useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import api from '../../lib/api';
import { Avatar } from './Avatar';
import { Button } from './Button';

const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * Upload / replace / remove one image through an admin endpoint. The server validates and
 * re-encodes the file; the new public URL is passed to onChange.
 */
export const ImageUpload: React.FC<{
  currentUrl?: string | null;
  name?: string;
  uploadUrl: string;     // POST multipart
  field: 'photo' | 'image';
  removeUrl?: string;    // DELETE
  urlKey: 'photo_url' | 'image_url';
  square?: boolean;
  disabled?: boolean;
  onChange: (url: string | null) => void;
}> = ({ currentUrl, name, uploadUrl, field, removeUrl, urlKey, square, disabled, onChange }) => {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    if (!TYPES.includes(file.type)) return setError('Use a JPG, PNG or WebP image.');
    if (file.size > MAX_BYTES) return setError('Image is too large (max 5 MB).');
    setPreview(URL.createObjectURL(file));
    setBusy(true);
    try {
      const res = await api.upload(uploadUrl, field, file);
      onChange(res[urlKey] || null);
    } catch (err: any) {
      setError(err.message || 'Upload failed');
    } finally {
      setBusy(false);
      setPreview(null);
    }
  };

  const remove = async () => {
    if (!removeUrl) return;
    setBusy(true);
    setError(null);
    try {
      await api.delete(removeUrl);
      onChange(null);
    } catch (err: any) {
      setError(err.message || 'Could not remove');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-4">
      <div className="relative">
        <Avatar src={preview || currentUrl} name={name} size="lg" square={square} />
        {busy && <div className="absolute inset-0 rounded-full bg-slate-900/40 flex items-center justify-center"><span className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" /></div>}
      </div>
      <div className="space-y-1.5">
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={pick} />
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" disabled={busy || disabled} onClick={() => input.current?.click()}
            leftIcon={<ImagePlus className="w-3.5 h-3.5" />}>{currentUrl ? 'Replace' : 'Upload'}</Button>
          {currentUrl && removeUrl && (
            <Button type="button" size="sm" variant="ghost" disabled={busy || disabled} onClick={remove} leftIcon={<Trash2 className="w-3.5 h-3.5" />}>Remove</Button>
          )}
        </div>
        <p className="text-xs text-slate-400">JPG, PNG or WebP · max 5 MB · shown in the TrustTrip app</p>
        {error && <p className="text-xs text-rose-600">{error}</p>}
      </div>
    </div>
  );
};

export default ImageUpload;
