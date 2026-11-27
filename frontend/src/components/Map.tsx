import React, { useState, useEffect, useRef, useCallback, memo, useMemo } from 'react';

import { MapData } from '@/types/map';
import { EyeOff } from 'lucide-react';
import { createThrottledLiveSync, type LiveSyncOptions } from '@/utils/liveSync';
import { MapTileLayer } from '@/components/MapTileLayer';
import { AuthedImage } from '@/components/AuthedImage';
import { isAiLayerMap } from '@/utils/mapParenting';

const MAP_MIN_SCALE = 0.1;
const MAP_DEFAULT_MAX_SCALE = 5;
const MAP_ZOOM_STEP = 0.05;
const MAP_ZOOM_STEP_FINE = 0.01;
const MAP_ROTATE_STEP = 5;
const MAP_ROTATE_STEP_FINE = 1;

/** Invert CSS `rotate(R) scale(S)` with top-left origin (matches MapTileLayer). */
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

/** Forward CSS `rotate(R) scale(S)` with top-left origin → screen point. */
function mapLocalToScreen(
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

interface ParentWorldTransform {
    offsetX: number;
    offsetY: number;
    scale: number;
    rotation: number;
}

interface MapProps {
    map: MapData;
    isActive: boolean;
    onUpdate: (updatedMap: MapData, options?: LiveSyncOptions) => void;
    isViewerMode: boolean;
    zIndex: number;
    scale?: number;
    gridSettings?: {
        showGrid: boolean;
        gridSize: number;
        useFixedGrid?: boolean;
        gridCellsX?: number;
        gridCellsY?: number;
        mapsLocked?: boolean;
        mapMaxScale?: number;
        mapZoomFine?: boolean;
    };
    onOpenAoEPalette?: () => void;
    /** Admin-only AI draft preview URL (authenticated). */
    aiDraftUrl?: string | null;
    showAiDraft?: boolean;
    /**
     * When set, this map is parented: local pose is relative to parent and
     * display uses parentWorld ∘ relative.
     */
    parentWorld?: ParentWorldTransform | null;
}

export const Map = memo(function Map({
    map,
    isActive,
    onUpdate,
    isViewerMode,
    zIndex,
    scale = 1,
    gridSettings,
    onOpenAoEPalette,
    aiDraftUrl = null,
    showAiDraft = false,
    parentWorld = null,
}: MapProps) {
    const isParented = Boolean(map.parentMapKey && parentWorld);
    const [position, setPosition] = useState(map.data.position);
    const [rotation, setRotation] = useState(map.data.rotation || 0);
    const [mapScale, setMapScale] = useState(map.data.scale);
    const [currentDisplayPos, setCurrentDisplayPos] = useState({ x: 0, y: 0 });
    const [isMapDragging, setIsMapDragging] = useState(false);

    // Use refs for tracking state that shouldn't trigger re-renders
    const lastUpdateRef = useRef<number>(0);
    const isDraggingRef = useRef(false);
    const dragRef = useRef<HTMLDivElement>(null);
    const mouseDragOffsetRef = useRef<{ x: number, y: number }>({ x: 0, y: 0 });
    const positionRef = useRef(position);

    // Track the map name and folder to detect changes
    const mapNameRef = useRef(map.name);
    const mapFolderRef = useRef(map.folder);
    const lastMapDataStringRef = useRef(JSON.stringify(map.data));

    // Determine grid cell size in pixels
    const useFixedGrid = gridSettings?.useFixedGrid || false;
    const gridCellsX = gridSettings?.gridCellsX || 25;
    const gridCellsY = gridSettings?.gridCellsY || 13;

    // Calculate grid cell size in pixels based on current viewport
    const cellWidth = useFixedGrid ? window.innerWidth / gridCellsX : gridSettings?.gridSize || 50;
    const cellHeight = useFixedGrid ? window.innerHeight / gridCellsY : gridSettings?.gridSize || 50;

    // Calculate a base grid size for scaling reference
    const baseGridSize = 50; // Standard 50px grid as reference point

    // Calculate the grid scaling factor (how much the current grid differs from base)
    const gridScaleFactor = cellWidth / baseGridSize;

    const mapsLocked = gridSettings?.mapsLocked === true;
    const transformLocked =
        mapsLocked || isAiLayerMap(map) || isViewerMode;

    const liveSync = useMemo(
        () => createThrottledLiveSync(onUpdate),
        [onUpdate],
    );

    // Update local state when props change (including external updates in viewer mode)
    useEffect(() => {
        if (isDraggingRef.current) {
            return;
        }
        // Check if this is a real map change using name and folder
        const isNewMap = map.name !== mapNameRef.current ||
            JSON.stringify(map.folder) !== JSON.stringify(mapFolderRef.current);

        // Also check if map data has changed by comparing serialized versions
        const currentMapDataString = JSON.stringify(map.data);
        const dataChanged = currentMapDataString !== lastMapDataStringRef.current;

        // Update refs for map identification
        mapNameRef.current = map.name;
        mapFolderRef.current = map.folder;
        lastMapDataStringRef.current = currentMapDataString;

        // Only update position if it has changed or it's a new map
        const positionChanged = JSON.stringify(map.data.position) !== JSON.stringify(position);
        const nextPosition =
            map.data.position && (isNewMap || positionChanged || dataChanged) ? map.data.position : null;

        // Only update rotation if it has changed or it's a new map
        const rotationChanged = map.data.rotation !== rotation;
        const nextRotation =
            map.data.rotation !== undefined && (isNewMap || rotationChanged || dataChanged)
                ? map.data.rotation
                : undefined;

        // Only update scale if it has changed or it's a new map
        const scaleChanged = map.data.scale !== mapScale;
        const nextScale =
            map.data.scale !== undefined && (isNewMap || scaleChanged || dataChanged)
                ? map.data.scale
                : undefined;

        queueMicrotask(() => {
            if (nextPosition) {
                setPosition(nextPosition);
                positionRef.current = nextPosition;
            }
            if (nextRotation !== undefined) {
                setRotation(nextRotation);
            }
            if (nextScale !== undefined) {
                setMapScale(nextScale);
            }
        });
    }, [map, position, rotation, mapScale]);

    // Update position ref when position state changes
    useEffect(() => {
        positionRef.current = position;
    }, [position]);

    // Convert pixel coordinates to grid coordinates (without snapping)
    const pixelToGridCoords = useCallback((pixelPos: { x: number, y: number }) => {
        return {
            x: pixelPos.x / cellWidth,
            y: pixelPos.y / cellHeight
        };
    }, [cellWidth, cellHeight]);

    // Convert grid coordinates to pixel position (without centering in cells)
    const gridCoordsToPixel = useCallback((gridPos: { x: number, y: number }) => {
        // Directly map grid coordinates to pixels - no snapping
        const pixelX = gridPos.x * cellWidth;
        const pixelY = gridPos.y * cellHeight;
        return { x: pixelX, y: pixelY };
    }, [cellWidth, cellHeight]);

    // Calculate display position based on storage format
    const calculateDisplayPosition = useCallback(() => {
        // Use the current position from the ref to avoid dependency cycles
        const currentPos = positionRef.current;
        if (!currentPos) return { x: 0, y: 0 };

        if (map.data.useGridCoordinates) {
            // Convert from grid coordinates to pixels for display
            return gridCoordsToPixel(currentPos);
        }
        return currentPos;
    }, [map.data.useGridCoordinates, gridCoordsToPixel]);

    // Calculate the effective map scale, considering grid size
    const getEffectiveScale = useCallback(() => {
        if (map.data.useGridScaling) {
            // If map is set to use grid-relative scaling, apply the grid factor
            return mapScale * gridScaleFactor;
        }
        // Otherwise, use the absolute scale value
        return mapScale;
    }, [mapScale, gridScaleFactor, map.data.useGridScaling]);

    const composedDisplay = useMemo(() => {
        if (!isParented || !parentWorld) {
            return {
                offsetX: currentDisplayPos.x,
                offsetY: currentDisplayPos.y,
                scale: getEffectiveScale() * (scale || 1),
                rotation,
            };
        }
        const screen = mapLocalToScreen(
            position.x,
            position.y,
            parentWorld.offsetX,
            parentWorld.offsetY,
            parentWorld.scale,
            parentWorld.rotation
        );
        return {
            offsetX: screen.x,
            offsetY: screen.y,
            scale: parentWorld.scale * (mapScale || 1),
            rotation: parentWorld.rotation + (rotation || 0),
        };
    }, [
        isParented,
        parentWorld,
        currentDisplayPos,
        getEffectiveScale,
        scale,
        rotation,
        position,
        mapScale,
    ]);

    // Make sure image is consistently positioned in both admin and viewer modes
    // Use the same positioning logic regardless of mode
    const getImageStyle = useCallback(() => {
        return {
            position: 'absolute',
            left: `${composedDisplay.offsetX}px`,
            top: `${composedDisplay.offsetY}px`,
            transform: `rotate(${composedDisplay.rotation}deg) scale(${composedDisplay.scale})`,
            transformOrigin: 'top left', // Use top left as transform origin consistently
            zIndex,
            opacity: map.data.isHidden ? (isViewerMode ? 0 : 0.4) : 1,
            pointerEvents: map.data.isHidden ? (isViewerMode ? 'none' : 'auto') : 'auto',
            willChange: isMapDragging ? 'transform' : undefined,
        } as React.CSSProperties;
    }, [composedDisplay, zIndex, map.data.isHidden, isViewerMode, isMapDragging]);

    // Create a throttled update function to reduce number of updates
    const throttledUpdate = useCallback((updateData: Partial<MapData['data']>) => {
        const now = Date.now();
        if (now - lastUpdateRef.current > 50) {  // Throttle to 20 updates per second
            const updatedMap = {
                ...map,
                data: {
                    ...map.data,
                    ...updateData
                }
            };
            onUpdate(updatedMap);
            lastUpdateRef.current = now;
        }
    }, [map, onUpdate]);

    // Update display position whenever relevant data changes
    useEffect(() => {
        const newDisplayPos = calculateDisplayPosition();
        queueMicrotask(() => setCurrentDisplayPos(newDisplayPos));
    }, [calculateDisplayPosition, position, map.data.useGridCoordinates]);

    // Handle window resize
    useEffect(() => {
        const handleResize = () => {
            // Only recalculate display position on resize, don't update state that would trigger another render
            const newDisplayPos = calculateDisplayPosition();
            setCurrentDisplayPos(newDisplayPos);
        };

        window.addEventListener('resize', handleResize);
        return () => {
            window.removeEventListener('resize', handleResize);
        };
    }, [calculateDisplayPosition]);

    // Handle mouse movement for dragging
    const handleMouseMove = useCallback((e: MouseEvent) => {
        if (!isDraggingRef.current) return;

        e.preventDefault();

        const mouseX = e.clientX;
        const mouseY = e.clientY;

        if (isParented && parentWorld) {
            const screenPos = {
                x: mouseX - mouseDragOffsetRef.current.x,
                y: mouseY - mouseDragOffsetRef.current.y,
            };
            const local = screenToMapLocal(
                screenPos.x,
                screenPos.y,
                parentWorld.offsetX,
                parentWorld.offsetY,
                parentWorld.scale,
                parentWorld.rotation
            );
            setPosition(local);
            positionRef.current = local;
            liveSync.throttledLive({
                ...map,
                data: {
                    ...map.data,
                    position: local,
                    useGridCoordinates: false,
                },
            });
            return;
        }

        // Apply the offset to keep the map at the same relative position under the cursor
        const gridPos = pixelToGridCoords({
            x: mouseX - mouseDragOffsetRef.current.x,
            y: mouseY - mouseDragOffsetRef.current.y
        });

        // Update position state with exact non-rounded grid coordinates
        setPosition(gridPos);
        // Update position ref directly to avoid dependency on position state
        positionRef.current = gridPos;

        // Update display position immediately for smooth dragging
        const pixelPos = gridCoordsToPixel(gridPos);
        setCurrentDisplayPos(pixelPos);

        liveSync.throttledLive({
            ...map,
            data: {
                ...map.data,
                position: gridPos,
                useGridCoordinates: true,
            },
        });
    }, [map, pixelToGridCoords, gridCoordsToPixel, liveSync, isParented, parentWorld]);

    // When mouse is released
    const handleMouseUp = useCallback(() => {
        if (isDraggingRef.current) {
            liveSync.commit({
                ...map,
                data: {
                    ...map.data,
                    position: positionRef.current,
                    useGridCoordinates: isParented ? false : true,
                },
            });

            isDraggingRef.current = false;
            setIsMapDragging(false);
            document.body.style.cursor = 'default';
        }
    }, [map, liveSync, isParented]);

    // Handle escape key to cancel dragging
    const handleKeyDown = useCallback((e: KeyboardEvent) => {
        if (e.key === 'Escape' && isDraggingRef.current) {
            isDraggingRef.current = false;
            setIsMapDragging(false);
            document.body.style.cursor = 'default';
        }
    }, []);

    // Add and remove event listeners
    useEffect(() => {
        if (isDraggingRef.current) {
            window.addEventListener('mousemove', handleMouseMove, { capture: true });
            window.addEventListener('mouseup', handleMouseUp, { capture: true });
            window.addEventListener('keydown', handleKeyDown);
            document.body.style.cursor = 'grabbing';
        }

        return () => {
            window.removeEventListener('mousemove', handleMouseMove, { capture: true });
            window.removeEventListener('mouseup', handleMouseUp, { capture: true });
            window.removeEventListener('keydown', handleKeyDown);
        };
    }, [handleMouseMove, handleMouseUp, handleKeyDown]);

    // Start dragging on mouse down
    const handleMouseDown = (e: React.MouseEvent) => {
        if (!isActive || transformLocked) return;

        e.preventDefault();
        e.stopPropagation();

        // Calculate the offset between mouse and current display position
        mouseDragOffsetRef.current = {
            x: e.clientX - composedDisplay.offsetX,
            y: e.clientY - composedDisplay.offsetY
        };

        isDraggingRef.current = true;
        setIsMapDragging(true);
        document.body.style.cursor = 'grabbing';

        // Add event listeners when dragging starts
        window.addEventListener('mousemove', handleMouseMove, { capture: true });
        window.addEventListener('mouseup', handleMouseUp, { capture: true });
        window.addEventListener('keydown', handleKeyDown);
    };

    // Handle wheel events for scaling and rotation (pivot under cursor)
    const handleWheel = (e: React.WheelEvent) => {
        if (!isActive || transformLocked) return;

        e.preventDefault();

        const fine = gridSettings?.mapZoomFine === true;

        if (isParented && parentWorld) {
            let newRotation = rotation;
            let newMapScale = mapScale;
            const update: Partial<MapData['data']> = {};
            if (e.shiftKey) {
                const step = fine ? MAP_ROTATE_STEP_FINE : MAP_ROTATE_STEP;
                const delta = e.deltaY > 0 ? -step : step;
                newRotation = ((rotation + delta) % 360 + 360) % 360;
                update.rotation = newRotation;
            } else {
                const step = fine ? MAP_ZOOM_STEP_FINE : MAP_ZOOM_STEP;
                const delta = e.deltaY > 0 ? -step : step;
                const maxScale = Math.min(
                    50,
                    Math.max(1, gridSettings?.mapMaxScale ?? MAP_DEFAULT_MAX_SCALE),
                );
                newMapScale = Math.min(maxScale, Math.max(MAP_MIN_SCALE, mapScale + delta));
                update.scale = newMapScale;
            }
            setRotation(newRotation);
            setMapScale(newMapScale);
            throttledUpdate({
                ...update,
                useGridCoordinates: false,
            });
            return;
        }

        const displayScale = scale || 1;
        const oldEffective = getEffectiveScale() * displayScale;
        const oldOffset = currentDisplayPos;
        const pointer = { x: e.clientX, y: e.clientY };
        const local = screenToMapLocal(
            pointer.x,
            pointer.y,
            oldOffset.x,
            oldOffset.y,
            oldEffective,
            rotation,
        );

        let newRotation = rotation;
        let newMapScale = mapScale;
        let newEffective = oldEffective;
        const update: Partial<MapData['data']> = {};

        if (e.shiftKey) {
            const step = fine ? MAP_ROTATE_STEP_FINE : MAP_ROTATE_STEP;
            const delta = e.deltaY > 0 ? -step : step;
            newRotation = ((rotation + delta) % 360 + 360) % 360;
            update.rotation = newRotation;
        } else {
            const step = fine ? MAP_ZOOM_STEP_FINE : MAP_ZOOM_STEP;
            const delta = e.deltaY > 0 ? -step : step;
            const maxScale = Math.min(
                50,
                Math.max(1, gridSettings?.mapMaxScale ?? MAP_DEFAULT_MAX_SCALE),
            );
            newMapScale = Math.min(maxScale, Math.max(MAP_MIN_SCALE, mapScale + delta));
            // Zoom always enables grid-relative scaling
            newEffective = newMapScale * gridScaleFactor * displayScale;
            update.scale = newMapScale;
            update.useGridScaling = true;
        }

        // Keep the map-local point under the cursor fixed by adjusting top-left offset
        const projected = mapLocalToScreen(
            local.x,
            local.y,
            oldOffset.x,
            oldOffset.y,
            newEffective,
            newRotation,
        );
        const newPixelPos = {
            x: oldOffset.x + (pointer.x - projected.x),
            y: oldOffset.y + (pointer.y - projected.y),
        };
        const newGridPos = pixelToGridCoords(newPixelPos);

        setRotation(newRotation);
        setMapScale(newMapScale);
        setPosition(newGridPos);
        positionRef.current = newGridPos;
        setCurrentDisplayPos(newPixelPos);

        throttledUpdate({
            ...update,
            position: newGridPos,
            useGridCoordinates: true,
        });
    };

    // For rendering, use the calculated display position
    const effectiveScale = composedDisplay.scale;

    // Handle double click to open AoE palette
    const handleDoubleClick = (e: React.MouseEvent) => {
        if (isViewerMode || !onOpenAoEPalette) return;

        e.preventDefault();
        e.stopPropagation();

        // Use the parent's AoE palette open function
        onOpenAoEPalette();
    };

    return (
        <>
            <div
                ref={dragRef}
                className={`absolute ${isActive && !transformLocked ? 'cursor-grab' : ''} ${isMapDragging ? 'cursor-grabbing' : ''}`}
                style={getImageStyle()}
                onMouseDown={handleMouseDown}
                onWheel={handleWheel}
                onDoubleClick={handleDoubleClick}
                title={
                    isActive && isAiLayerMap(map)
                        ? 'AI layers stay locked to their parent map'
                        : mapsLocked && isActive
                          ? 'Maps are locked'
                          : undefined
                }
            >
                <MapTileLayer
                    mapName={map.name}
                    folder={map.folder}
                    effectiveScale={effectiveScale}
                    offsetX={currentDisplayPos.x}
                    offsetY={currentDisplayPos.y}
                    rotationDeg={rotation}
                    alt={map.name}
                />

                {showAiDraft && aiDraftUrl && (
                    <AuthedImage
                        src={aiDraftUrl}
                        alt="AI draft preview"
                        className="absolute inset-0 h-full w-full object-fill pointer-events-none ring-2 ring-amber-400/80"
                    />
                )}

                {/* Show a visual indicator for hidden maps */}
                {map.data.isHidden && (
                    <div className="absolute top-2 right-2 bg-black/60 p-1 rounded-full">
                        <EyeOff className="h-4 w-4 text-white" />
                    </div>
                )}
            </div>


        </>
    );
});