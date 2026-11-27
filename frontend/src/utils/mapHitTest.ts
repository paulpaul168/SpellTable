import type { MapData } from '@/types/map';
import {
    mapEffectiveScale,
    mapPixelOffset,
    screenToMapLocal,
} from '@/utils/mapTransform';
import { isAiLayerMap } from '@/utils/mapParenting';
import { mapKeyOf, mapUrls } from '@/utils/mapUrls';

export interface MapPixelSize {
    width: number;
    height: number;
}

type GridLike = {
    gridSize?: number;
    useFixedGrid?: boolean;
    gridCellsX?: number;
    gridCellsY?: number;
};

/** Same stacking as Scene map rendering: active on top, then reverse list order. */
export function mapsTopFirst(
    maps: MapData[],
    activeMapId: string | null | undefined
): MapData[] {
    const ranked = maps.map((map, index) => {
        const id = mapKeyOf(map);
        const isActive =
            id === activeMapId || map.name === activeMapId;
        const baseZ = maps.length - index;
        const zIndex = isActive ? maps.length + 1 : baseZ;
        return { map, zIndex };
    });
    ranked.sort((a, b) => b.zIndex - a.zIndex);
    return ranked.map((r) => r.map);
}

export async function fetchMapPixelSize(
    map: MapData
): Promise<MapPixelSize | null> {
    const urls = mapUrls(map.folder, map.name);
    try {
        const res = await fetch(urls.meta, { cache: 'no-store' });
        if (res.ok) {
            const data = (await res.json()) as {
                width?: number;
                height?: number;
            };
            if (
                typeof data.width === 'number' &&
                typeof data.height === 'number' &&
                data.width > 0 &&
                data.height > 0
            ) {
                return { width: data.width, height: data.height };
            }
        }
    } catch {
        // fall through to image probe
    }

    try {
        const size = await new Promise<MapPixelSize | null>((resolve) => {
            const img = new Image();
            img.onload = () =>
                resolve(
                    img.naturalWidth > 0 && img.naturalHeight > 0
                        ? { width: img.naturalWidth, height: img.naturalHeight }
                        : null
                );
            img.onerror = () => resolve(null);
            img.src = urls.original;
        });
        return size;
    } catch {
        return null;
    }
}

export function screenPointOnMap(
    sx: number,
    sy: number,
    map: MapData,
    size: MapPixelSize,
    gridSettings?: GridLike,
    displayScale = 1
): { x: number; y: number } | null {
    const offset = mapPixelOffset(map, gridSettings);
    const scale = mapEffectiveScale(map, gridSettings, displayScale);
    const rotation = map.data.rotation || 0;
    const local = screenToMapLocal(
        sx,
        sy,
        offset.x,
        offset.y,
        scale,
        rotation
    );
    if (
        local.x < 0 ||
        local.y < 0 ||
        local.x >= size.width ||
        local.y >= size.height
    ) {
        return null;
    }
    return local;
}

/**
 * Topmost visible map under a play-area screen point, with local pixel coords.
 */
export function hitTestMapAtScreen(
    sx: number,
    sy: number,
    maps: MapData[],
    activeMapId: string | null | undefined,
    sizes: Map<string, MapPixelSize>,
    gridSettings?: GridLike,
    displayScale = 1
): { map: MapData; local: { x: number; y: number } } | null {
    // Prefer base maps under AI overlays so inpaint targets the art being edited.
    const candidates = mapsTopFirst(maps, activeMapId).filter(
        (m) => !m.data.isHidden && !isAiLayerMap(m)
    );
    for (const map of candidates) {
        const size = sizes.get(mapKeyOf(map));
        if (!size) continue;
        const local = screenPointOnMap(
            sx,
            sy,
            map,
            size,
            gridSettings,
            displayScale
        );
        if (local) {
            return { map, local };
        }
    }
    return null;
}
