import { getApiUrl } from '@/utils/api';
import { authService } from '@/services/auth';
import {
    findBestPortraitMatch,
    type PortraitMatchCandidate,
} from '@/utils/portraitMatch';

export interface PortraitItem extends PortraitMatchCandidate {
    folder: string;
    name: string;
    path: string;
}

export async function listPortraits(folder?: string): Promise<PortraitItem[]> {
    const params = new URLSearchParams();
    if (folder) params.set('folder', folder);
    const qs = params.toString();
    const response = await fetch(
        `${getApiUrl()}/maps/portraits${qs ? `?${qs}` : ''}`,
        { headers: { ...authService.getAuthHeader() } }
    );
    if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.detail || 'Failed to list portraits');
    }
    const data = (await response.json()) as { portraits: PortraitItem[] };
    return data.portraits || [];
}

/** Find best portrait path for a player name across all map folders. */
export async function findPortraitForPlayer(
    playerName: string
): Promise<PortraitItem | null> {
    const portraits = await listPortraits();
    return findBestPortraitMatch(playerName, portraits);
}

export function mapPortraitUrl(path: string): string {
    return `${getApiUrl()}/maps/file/${encodeURI(path)}`;
}

export async function deletePortrait(path: string): Promise<void> {
    const response = await fetch(
        `${getApiUrl()}/maps/portraits/file/${encodeURI(path)}`,
        {
            method: 'DELETE',
            headers: { ...authService.getAuthHeader() },
        }
    );
    if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.detail || 'Failed to delete portrait');
    }
}
