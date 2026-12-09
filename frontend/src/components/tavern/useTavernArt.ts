'use client';

import { useCallback, useEffect, useState } from 'react';
import { authService } from '@/services/auth';
import { tavernArtUrl } from '@/services/tavern';

export interface TavernArtState {
    exists: boolean;
    setExists: (value: boolean) => void;
    checking: boolean;
    revision: number;
    artUrl: string;
    bump: () => void;
}

/** Checks (HEAD) whether generated tavern art exists and tracks a cache-busting revision. */
export function useTavernArt(campaignId: number): TavernArtState {
    const [exists, setExists] = useState(false);
    const [checking, setChecking] = useState(true);
    const [revision, setRevision] = useState(0);
    const artUrl = tavernArtUrl(campaignId, revision);

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            setChecking(true);
            try {
                const res = await fetch(artUrl, {
                    method: 'HEAD',
                    headers: { ...authService.getAuthHeader() },
                });
                if (!cancelled) setExists(res.ok);
            } catch {
                if (!cancelled) setExists(false);
            } finally {
                if (!cancelled) setChecking(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [artUrl]);

    const bump = useCallback(() => setRevision((r) => r + 1), []);

    return { exists, setExists, checking, revision, artUrl, bump };
}