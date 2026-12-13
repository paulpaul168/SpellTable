'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Scene as SceneType } from '../../types/map';
import { websocketService } from '../../services/websocket';
import { RippleViewer } from '../../components/RippleViewer';
import { ProtectedRoute } from '../../components/ProtectedRoute';
import { ScreenShareOverlay } from '../../components/ScreenShareOverlay';
import { ViewerPlayArea } from '../../components/ViewerPlayArea';
import { useScreenShareViewer } from '@/hooks/useScreenShareViewer';
import { Button } from '../../components/ui/button';
import { getPlayAreaRect, migrateAoEMarkers } from '@/utils/aoeCoordinates';

function withMigratedAoEMarkers(
    scene: SceneType,
    container: HTMLElement | null
): SceneType {
    const rect = getPlayAreaRect(container);
    return {
        ...scene,
        aoeMarkers: migrateAoEMarkers(scene.aoeMarkers, rect),
    };
}

const initialScene: SceneType = {
    id: 'default',
    name: 'Default Scene',
    maps: [],
    activeMapId: null,
    gridSettings: {
        showGrid: true,
        gridSize: 50,
        useFixedGrid: true,
        gridCellsX: 32,
        gridCellsY: 18
    },
    initiativeOrder: [],
    showCurrentPlayer: false,
    aoeMarkers: [],
    fogOfWar: []
};

