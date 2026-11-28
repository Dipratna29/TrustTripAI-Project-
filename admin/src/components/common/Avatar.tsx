import React, { useState } from 'react';

const SIZES = { sm: 'w-9 h-9 text-xs', md: 'w-12 h-12 text-sm', lg: 'w-20 h-20 text-2xl', xl: 'w-28 h-28 text-3xl' };

/** Photo when available (falls back to initials if missing or it fails to load). */
export const Avatar: React.FC<{ src?: string | null; name?: string | null; size?: keyof typeof SIZES; square?: boolean; className?: string }> = ({
  src, name, size = 'sm', square = false, className = '',
}) => {
  const [failed, setFailed] = useState(false);
  const initials = (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('') || '?';
  const shape = square ? 'rounded-xl' : 'rounded-full';
  if (src && !failed) {
    return (
      <img
        src={src}
        alt={name ? `${name}` : ''}
        loading="lazy"
        onError={() => setFailed(true)}
        className={`${SIZES[size]} ${shape} object-cover shrink-0 border border-slate-200 dark:border-slate-700 bg-slate-100 ${className}`}
      />
    );
  }
  return (
    <div className={`${SIZES[size]} ${shape} shrink-0 bg-gradient-to-tr from-brand-600 to-brand-400 text-white font-bold flex items-center justify-center ${className}`}>
      {initials}
    </div>
  );
};

export default Avatar;
