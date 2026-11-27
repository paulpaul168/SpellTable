import { getApiUrl } from '@/utils/api';

export type MapIdentity = { name: string; folder?: string | null };

/** Stable identity for a map in the library / scene (folder + filename). */
export function mapKey(folder: string | null | undefined, name: string): string {
    const cleaned = (folder ?? '').replace(/^\/+|\/+$/g, '');
    return cleaned ? `${cleaned}/${name}` : name;
}

export function mapKeyOf(map: MapIdentity): string {
    return mapKey(map.folder, map.name);
}

export function sameMap(a: MapIdentity, b: MapIdentity): boolean {
    return mapKeyOf(a) === mapKeyOf(b);
}

/** Split a mapKey back into folder + name. Root maps have folder null. */
export function parseMapKey(key: string): { folder: string | null; name: string } {
    const normalized = key.replace(/^\/+/, '');
    const slash = normalized.lastIndexOf('/');
    if (slash <= 0) {
        return { folder: null, name: normalized };
    }
    return {
        folder: normalized.slice(0, slash),
        name: normalized.slice(slash + 1),
    };
}

/**
 * Normalize legacy bare-filename activeMapId to folder+name key.
 * Returns null if the id cannot be resolved to a scene map.
 */
export function normalizeActiveMapId(
    activeMapId: string | null | undefined,
    maps: MapIdentity[],
): string | null {
    if (!activeMapId) return null;
    if (maps.some((m) => mapKeyOf(m) === activeMapId)) {
        return activeMapId;
    }
    const nameMatches = maps.filter((m) => m.name === activeMapId);
    if (nameMatches.length === 0) return activeMapId;
    const preferred =
        nameMatches.find((m) => m.folder) ?? nameMatches[0];
    return mapKeyOf(preferred);
}

/** URL-encoded relative path for tile/file APIs (slashes between folder segments preserved). */
export function encodeMapPath(folder: string | null | undefined, name: string): string {
    const cleanedFolder = folder?.replace(/^\/+/, '') ?? '';
    if (cleanedFolder) {
        const encodedFolder = cleanedFolder
            .split('/')
            .map((seg) => encodeURIComponent(seg))
            .join('/');
        return `${encodedFolder}/${encodeURIComponent(name)}`;
    }
    return encodeURIComponent(name);
}

export function mapUrls(folder: string | null | undefined, name: string) {
    const path = encodeMapPath(folder, name);
    const base = getApiUrl();
    return {
        path,
        meta: `${base}/maps/tiles/meta/${path}`,
        overview: `${base}/maps/tiles/overview/${path}`,
        original: `${base}/maps/file/${path}`,
        tile: (z: number, x: number, y: number) =>
            `${base}/maps/tiles/${z}/${x}/${y}/${path}`,
    };
}
