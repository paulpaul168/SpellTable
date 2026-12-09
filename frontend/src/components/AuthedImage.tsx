'use client';

import React, { useEffect, useState } from 'react';
import { authService } from '@/services/auth';

interface AuthedImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
    src: string;
}

/** Loads an image with Authorization header (for admin-only draft previews). */
export const AuthedImage: React.FC<AuthedImageProps> = ({ src, alt, ...rest }) => {
    const [blobUrl, setBlobUrl] = useState<string | null>(null);

    useEffect(() => {
        let revoked: string | null = null;
        let cancelled = false;
        (async () => {
            try {
                const res = await fetch(src, {
                    headers: { ...authService.getAuthHeader() },
                });
                if (!res.ok) throw new Error('Failed to load image');
                const blob = await res.blob();
                if (cancelled) return;
                const url = URL.createObjectURL(blob);
                revoked = url;
                setBlobUrl(url);
            } catch {
                if (!cancelled) setBlobUrl(null);
            }
        })();
        return () => {
            cancelled = true;
            if (revoked) URL.revokeObjectURL(revoked);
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
