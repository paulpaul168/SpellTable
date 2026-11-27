import type { MapData } from '@/types/map';

/** Invert CSS rotate(R) scale(S) with top-left origin. */
export function screenToMapLocal(
    sx: number,
    sy: number,
    offsetX: number,
    offsetY: number,
    scale: number,
    rotationDeg: number,
): { x: number; y: number } {
    const rad = (rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const dx = sx - offsetX;
    const dy = sy - offsetY;
    const invScale = 1 / Math.max(scale, 1e-6);
    return {
        x: (dx * cos + dy * sin) * invScale,
        y: (-dx * sin + dy * cos) * invScale,
    };
}

export function mapLocalToScreen(
    lx: number,
    ly: number,
    offsetX: number,
    offsetY: number,
    scale: number,
    rotationDeg: number,
): { x: number; y: number } {
    const rad = (rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const sx = lx * scale;
    const sy = ly * scale;
    return {
        x: offsetX + cos * sx - sin * sy,
        y: offsetY + sin * sx + cos * sy,
    };
}

type GridLike = {
    gridSize?: number;
    useFixedGrid?: boolean;
    gridCellsX?: number;
    gridCellsY?: number;
};

export function mapPixelOffset(
    map: MapData,
    gridSettings?: GridLike,
): { x: number; y: number } {
    const useFixed = gridSettings?.useFixedGrid || false;
    const cellsX = gridSettings?.gridCellsX || 25;
    const cellsY = gridSettings?.gridCellsY || 13;
    const cellW = useFixed
        ? (typeof window !== 'undefined' ? window.innerWidth : 1920) / cellsX
        : gridSettings?.gridSize || 50;
    const cellH = useFixed
        ? (typeof window !== 'undefined' ? window.innerHeight : 1080) / cellsY
        : gridSettings?.gridSize || 50;

    const pos = map.data.position;
    if (map.data.useGridCoordinates) {
        return { x: pos.x * cellW, y: pos.y * cellH };
    }
    return { x: pos.x, y: pos.y };
}

export function mapEffectiveScale(
    map: MapData,
    gridSettings?: GridLike,
    displayScale = 1,
): number {
    const useFixed = gridSettings?.useFixedGrid || false;
    const cellsX = gridSettings?.gridCellsX || 25;
    const cellW = useFixed
        ? (typeof window !== 'undefined' ? window.innerWidth : 1920) / cellsX
        : gridSettings?.gridSize || 50;
    const gridScaleFactor = cellW / 50;
    const base = map.data.useGridScaling
        ? map.data.scale * gridScaleFactor
        : map.data.scale;
    return base * displayScale;
}
