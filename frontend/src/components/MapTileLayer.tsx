'use client';

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getApiUrl } from '@/utils/api';

export interface MapTileMeta {
    width: number;
    height: number;
    tileSize: number;
    maxZoom: number;
    format: string;
    overview?: string;
    path: string;
    ready?: boolean;
}

interface MapTileLayerProps {
    mapName: string;
    folder?: string | null;
    /** CSS scale applied by the parent transform (map scale × grid factor × displayScale). */
    effectiveScale: number;
    /** Parent left/top in play-area pixels (transform origin top-left). */
    offsetX: number;
    offsetY: number;
    /** Rotation in degrees (CSS rotate). */
    rotationDeg: number;
    alt: string;
}

interface VisibleTile {
    key: string;
    z: number;
    x: number;
    y: number;
    left: number;
    top: number;
    width: number;
    height: number;
    url: string;
}

function encodeMapPath(folder: string | null | undefined, name: string): string {
    const cleanedFolder = folder?.replace(/^\/+/, '') ?? '';
    if (cleanedFolder) {
        // Encode each folder segment so slashes stay as path separators
        const encodedFolder = cleanedFolder
            .split('/')
            .map((seg) => encodeURIComponent(seg))
            .join('/');
        return `${encodedFolder}/${encodeURIComponent(name)}`;
    }
    return encodeURIComponent(name);
}

