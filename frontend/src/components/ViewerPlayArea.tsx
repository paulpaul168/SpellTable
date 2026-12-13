'use client';

import React, { useEffect, useMemo, useState, type RefObject } from 'react';
import type { Scene } from '@/types/map';
import { Map } from '@/components/Map';
import { InitiativeIndicator } from '@/components/InitiativeIndicator';
import { AoEMarker } from '@/components/AoEMarker';
import { FogOfWar } from '@/components/FogOfWar';
import { CombatantToken } from '@/components/CombatantToken';
import { CompassRose } from '@/components/CompassRose';
import { TokenMovementTrail } from '@/components/TokenMovementTrail';
import { NightModeOverlay } from '@/components/NightModeOverlay';
import { useNightMode } from '@/hooks/useNightMode';
import { playAreaLayerZIndex } from '@/utils/playAreaLayers';
import { computeTurnMovementTrail, getLiveMovementPreviewPoint } from '@/utils/turnMovementTrail';
import { mapKeyOf } from '@/utils/mapUrls';
import { mapsByKeyMap, resolveWorldTransform } from '@/utils/mapParenting';

// Stable no-op handlers: viewer mode passes these to memoized children so a
// parent re-render does not invalidate their props.
const NOOP = (): void => {};

export interface ViewerPlayAreaProps {
    scene: Scene;
    playAreaRef: RefObject<HTMLElement | null>;
    displayScale?: number;
    highlightedMarkerId?: string | null;
    /** When false, skip the empty-map waiting card (host can show its own). */
    showEmptyState?: boolean;
}

/**
 * Read-only gameboard stack shared by /viewer and the /table hub map stage.
 */
