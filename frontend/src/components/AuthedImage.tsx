'use client';

import React, { useEffect, useState } from 'react';
import { authService } from '@/services/auth';

interface AuthedImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
    src: string;
}

// Session-lifetime blob cache keyed by full URL: dedupes the authed fetch for
// re-renders, remounts, and multiple consumers of the same image. Entries are
// never revoked (revoking while displayed can blank <img>); callers that need
// fresh content must change the URL (e.g. the tavern art ?v= revision).
const blobCache = new Map<string, Promise<string>>();

function cachedBlobUrl(src: string): Promise<string> {
    const hit = blobCache.get(src);
    if (hit) return hit;
    const pending = (async () => {
        const res = await fetch(src, {
            headers: { ...authService.getAuthHeader() },
        });
        if (!res.ok) throw new Error('Failed to load image');
        const blob = await res.blob();
        return URL.createObjectURL(blob);
    })();
    void pending.catch(() => {
        // Failed loads are not cached so a later mount can retry.
        if (blobCache.get(src) === pending) blobCache.delete(src);
    });
    blobCache.set(src, pending);
    return pending;
}

/** Loads an image with Authorization header (for admin-only draft previews). */
export const AuthedImage: React.FC<AuthedImageProps> = ({ src, alt, ...rest }) => {
    const [blobUrl, setBlobUrl] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const url = await cachedBlobUrl(src);
                if (!cancelled) setBlobUrl(url);
            } catch {
                if (!cancelled) setBlobUrl(null);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [src]);

    if (!blobUrl) {
        return (
            <div
                className={rest.className}
                style={rest.style}
                aria-label={alt || 'Loading'}
            />
        );
    }

    // eslint-disable-next-line @next/next/no-img-element -- authenticated blob URL; next/image cannot optimize blob: sources
    return <img src={blobUrl} alt={alt} {...rest} />;
};