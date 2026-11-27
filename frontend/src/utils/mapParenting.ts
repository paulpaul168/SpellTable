import type { MapData } from '@/types/map';
import {
    mapEffectiveScale,
    mapLocalToScreen,
    mapPixelOffset,
} from '@/utils/mapTransform';
import { mapKeyOf } from '@/utils/mapUrls';

const AI_LAYER_NAME_RE = /^.+_ai_[0-9a-f]{6,}\.png$/i;

export function isAiLayerMap(map: MapData): boolean {
    return Boolean(map.parentMapKey) || AI_LAYER_NAME_RE.test(map.name);
}

export interface WorldTransform {
    offsetX: number;
    offsetY: number;
    scale: number;
    rotation: number;
}

type GridLike = {
    gridSize?: number;
    useFixedGrid?: boolean;
    gridCellsX?: number;
    gridCellsY?: number;
};

/**
 * Resolve world transform for a map, composing ancestor relative poses.
 */
export function resolveWorldTransform(
    map: MapData,
    mapsByKey: Map<string, MapData>,
    gridSettings?: GridLike,
    displayScale = 1,
    depth = 0
): WorldTransform {
    if (depth > 16) {
        return { offsetX: 0, offsetY: 0, scale: displayScale, rotation: 0 };
    }

    const parentKey = map.parentMapKey;
    if (!parentKey) {
        const offset = mapPixelOffset(map, gridSettings);
        const scale = mapEffectiveScale(map, gridSettings, displayScale);
        return {
            offsetX: offset.x,
            offsetY: offset.y,
            scale,
            rotation: map.data.rotation || 0,
        };
    }

    const parent = mapsByKey.get(parentKey);
    if (!parent) {
        // Orphaned child: treat relative pose as world pixels.
        return {
            offsetX: map.data.position.x,
            offsetY: map.data.position.y,
            scale: (map.data.scale || 1) * displayScale,
            rotation: map.data.rotation || 0,
        };
    }

    const parentWorld = resolveWorldTransform(
        parent,
        mapsByKey,
        gridSettings,
        displayScale,
        depth + 1
    );

    const screen = mapLocalToScreen(
        map.data.position.x,
        map.data.position.y,
        parentWorld.offsetX,
        parentWorld.offsetY,
        parentWorld.scale,
        parentWorld.rotation
    );

    return {
        offsetX: screen.x,
        offsetY: screen.y,
        scale: parentWorld.scale * (map.data.scale || 1),
        rotation: parentWorld.rotation + (map.data.rotation || 0),
    };
}

export function mapsByKeyMap(maps: MapData[]): Map<string, MapData> {
    const out = new Map<string, MapData>();
    for (const m of maps) {
        out.set(mapKeyOf(m), m);
    }
    return out;
}

/** Depth in the parent chain (0 = root). */
export function parentDepth(map: MapData, mapsByKey: Map<string, MapData>): number {
    let depth = 0;
    let key = map.parentMapKey;
    const seen = new Set<string>();
    while (key && depth < 16) {
        if (seen.has(key)) break;
        seen.add(key);
        depth += 1;
        key = mapsByKey.get(key)?.parentMapKey ?? null;
    }
    return depth;
}

/** Map key + all descendant keys in the scene (via parentMapKey). */
export function collectSubtreeKeys(
    rootKey: string,
    maps: MapData[]
): Set<string> {
    const byParent = new Map<string, string[]>();
    for (const m of maps) {
        if (!m.parentMapKey) continue;
        const list = byParent.get(m.parentMapKey) ?? [];
        list.push(mapKeyOf(m));
        byParent.set(m.parentMapKey, list);
    }
    const out = new Set<string>();
    const stack = [rootKey];
    while (stack.length) {
        const cur = stack.pop()!;
        if (out.has(cur)) continue;
        out.add(cur);
        for (const child of byParent.get(cur) ?? []) {
            stack.push(child);
        }
    }
    return out;
}
