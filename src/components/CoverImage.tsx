import { useEffect, useState } from 'react';
import { Disc3 } from 'lucide-react';

interface CoverImageProps {
  src?: string;
  alt: string;
  className?: string;
  sizeClass?: string;
}

export function CoverImage({ src, alt, className = '', sizeClass = 'w-12 h-12' }: CoverImageProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div
        className={`${sizeClass} ${className} flex items-center justify-center bg-gradient-to-br from-zinc-800 via-zinc-900 to-black text-zinc-500 shrink-0`}
        aria-label={alt}
      >
        <Disc3 className="w-1/2 h-1/2 opacity-75" />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`${sizeClass} ${className} object-cover bg-zinc-900 shrink-0`}
    />
  );
}
