'use client';

import React, { useState } from 'react';
import { Map as MapIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { mapUrls } from '@/utils/mapUrls';

interface MapOverviewThumbProps {
    name: string;
    folder?: string | null;
    className?: string;
    imgClassName?: string;
    alt?: string;
}

/** Lazy overview.webp thumbnail with icon fallback. */
export const MapOverviewThumb: React.FC<MapOverviewThumbProps> = ({
    name,
    folder,
    className,
    imgClassName,
    alt,
}) => {
    const [failed, setFailed] = useState(false);
    const src = mapUrls(folder, name).overview;

    return (
        <div
            className={cn(
                'relative overflow-hidden bg-zinc-900/80 flex items-center justify-center',
                className,
            )}
        >
            {!failed ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                    src={src}
                    alt={alt ?? name}
                    loading="lazy"
                    decoding="async"
                    className={cn('h-full w-full object-cover', imgClassName)}
                    onError={() => setFailed(true)}
                />
            ) : (
                <MapIcon className="h-5 w-5 text-zinc-500" />
            )}
        </div>
    );
};
