import type { MapData } from '@/types/map';
import { fetchMapAiLayers } from '@/services/mapAi';
import { isAiLayerMap } from '@/utils/mapParenting';
import { mapKey, mapKeyOf } from '@/utils/mapUrls';

/** Build MapData entries for AI layers missing from the scene. */
export async function missingAiLayersForMaps(
    maps: MapData[]
): Promise<MapData[]> {
    const existing = new Set(maps.map((m) => mapKeyOf(m)));
    const toAdd: MapData[] = [];
    const bases = maps.filter((m) => !isAiLayerMap(m));

    await Promise.all(
        bases.map(async (base) => {
            try {
                const resp = await fetchMapAiLayers(base.folder ?? null, base.name);
                const folder = base.folder ?? null;
                for (const layer of resp.layers || []) {
                    const layerKey = mapKey(folder, layer.name);
                    if (existing.has(layerKey)) continue;
                    const parentKey = mapKey(folder, layer.parentName);
                    toAdd.push({
                        name: layer.name,
                        folder: folder ?? undefined,
                        parentMapKey: parentKey,
                        data: {
                            position: {
                                x: layer.relative?.x ?? 0,
                                y: layer.relative?.y ?? 0,
                            },
                            useGridCoordinates: false,
                            useGridScaling: false,
                            scale: layer.relative?.scale ?? 1,
                            rotation: layer.relative?.rotation ?? 0,
                            isHidden: false,
                        },
                    });
                    existing.add(layerKey);
                }
            } catch (err) {
                console.warn('Failed to load AI layers for', base.name, err);
            }
        })
    );

    return toAdd;
}

/** Insert each layer immediately before its parent (higher z). */
export function insertLayersNearParents(
    maps: MapData[],
    layers: MapData[]
): MapData[] {
    if (layers.length === 0) return maps;
    const next = [...maps];
    for (const layer of layers) {
        const parentIdx = next.findIndex(
            (m) => mapKeyOf(m) === layer.parentMapKey
        );
        if (parentIdx >= 0) {
            next.splice(parentIdx, 0, layer);
        } else {
            next.push(layer);
        }
    }
    return next;
}