export function ViewerPlayArea({
    scene,
    playAreaRef,
    displayScale = 1,
    highlightedMarkerId = null,
    showEmptyState = true,
}: ViewerPlayAreaProps) {
    const { isDarkMode, brightness } = useNightMode({ broadcast: false });

    const currentTurnEntry = scene.initiativeOrder.find(
        (entry) => entry.isCurrentTurn && !entry.isKilled
    );
    const movementPath = useMemo(
        () => currentTurnEntry?.turnMovementPath ?? [],
        [currentTurnEntry?.turnMovementPath]
    );
    const [playAreaEl, setPlayAreaEl] = useState<HTMLElement | null>(null);
    useEffect(() => {
        const raf = requestAnimationFrame(() =>
            setPlayAreaEl(playAreaRef.current)
        );
        return () => cancelAnimationFrame(raf);
    }, [playAreaRef]);
    const showMovementTrail =
        scene.gridSettings.showMovementTrailToPlayers !== false &&
        !currentTurnEntry?.hiddenFromPlayers &&
        movementPath.length > 0;

    const movementPreviewPoint = useMemo(() => {
        if (typeof window === 'undefined' || !showMovementTrail) {
            return null;
        }
        return getLiveMovementPreviewPoint(
            movementPath,
            currentTurnEntry?.mapPosition,
            playAreaEl,
            scene.gridSettings.gridCellsX ?? 25,
            scene.gridSettings.gridCellsY ?? 13
        );
    }, [
        movementPath,
        currentTurnEntry?.mapPosition,
        showMovementTrail,
        scene.gridSettings.gridCellsX,
        scene.gridSettings.gridCellsY,
        playAreaEl,
    ]);

    const movementTrail = useMemo(() => {
        if (typeof window === 'undefined' || !showMovementTrail || !currentTurnEntry) {
            return { measurePoints: [], totalFeet: 0, tokenRadius: 28 };
        }
        return computeTurnMovementTrail({
            path: movementPath,
            previewPoint: movementPreviewPoint,
            gridSettings: scene.gridSettings,
            containerRef: playAreaEl,
            entry: currentTurnEntry,
        });
    }, [
        movementPath,
        movementPreviewPoint,
        scene.gridSettings,
        currentTurnEntry,
        showMovementTrail,
        playAreaEl,
    ]);

    const hasMaps = Boolean(scene.maps?.length);

    return (
        <>
            {showEmptyState && !hasMaps && (
                <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center">
                    <div className="glass-panel flex max-w-sm flex-col items-center gap-3 rounded-xl p-6">
                        <div className="rounded-lg bg-muted/50 p-3">
                            <div className="h-8 w-8 rounded bg-muted" />
                        </div>
                        <div>
                            <h3 className="text-sm font-medium text-foreground">
                                Waiting for map...
                            </h3>
                            <p className="mt-1 text-sm text-muted-foreground">
                                The DM will share a map with you shortly
                            </p>
                        </div>
                    </div>
                </div>
            )}

            <div className="absolute inset-0 pointer-events-none">
                {scene.maps &&
                    (() => {
                        const byKey = mapsByKeyMap(scene.maps);
                        return scene.maps
                            .filter((map) => !map.data.isHidden)
                            .map((map, index) => {
                                const parent = map.parentMapKey
                                    ? byKey.get(map.parentMapKey)
                                    : undefined;
                                const parentWorld = parent
                                    ? resolveWorldTransform(
                                          parent,
                                          byKey,
                                          scene.gridSettings,
                                          displayScale
                                      )
                                    : null;
                                return (
                                    <Map
                                        key={mapKeyOf(map)}
                                        map={map}
                                        isActive={
                                            mapKeyOf(map) === scene.activeMapId ||
                                            map.name === scene.activeMapId
                                        }
                                        onUpdate={NOOP}
                                        isViewerMode={true}
                                        zIndex={(scene.maps?.length || 0) - index}
                                        scale={displayScale}
                                        gridSettings={scene.gridSettings}
                                        parentWorld={parentWorld}
                                    />
                                );
                            });
                    })()}
            </div>

            <NightModeOverlay
                enabled={isDarkMode}
                brightness={brightness}
                zIndex={playAreaLayerZIndex(scene.maps?.length ?? 0, 'night')}
            />

            <div
                className="absolute inset-0 pointer-events-none"
                style={{ zIndex: playAreaLayerZIndex(scene.maps?.length ?? 0, 'aoe') }}
            >
                {scene.aoeMarkers?.map((marker) => (
                    <AoEMarker
                        key={marker.id}
                        marker={marker}
                        gridSize={scene.gridSettings.gridSize}
                        isActive={false}
                        isAdmin={false}
                        onUpdate={NOOP}
                        onDelete={NOOP}
                        scale={displayScale}
                        gridSettings={scene.gridSettings}
                        isHighlighted={marker.id === highlightedMarkerId}
                        containerRef={playAreaRef}
                    />
                ))}
            </div>

            <div
                className="absolute inset-0 pointer-events-none"
                style={{ zIndex: playAreaLayerZIndex(scene.maps?.length ?? 0, 'fog') }}
            >
                {scene.fogOfWar?.map((fog) => (
                    <FogOfWar
                        key={fog.id}
                        fogOfWar={fog}
                        gridSize={scene.gridSettings.gridSize}
                        isActive={false}
                        isAdmin={false}
                        isViewerMode={true}
                        onUpdate={NOOP}
                        onDelete={NOOP}
                        scale={displayScale}
                        gridSettings={scene.gridSettings}
                    />
                ))}
            </div>

            <div
                className="absolute inset-0 pointer-events-none [&>*]:pointer-events-none"
                style={{ zIndex: playAreaLayerZIndex(scene.maps?.length ?? 0, 'tokens') }}
            >
                {scene.initiativeOrder
                    .filter(
                        (e) =>
                            e.mapPosition &&
                            !e.isKilled &&
                            !e.hiddenFromPlayers
                    )
                    .sort((a, b) => Number(a.isCurrentTurn) - Number(b.isCurrentTurn))
                    .map((entry) => (
                        <CombatantToken
                            key={entry.id}
                            entry={entry}
                            isAdmin={false}
                            onUpdate={NOOP}
                            containerRef={playAreaRef}
                            gridSettings={scene.gridSettings}
                            defaultTokenFootprint={
                                scene.gridSettings.defaultTokenFootprint
                            }
                        />
                    ))}
            </div>

            {showMovementTrail && currentTurnEntry && (
                <div
                    className="absolute inset-0 pointer-events-none"
                    style={{
                        zIndex: playAreaLayerZIndex(
                            scene.maps?.length ?? 0,
                            'movementTrail'
                        ),
                    }}
                >
                    <TokenMovementTrail
                        points={movementTrail.measurePoints}
                        previewPoint={movementPreviewPoint}
                        totalFeet={movementTrail.totalFeet}
                        containerRef={playAreaRef}
                        tokenRadius={movementTrail.tokenRadius}
                    />
                </div>
            )}

            {scene.gridSettings?.showGrid && (
                <div
                    className="absolute inset-0 pointer-events-none"
                    style={{
                        backgroundImage: `
                            linear-gradient(to right, ${scene.gridSettings.gridColor || 'rgba(255, 255, 255, 0.1)'} 1px, transparent 1px),
                            linear-gradient(to bottom, ${scene.gridSettings.gridColor || 'rgba(255, 255, 255, 0.1)'} 1px, transparent 1px)
                        `,
                        backgroundSize: scene.gridSettings.useFixedGrid
                            ? `calc(100% / ${scene.gridSettings.gridCellsX || 25}) calc(100% / ${scene.gridSettings.gridCellsY || 13})`
                            : `${scene.gridSettings?.gridSize}px ${scene.gridSettings?.gridSize}px`,
                        opacity: scene.gridSettings.gridOpacity || 0.5,
                        zIndex: playAreaLayerZIndex(scene.maps?.length ?? 0, 'grid'),
                    }}
                />
            )}

            {scene.compass && scene.compass.visible !== false && (
                <CompassRose
                    corner={scene.compass.corner}
                    rotation={scene.compass.rotation}
                    zIndex={playAreaLayerZIndex(scene.maps?.length ?? 0, 'compass')}
                />
            )}

            <InitiativeIndicator
                initiativeOrder={scene.initiativeOrder}
                showCurrentPlayer={scene.showCurrentPlayer}
            />
        </>
    );
}