export default function ViewerPage() {
    const [scene, setScene] = useState<SceneType>(initialScene);
    const [highlightedMarkerId, setHighlightedMarkerId] = useState<string | null>(null);
    const [isViewerBlanked, setIsViewerBlanked] = useState(false);
    const [isViewerRotated, setIsViewerRotated] = useState(false);
    const { remoteStream, isShareActive } = useScreenShareViewer();
    const router = useRouter();

    // Use fixed 1.0 scale to match admin view exactly
    const displayScale = 1.0;
    const playAreaRef = useRef<HTMLDivElement>(null);

    const applySceneWithAoEMigration = useCallback(
        (nextScene: SceneType): SceneType =>
            withMigratedAoEMarkers(nextScene, playAreaRef.current),
        []
    );

    useEffect(() => {
        websocketService.connect();

        const unsubscribe = websocketService.addListener((data) => {
            if (data.type === 'scene_update' && data.scene) {
                // Make sure we preserve map positioning data exactly as it comes from admin
                const updatedScene = {
                    ...data.scene,
                    initiativeOrder: data.scene.initiativeOrder || [],
                    gridSettings: data.scene.gridSettings || {
                        showGrid: true,
                        gridSize: 50
                    },
                    aoeMarkers: data.scene.aoeMarkers || [],
                    fogOfWar: data.scene.fogOfWar || []
                };

                // Ensure maps have proper position data
                if (updatedScene.maps && updatedScene.maps.length > 0) {
                    updatedScene.maps = updatedScene.maps.map(map => ({
                        ...map,
                        data: {
                            ...map.data,
                            // Keep parent-local pixels for AI layers; default grid coords for roots
                            useGridCoordinates: map.parentMapKey
                                ? false
                                : map.data.useGridCoordinates !== undefined
                                  ? map.data.useGridCoordinates
                                  : true,
                        }
                    }));
                }

                setScene(applySceneWithAoEMigration(updatedScene));
            } else if (data.type === 'display_scale_update') {
                // Fixed scale, ignoring scale updates from server
            } else if (data.type === 'highlight_marker' && data.markerId) {
                // Handle marker highlight from admin
                const markerId = data.markerId as string;
                setHighlightedMarkerId(markerId);

                // Clear the highlight after a delay
                setTimeout(() => {
                    setHighlightedMarkerId(null);
                }, 2100); // Match the same duration used in admin view
            } else if (data.type === 'blank_viewer') {
                console.log('Viewer received blank_viewer command');
                setIsViewerBlanked(true);
            } else if (data.type === 'unblank_viewer') {
                console.log('Viewer received unblank_viewer command');
                setIsViewerBlanked(false);
            } else if (data.type === 'rotate_viewer') {
                console.log('Viewer received rotate_viewer command');
                setIsViewerRotated(true);
            } else if (data.type === 'unrotate_viewer') {
                console.log('Viewer received unrotate_viewer command');
                setIsViewerRotated(false);
            }
        });

        return () => {
            unsubscribe();
            websocketService.disconnect();
        };
    }, [applySceneWithAoEMigration]);

    // Add window resize handler to keep viewer and admin views in sync
    useEffect(() => {
        let resyncTimeout: ReturnType<typeof setTimeout> | null = null;

        // Function to handle window resize
        const handleResize = () => {
            // Force a re-render to recalculate grid and positions
            setScene(prevScene => ({ ...prevScene }));

            // Trailing-throttle the resync request; resize fires in bursts
            if (resyncTimeout) return;
            resyncTimeout = setTimeout(() => {
                resyncTimeout = null;
                websocketService.send({ type: 'request_scene_update' });
            }, 1000);
        };

        // Add resize listener
        window.addEventListener('resize', handleResize);

        // Remove listener on cleanup
        return () => {
            window.removeEventListener('resize', handleResize);
            if (resyncTimeout) {
                clearTimeout(resyncTimeout);
            }
        };
    }, []);

    return (
        <ProtectedRoute>
            <>
            <div
                className="dark relative flex h-dvh w-dvw overflow-hidden bg-gameboard"
                style={{
                    transform: isViewerRotated ? 'rotate(180deg)' : 'none',
                    transformOrigin: 'center center',
                }}
            >
                {/* Main Content */}
                <div
                    ref={playAreaRef}
                    className="flex-1 relative w-full h-full overflow-hidden"
                    style={{
                        height: '100%',
                        width: '100%',
                        margin: 0,
                        padding: 0
                    }}
                >
                    {/* Skip heavy gameboard while screen share covers the display (Pi decode budget). */}
                    {!isShareActive && (
                        <ViewerPlayArea
                            scene={scene}
                            playAreaRef={playAreaRef}
                            displayScale={displayScale}
                            highlightedMarkerId={highlightedMarkerId}
                        />
                    )}
                </div>

                {/* Display Scale Indicator */}
                {!isShareActive && displayScale !== 1.0 && (
                    <div className="glass-panel absolute bottom-4 right-16 z-[1100] rounded px-2 py-1 text-xs text-muted-foreground">
                        <div className="flex items-center gap-2">
                            <span>Scaling: {(displayScale * 100).toFixed(1)}%</span>
                        </div>
                    </div>
                )}

                {/* Navigation Button — above play-area layers (aoe/fog ~100–150+) */}
                {!isShareActive && (
                    <div className="absolute top-4 right-4 z-[1100]">
                        <Button
                            onClick={() => router.push('/viewer/campaigns')}
                            variant="outline"
                            size="sm"
                            className="glass-panel"
                        >
                            Campaign Diary
                        </Button>
                    </div>
                )}

                {/* Blank Overlay - Hide all content when admin blanks the viewer */}
                {isViewerBlanked && !isShareActive && (
                    <div
                        className="absolute inset-0 bg-black z-[9999] flex items-center justify-center"
                        style={{ height: '100vh', width: '100vw' }}
                    >
                        <div className="text-center">
                            <div className="mx-auto mb-4 h-8 w-8 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary"></div>
                            <p className="text-sm text-muted-foreground">Waiting for presentation to resume...</p>
                        </div>
                    </div>
                )}

                <ScreenShareOverlay stream={remoteStream} active={isShareActive} />
            </div>
            {!isShareActive && (
                <RippleViewer
                    hidden={isViewerBlanked}
                    gridSettings={scene.gridSettings}
                    playAreaRef={playAreaRef}
                    mapCount={scene.maps?.length ?? 0}
                />
            )}
            </>
        </ProtectedRoute>
    );
}
