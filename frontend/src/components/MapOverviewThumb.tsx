'use client';

import React, { useMemo, useState } from 'react';
import { Map as MapIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { mapUrls } from '@/utils/mapUrls';

interface MapOverviewThumbProps {
    name: string;
    folder?: string | null;
    className?: string;
    imgClassName?: string;
    alt?: string;
    /** Bust browser cache after AI overwrite / retile. */
    cacheBust?: number | string | null;
}

function withCacheBust(url: string, cacheBust?: number | string | null): string {
    if (cacheBust == null || cacheBust === '') return url;
    return `${url}${url.includes('?') ? '&' : '?'}v=${cacheBust}`;
}

/** Lazy overview.webp thumbnail; falls back to original, then icon. */
export const MapOverviewThumb: React.FC<MapOverviewThumbProps> = ({
    name,
    folder,
    className,
    imgClassName,
    alt,
    cacheBust,
}) => {
    const urls = useMemo(() => mapUrls(folder, name), [folder, name]);
    const candidates = useMemo(
        () => [
            withCacheBust(urls.overview, cacheBust),
            withCacheBust(urls.original, cacheBust),
        ],
        [urls.overview, urls.original, cacheBust]
    );
    const [index, setIndex] = useState(0);
    const [prevCandidates, setPrevCandidates] = useState(candidates);
    if (prevCandidates !== candidates) {
        setPrevCandidates(candidates);
        setIndex(0);
    }

    const src = candidates[Math.min(index, candidates.length - 1)];
    const exhausted = index >= candidates.length;

    return (
        <div
            className={cn(
                'relative overflow-hidden bg-zinc-900/80 flex items-center justify-center',
                className,
            )}
        >
            {!exhausted ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                    key={src}
                    src={src}
                    alt={alt ?? name}
                    loading="lazy"
                    decoding="async"
                    className={cn('h-full w-full object-cover', imgClassName)}
                    onError={() => setIndex((i) => i + 1)}
                />
            ) : (
                <MapIcon className="h-5 w-5 text-zinc-500" />
            )}
        </div>
    );
};