function mapUrls(folder: string | null | undefined, name: string) {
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

function pickZoom(meta: MapTileMeta, effectiveScale: number): number {
    // Native pixels needed across map width on screen ≈ width * scale.
    // Level z covers the map with resolution width / 2^(maxZoom-z).
    const scale = Math.max(0.01, effectiveScale);
    const neededWidth = meta.width * scale;
    let z = 0;
    for (let candidate = 0; candidate <= meta.maxZoom; candidate++) {
        const levelWidth = meta.width / 2 ** (meta.maxZoom - candidate);
        z = candidate;
        if (levelWidth >= neededWidth * 0.95) {
            break;
        }
    }
    // Slight bias toward sharper when close to a boundary
    if (z < meta.maxZoom) {
        const levelWidth = meta.width / 2 ** (meta.maxZoom - z);
        if (neededWidth > levelWidth * 0.85) {
            z = Math.min(meta.maxZoom, z + 1);
        }
    }
    return z;
}

function screenToMapLocal(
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

function visibleTileRange(
    meta: MapTileMeta,
    z: number,
    offsetX: number,
    offsetY: number,
    scale: number,
    rotationDeg: number,
    viewW: number,
    viewH: number,
): { minX: number; maxX: number; minY: number; maxY: number; scaleFactor: number } {
    const scaleFactor = 2 ** (meta.maxZoom - z);
    const levelWidth = Math.ceil(meta.width / scaleFactor);
    const levelHeight = Math.ceil(meta.height / scaleFactor);
    const tilesX = Math.ceil(levelWidth / meta.tileSize);
    const tilesY = Math.ceil(levelHeight / meta.tileSize);

    const corners = [
        screenToMapLocal(0, 0, offsetX, offsetY, scale, rotationDeg),
        screenToMapLocal(viewW, 0, offsetX, offsetY, scale, rotationDeg),
        screenToMapLocal(0, viewH, offsetX, offsetY, scale, rotationDeg),
        screenToMapLocal(viewW, viewH, offsetX, offsetY, scale, rotationDeg),
    ];
    let minMx = Infinity;
    let maxMx = -Infinity;
    let minMy = Infinity;
    let maxMy = -Infinity;
    for (const c of corners) {
        minMx = Math.min(minMx, c.x);
        maxMx = Math.max(maxMx, c.x);
        minMy = Math.min(minMy, c.y);
        maxMy = Math.max(maxMy, c.y);
    }

    // Prefetch one tile of padding in native space
    const pad = meta.tileSize * scaleFactor;
    minMx -= pad;
    maxMx += pad;
    minMy -= pad;
    maxMy += pad;

    const minX = Math.max(0, Math.floor(minMx / (meta.tileSize * scaleFactor)));
    const maxX = Math.min(tilesX - 1, Math.floor(maxMx / (meta.tileSize * scaleFactor)));
    const minY = Math.max(0, Math.floor(minMy / (meta.tileSize * scaleFactor)));
    const maxY = Math.min(tilesY - 1, Math.floor(maxMy / (meta.tileSize * scaleFactor)));

    return { minX, maxX, minY, maxY, scaleFactor };
}

function buildVisibleTiles(
    meta: MapTileMeta,
    z: number,
    offsetX: number,
    offsetY: number,
    scale: number,
    rotationDeg: number,
    viewW: number,
    viewH: number,
    tileUrl: (z: number, x: number, y: number) => string,
): VisibleTile[] {
    const { minX, maxX, minY, maxY, scaleFactor } = visibleTileRange(
        meta,
        z,
        offsetX,
        offsetY,
        scale,
        rotationDeg,
        viewW,
        viewH,
    );

    if (maxX < minX || maxY < minY) {
        return [];
    }

    const levelWidth = Math.ceil(meta.width / scaleFactor);
    const levelHeight = Math.ceil(meta.height / scaleFactor);
    const tiles: VisibleTile[] = [];

    for (let ty = minY; ty <= maxY; ty++) {
        for (let tx = minX; tx <= maxX; tx++) {
            const tilePixelW = Math.min(meta.tileSize, levelWidth - tx * meta.tileSize);
            const tilePixelH = Math.min(meta.tileSize, levelHeight - ty * meta.tileSize);
            if (tilePixelW <= 0 || tilePixelH <= 0) continue;
            tiles.push({
                key: `${z}:${tx}:${ty}`,
                z,
                x: tx,
                y: ty,
                left: tx * meta.tileSize * scaleFactor,
                top: ty * meta.tileSize * scaleFactor,
                width: tilePixelW * scaleFactor,
                height: tilePixelH * scaleFactor,
                url: tileUrl(z, tx, ty),
            });
        }
    }
    return tiles;
}

export const MapTileLayer = memo(function MapTileLayer({
    mapName,
    folder,
    effectiveScale,
    offsetX,
    offsetY,
    rotationDeg,
    alt,
}: MapTileLayerProps) {
    const urls = useMemo(() => mapUrls(folder, mapName), [folder, mapName]);
    const [meta, setMeta] = useState<MapTileMeta | null>(null);
    const [tilesFailed, setTilesFailed] = useState(false);
    const [visibleTiles, setVisibleTiles] = useState<VisibleTile[]>([]);
    const [viewport, setViewport] = useState({ w: 0, h: 0 });
    const recomputeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        let cancelled = false;
        let pollTimer: ReturnType<typeof setTimeout> | null = null;
        setMeta(null);
        setTilesFailed(false);
        setVisibleTiles([]);

        const ext = mapName.split('.').pop()?.toLowerCase();
        if (ext === 'svg' || ext === 'gif') {
            setTilesFailed(true);
            return;
        }

        const loadMeta = async () => {
            try {
                const res = await fetch(urls.meta, { cache: 'no-store' });
                if (!res.ok) {
                    throw new Error(`meta ${res.status}`);
                }
                const data = (await res.json()) as MapTileMeta;
                if (cancelled) return;
                setMeta(data);
                if (data.ready === false) {
                    pollTimer = setTimeout(() => {
                        void loadMeta();
                    }, 2000);
                }
            } catch {
                if (!cancelled) {
                    setTilesFailed(true);
                }
            }
        };

        void loadMeta();

        return () => {
            cancelled = true;
            if (pollTimer) clearTimeout(pollTimer);
        };
    }, [urls.meta, mapName]);

    useEffect(() => {
        const update = () => {
            setViewport({ w: window.innerWidth, h: window.innerHeight });
        };
        update();
        window.addEventListener('resize', update);
        return () => window.removeEventListener('resize', update);
    }, []);

    const recompute = useCallback(() => {
        if (!meta || viewport.w <= 0 || viewport.h <= 0) return;
        if (meta.ready === false) {
            setVisibleTiles([]);
            return;
        }
        const z = pickZoom(meta, effectiveScale);
        const next = buildVisibleTiles(
            meta,
            z,
            offsetX,
            offsetY,
            effectiveScale,
            rotationDeg,
            viewport.w,
            viewport.h,
            urls.tile,
        );
        setVisibleTiles(next);
    }, [meta, viewport, effectiveScale, offsetX, offsetY, rotationDeg, urls.tile]);

    useEffect(() => {
        if (recomputeTimer.current) {
            clearTimeout(recomputeTimer.current);
        }
        recomputeTimer.current = setTimeout(() => {
            recompute();
        }, 50);
        return () => {
            if (recomputeTimer.current) {
                clearTimeout(recomputeTimer.current);
            }
        };
    }, [recompute]);

    if (tilesFailed) {
        return (
            <img
                src={urls.original}
                alt={alt}
                className="max-w-none pointer-events-none"
                style={{ display: 'block' }}
                decoding="async"
                onDragStart={(e) => e.preventDefault()}
            />
        );
    }

    if (!meta) {
        return (
            <div
                className="pointer-events-none bg-black/20"
                style={{ width: 512, height: 512 }}
                aria-label={alt}
            />
        );
    }

    return (
        <div
            className="relative pointer-events-none"
            style={{
                width: meta.width,
                height: meta.height,
                overflow: 'hidden',
            }}
        >
            <img
                src={urls.overview}
                alt=""
                aria-hidden
                className="absolute inset-0 max-w-none pointer-events-none"
                style={{
                    width: meta.width,
                    height: meta.height,
                    display: 'block',
                }}
                decoding="async"
                onError={(e) => {
                    // Overview still generating — hide broken icon
                    (e.currentTarget as HTMLImageElement).style.visibility = 'hidden';
                }}
                onLoad={(e) => {
                    (e.currentTarget as HTMLImageElement).style.visibility = 'visible';
                }}
                onDragStart={(e) => e.preventDefault()}
            />
            {visibleTiles.map((tile) => (
                <img
                    key={tile.key}
                    src={tile.url}
                    alt=""
                    aria-hidden
                    className="absolute max-w-none pointer-events-none"
                    style={{
                        left: tile.left,
                        top: tile.top,
                        width: tile.width,
                        height: tile.height,
                        display: 'block',
                    }}
                    decoding="async"
                    loading="eager"
                    onDragStart={(e) => e.preventDefault()}
                />
            ))}
        </div>
    );
});
