"use client"

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { Scene as SceneType, MapData, AoEMarker as AoEMarkerType, FogOfWar as FogOfWarType, MapPosition } from '../types/map';
import { Map } from './Map';
import { websocketService } from '@/services/websocket';
import { UploadDialog } from './UploadDialog';
import { MapUploadCompleteResult } from './MapUploadDialog';
import { Button } from '@/components/ui/button';
import {
    LayoutGrid,
    Users,
    Upload,
    Save,
    Image as ImageIcon,
    Settings,
    FolderOpen,
    ExternalLink,
    Grid,
    Eye,
    EyeOff,
    Music,
    Zap,
    Database,
    Move,
    RotateCw,
    UserPlus,
    Shield,
    BookOpen,
    Skull,
    Dices,
    Menu,
    Map as MapIcon,
    Cloud,
    ScreenShare,
    ScreenShareOff,
    Sparkles,
    Compass,
} from 'lucide-react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { GameboardDock } from '@/components/gameboard/GameboardDock';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { SaveSceneDialog } from './SaveSceneDialog';
import { MapListSidebar } from './MapListSidebar';
import { useToast } from "@/components/ui/use-toast";
import { useScreenSharePublisher } from '@/hooks/useScreenSharePublisher';
import {
    InitiativeSidebar,
    type InitiativeSidebarHandle,
} from './InitiativeSidebar';
import { EncounterGeneratorDialog } from './EncounterGeneratorDialog';
import { EncounterHistoryEntry, InitiativeEntry } from '@/types/map';
import { SceneManagement } from './SceneManagement';
import { Soundboard } from './Soundboard';
import { cn } from '@/lib/utils';
import { getJsonCookie, setJsonCookie } from '@/lib/cookies';
import { InitiativeIndicator } from './InitiativeIndicator';
import { AoEMarker } from './AoEMarker';
import { CombatantToken } from './CombatantToken';
import { AoEPalette } from './AoEPalette';
import { FogOfWar } from './FogOfWar';
import {
    adaptAoEMarkersSnap,
    getPlayAreaRect,
    migrateAoEMarkers,
} from '@/utils/aoeCoordinates';
import type { LiveSyncOptions } from '@/utils/liveSync';
import {
    DEFAULT_TOKEN_FOOTPRINT,
    mapPositionsEqual,
    normalizeTokenFootprint,
    pointerToTokenPosition,
} from '@/utils/tokenFootprint';
import { TokenMovementTrail } from './TokenMovementTrail';
import type { MeasurePoint } from '@/utils/measureDistance';
import { computeTurnMovementTrail } from '@/utils/turnMovementTrail';
import { FogOfWarPalette } from './FogOfWarPalette';
import { MapAiDraftBar, type ActiveMapDraft } from './MapAiDraftBar';
import { MapInpaintTool } from './MapInpaintTool';
import {
    deleteAiLayerFile,
    draftPreviewUrl,
    fetchComfyStatus,
    fetchMapAiLayers,
    type AiAcceptLayerResult,
} from '@/services/mapAi';
import {
    collectSubtreeKeys,
    isAiLayerMap,
    mapsByKeyMap,
    resolveWorldTransform,
} from '@/utils/mapParenting';
import {
    insertLayersNearParents,
    missingAiLayersForMaps,
} from '@/utils/aiLayerAttach';
import { DisplayCalculator } from './DisplayCalculator';
import { BackupDialog } from './BackupDialog';
import { GameboardMenu } from './GameboardMenu';
import { NightModeOverlay } from './NightModeOverlay';
import { CompassRose } from './CompassRose';
import { CompassSettingsDialog } from './CompassSettingsDialog';
import { useNightMode } from '@/hooks/useNightMode';
import { playAreaLayerZIndex } from '@/utils/playAreaLayers';
import { MoveEverythingDialog } from './MoveEverythingDialog';
import { UserManagementDialog } from './UserManagementDialog';
import { useAuth } from '@/contexts/AuthContext';
import { authService } from '@/services/auth';
import {getApiUrl} from "@/utils/api";
import {MonsterManagementDialog} from "@/components/MonsterManagementDialog";
import { TableHandoutDialog } from '@/components/TableHandoutDialog';
import {
    mapKeyOf,
    normalizeActiveMapId,
    sameMap,
    type MapIdentity,
} from '@/utils/mapUrls';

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

interface SceneProps {
    initialScene?: SceneType;
    isAdmin?: boolean;
    initialDisplayScale?: number;
}

interface SceneOperationStatusDialogProps {
    isOpen: boolean;
    onClose: () => void;
    type: 'success' | 'error' | 'info';
    message: string;
}

const SceneOperationStatusDialog: React.FC<SceneOperationStatusDialogProps> = ({
    isOpen,
    onClose,
    type,
    message,
}) => {
    const title =
        type === 'success' ? 'Success' : type === 'error' ? 'Error' : 'Info';

    return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>{message}</DialogDescription>
                </DialogHeader>
            </DialogContent>
        </Dialog>
    );
};

const DOCK_COOKIE = 'spelltable_dock';

type DockCookieState = {
    showMapList: boolean;
    showInitiative: boolean;
    showEnemyStatBlock: boolean;
    isSoundboardOpen: boolean;
    isCleanLayout: boolean;
    isAoEPaletteOpen: boolean;
    isFogOfWarPaletteOpen: boolean;
    isAiInpaintOpen: boolean;
};

const DEFAULT_DOCK_COOKIE: DockCookieState = {
    showMapList: false,
    showInitiative: true,
    showEnemyStatBlock: true,
    isSoundboardOpen: false,
    isCleanLayout: false,
    isAoEPaletteOpen: false,
    isFogOfWarPaletteOpen: false,
    isAiInpaintOpen: false,
};

function readDockCookie(): DockCookieState {
    const stored = getJsonCookie<Partial<DockCookieState>>(DOCK_COOKIE);
    if (!stored) return { ...DEFAULT_DOCK_COOKIE };
    return { ...DEFAULT_DOCK_COOKIE, ...stored };
}

export const Scene: React.FC<SceneProps> = ({ initialScene, isAdmin = false, initialDisplayScale = 1.0 }) => {
    const { toast } = useToast();
    const { user, logout, isAdmin: isUserAdmin } = useAuth();
    const router = useRouter();
    const {
        isSharing: isScreenSharing,
        startSharing,
        stopSharing,
    } = useScreenSharePublisher();
    const [scene, setScene] = useState<SceneType>(() => {
        const maps = initialScene?.maps || [];
        return {
            id: initialScene?.id || 'default',
            name: initialScene?.name || 'Default Scene',
            maps,
            activeMapId: normalizeActiveMapId(initialScene?.activeMapId || null, maps),
            gridSettings: initialScene?.gridSettings || {
                showGrid: true,
                gridSize: 50,
                useFixedGrid: true,
                gridCellsX: 18,
                gridCellsY: 32
            },
            initiativeOrder: initialScene?.initiativeOrder || [],
            encounterHistory: initialScene?.encounterHistory || [],
            showCurrentPlayer: true,
            aoeMarkers: initialScene?.aoeMarkers || [],
            fogOfWar: initialScene?.fogOfWar || [],
            images: initialScene?.images || [],
            sortOrder: initialScene?.sortOrder,
            folder: initialScene?.folder,
            tableDisplay: initialScene?.tableDisplay ?? {
                autoShowMonsterArt: false,
                handout: null,
            },
        };
    });
    const [connectionStatus, setConnectionStatus] = useState('connecting');
    const [isUploadOpen, setIsUploadOpen] = useState(false);
    const [isSaveSceneOpen, setIsSaveSceneOpen] = useState(false);
    const [operationStatus, setOperationStatus] = useState<{
        type: 'success' | 'error' | 'info';
        message: string;
    } | null>(null);
    const [isViewerMode] = useState(false);
    const [showMapList, setShowMapList] = useState(DEFAULT_DOCK_COOKIE.showMapList);
    const [showInitiative, setShowInitiative] = useState(
        DEFAULT_DOCK_COOKIE.showInitiative
    );
    const [showEnemyStatBlock, setShowEnemyStatBlock] = useState(
        DEFAULT_DOCK_COOKIE.showEnemyStatBlock
    );
    const [isSceneManagementOpen, setIsSceneManagementOpen] = useState(false);
    const [isSoundboardOpen, setIsSoundboardOpen] = useState(
        DEFAULT_DOCK_COOKIE.isSoundboardOpen
    );
    const [isCleanLayout, setIsCleanLayout] = useState(
        DEFAULT_DOCK_COOKIE.isCleanLayout
    );
    const [isAoEPaletteOpen, setIsAoEPaletteOpen] = useState(
        DEFAULT_DOCK_COOKIE.isAoEPaletteOpen
    );
    const [isFogOfWarPaletteOpen, setIsFogOfWarPaletteOpen] = useState(
        DEFAULT_DOCK_COOKIE.isFogOfWarPaletteOpen
    );
    const [isAiInpaintOpen, setIsAiInpaintOpen] = useState(
        DEFAULT_DOCK_COOKIE.isAiInpaintOpen
    );
    const [dockCookieReady, setDockCookieReady] = useState(false);
    const [comfyEnabled, setComfyEnabled] = useState(false);
    const [mapAiDraft, setMapAiDraft] = useState<ActiveMapDraft | null>(null);
    const [showAiDraft, setShowAiDraft] = useState(true);
    const [mapArtRevision, setMapArtRevision] = useState(0);
    const [isDisplayCalculatorOpen, setIsDisplayCalculatorOpen] = useState(false);
    const [isGridSettingsOpen, setIsGridSettingsOpen] = useState(false);
    const [isCompassDialogOpen, setIsCompassDialogOpen] = useState(false);
    const [isPresenceDialogOpen, setIsPresenceDialogOpen] = useState(false);
    const [connectedClients, setConnectedClients] = useState<
        { username: string; role: string | null }[]
    >([]);
    const [isBackupDialogOpen, setIsBackupDialogOpen] = useState(false);

    // Live presence: track websocket clients connected to this session.
    useEffect(() => {
        const unsubscribe = websocketService.addListener((data) => {
            if (data.type === 'presence' && Array.isArray(data.clients)) {
                setConnectedClients(
                    data.clients as { username: string; role: string | null }[]
                );
            }
        });
        return unsubscribe;
    }, []);

    const connectedClientsByName = useMemo(() => {
        type GroupedClient = { role: string | null; count: number };
        const grouped: Record<string, GroupedClient> = {};
        for (const client of connectedClients) {
            const existing = grouped[client.username];
            if (existing) {
                existing.count += 1;
            } else {
                grouped[client.username] = { role: client.role, count: 1 };
            }
        }
        return Object.entries(grouped);
    }, [connectedClients]);
    const [hideInvisibleMaps, setHideInvisibleMaps] = useState(true);
    const [highlightedMarkerId, setHighlightedMarkerId] = useState<string | null>(null);
    const [highlightedFogOfWarId, setHighlightedFogOfWarId] = useState<string | null>(null);
    const [locatePulse, setLocatePulse] = useState<{ entryId: string; pulseId: number } | null>(
        null
    );
    const locatePulseIdRef = useRef(0);
    const [isMoveEverythingOpen, setIsMoveEverythingOpen] = useState(false);
    const [isViewerBlanked, setIsViewerBlanked] = useState(false);
    const [isViewerRotated, setIsViewerRotated] = useState(false);
    const [isUserManagementOpen, setIsUserManagementOpen] = useState(false);
    const [isMonsterManagementOpen, setIsMonsterManagementOpen] = useState(false);
    const [isEncounterGeneratorOpen, setIsEncounterGeneratorOpen] = useState(false);
    const [isTableHandoutOpen, setIsTableHandoutOpen] = useState(false);
    const initiativeSidebarRef = useRef<InitiativeSidebarHandle>(null);
    const [placingEntryId, setPlacingEntryId] = useState<string | null>(null);
    const [gameboardActiveTool, setGameboardActiveTool] = useState('pointer');
    const { isDarkMode, brightness, applyNightMode } = useNightMode();

    const isToolCaptureMode =
        gameboardActiveTool === 'measure' || gameboardActiveTool === 'marker';

    const displayScale = 1.0;
    const playAreaRef = useRef<HTMLDivElement>(null);
    const sceneRef = useRef(scene);
    useEffect(() => {
        sceneRef.current = scene;
    }, [scene]);

    const currentTurnEntryId = scene.initiativeOrder.find(
        (e) => e.isCurrentTurn && !e.isKilled
    )?.id;

    const currentTurnEntry = scene.initiativeOrder.find(
        (e) => e.id === currentTurnEntryId
    );
    const movementPath = useMemo(
        () => currentTurnEntry?.turnMovementPath ?? [],
        [currentTurnEntry?.turnMovementPath]
    );

    const [movementPreviewPoint, setMovementPreviewPoint] = useState<MeasurePoint | null>(
        null
    );

    const [prevTurnEntryId, setPrevTurnEntryId] = useState(currentTurnEntryId);
    if (prevTurnEntryId !== currentTurnEntryId) {
        setPrevTurnEntryId(currentTurnEntryId);
        if (!currentTurnEntryId) {
            setMovementPreviewPoint(null);
        }
    }

    useEffect(() => {
        const stored = readDockCookie();
        // eslint-disable-next-line react-hooks/set-state-in-effect -- restore dock layout cookie after mount; cookies are not available during SSR render
        setShowMapList(stored.showMapList);
        setShowInitiative(stored.showInitiative);
        setShowEnemyStatBlock(stored.showEnemyStatBlock);
        setIsSoundboardOpen(stored.isSoundboardOpen);
        setIsCleanLayout(stored.isCleanLayout);
        setIsAoEPaletteOpen(stored.isAoEPaletteOpen);
        setIsFogOfWarPaletteOpen(stored.isFogOfWarPaletteOpen);
        setIsAiInpaintOpen(stored.isAiInpaintOpen);
        setDockCookieReady(true);
    }, []);

    useEffect(() => {
        if (!dockCookieReady) return;
        setJsonCookie(DOCK_COOKIE, {
            showMapList,
            showInitiative,
            showEnemyStatBlock,
            isSoundboardOpen,
            isCleanLayout,
            isAoEPaletteOpen,
            isFogOfWarPaletteOpen,
            isAiInpaintOpen,
        } satisfies DockCookieState);
    }, [
        dockCookieReady,
        showMapList,
        showInitiative,
        showEnemyStatBlock,
        isSoundboardOpen,
        isCleanLayout,
        isAoEPaletteOpen,
        isFogOfWarPaletteOpen,
        isAiInpaintOpen,
    ]);

    const movementTrail = useMemo(
        () =>
            computeTurnMovementTrail({
                path: movementPath,
                previewPoint: movementPreviewPoint,
                gridSettings: scene.gridSettings,
                // eslint-disable-next-line react-hooks/refs -- play area DOM node for trail geometry; recomputed on re-render
                containerRef: playAreaRef.current,
                entry: currentTurnEntry,
            }),
        [
            movementPath,
            movementPreviewPoint,
            scene.gridSettings,
            currentTurnEntry,
        ]
    );

    const applySceneWithAoEMigration = useCallback(
        (nextScene: SceneType): SceneType =>
            withMigratedAoEMarkers(nextScene, playAreaRef.current),
        []
    );

    useEffect(() => {
        if (!isAdmin) return;
        void fetchComfyStatus()
            .then((s) => setComfyEnabled(s.enabled && s.reachable))
            .catch(() => setComfyEnabled(false));
    }, [isAdmin]);

    // Re-attach AI layers from manifests if the scene lost them (HMR / save race).
    const mapIdentityKey = (scene.maps ?? []).map((m) => mapKeyOf(m)).join('|');

    useEffect(() => {
        if (!isAdmin || isViewerMode) return;
        let cancelled = false;
        const maps = scene.maps ?? [];
        if (maps.length === 0) return;
        void (async () => {
            const missing = await missingAiLayersForMaps(maps);
            if (cancelled || missing.length === 0) return;
            setScene((prev) => {
                const stillMissing = missing.filter(
                    (layer) => !prev.maps.some((m) => mapKeyOf(m) === mapKeyOf(layer))
                );
                if (stillMissing.length === 0) return prev;
                const nextMaps = insertLayersNearParents(prev.maps, stillMissing);
                const next = { ...prev, maps: nextMaps };
                websocketService.sendSceneUpdate(next);
                return next;
            });
        })();
        return () => {
            cancelled = true;
        };
        // Re-run when map identity set changes (not on every pose tweak).
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        isAdmin,
        isViewerMode,
        mapIdentityKey,
    ]);

    useEffect(() => {
        websocketService.connect();

        const unsubscribe = websocketService.addListener((data) => {
            if (data.type === 'scene_update' && data.scene) {
                const incomingScene = data.scene;
                const incomingMaps = incomingScene.maps || [];
                const currentActiveMapId = sceneRef.current.activeMapId;

                if (currentActiveMapId && currentActiveMapId !== incomingScene.activeMapId) {
                    const hasCurrentMapInIncoming = incomingMaps.some(
                        (m) =>
                            mapKeyOf(m) === currentActiveMapId ||
                            m.name === currentActiveMapId,
                    );

                    if (!hasCurrentMapInIncoming) {
                        const currentScene = sceneRef.current;
                        const potentialRenamedMap = currentScene.maps.find(
                            (m) =>
                                !incomingScene.maps.some((im) => sameMap(im, m)) &&
                                (mapKeyOf(m) === currentActiveMapId ||
                                    m.name === currentActiveMapId),
                        );

                        if (potentialRenamedMap) {
                            return;
                        }
                    }
                }

                const maps = incomingMaps;
                setScene(
                    applySceneWithAoEMigration({
                        ...data.scene,
                        maps,
                        activeMapId: normalizeActiveMapId(
                            data.scene.activeMapId,
                            maps,
                        ),
                        gridSettings: data.scene.gridSettings || {
                            showGrid: true,
                            gridSize: 50
                        },
                        initiativeOrder: data.scene.initiativeOrder || [],
                        images: data.scene.images || [],
                        aoeMarkers: data.scene.aoeMarkers || [],
                        fogOfWar: data.scene.fogOfWar || []
                    })
                );
            } else if (data.type === 'connection_status') {
                setConnectionStatus(data.status || 'unknown');
            } else if (data.type === 'ripple_viewer_ready') {
                toast({
                    title: "Viewer Connected",
                    description: "A viewer is ready to receive ripple effects",
                    duration: 3000,
                });
            } else if (data.type === 'viewer_blank_status') {
                // Update blank status from server (if we need server-side state sync)
                setIsViewerBlanked(data.isBlank === true);
            }
        });

        return () => {
            unsubscribe();
            websocketService.disconnect();
        };
    }, [applySceneWithAoEMigration, toast]);

    const applyScenePatch = useCallback(
        (buildNext: (prev: SceneType) => SceneType, options?: LiveSyncOptions) => {
            setScene((prev) => {
                const next = buildNext(prev);
                websocketService.sendSceneUpdate(
                    next,
                    options?.debounce ? { debounce: true } : undefined,
                );
                return options?.live ? prev : next;
            });
        },
        [],
    );

    const handleMapUpdate = useCallback(
        (updatedMap: MapData, options?: LiveSyncOptions) => {
            applyScenePatch(
                (prev) => ({
                    ...prev,
                    maps: prev.maps.map((m) => (sameMap(m, updatedMap) ? updatedMap : m)),
                }),
                options,
            );
            // AI layers stay locked to parent — never rewrite relative pose from UI.
            if (isAiLayerMap(updatedMap)) {
                return;
            }
        },
        [applyScenePatch],
    );

    const handleOpenAoEPalette = useCallback(() => {
        setIsAoEPaletteOpen(true);
    }, []);

    const createMapDataForScene = (
        mapName: string,
        mapInfo?: { folder?: string | null }
    ): MapData => {
        const gridCellsX = scene.gridSettings.gridCellsX || 32;
        const gridCellsY = scene.gridSettings.gridCellsY || 18;
        const centerGridX = Math.floor(gridCellsX / 2);
        const centerGridY = Math.floor(gridCellsY / 2);

        return {
            name: mapName,
            folder: mapInfo?.folder ?? undefined,
            data: {
                position: { x: centerGridX, y: centerGridY },
                useGridCoordinates: true,
                useGridScaling: true,
                scale: 1,
                rotation: 0,
                isHidden: false,
            },
        };
    };

    const addMapsToScene = async (entries: MapIdentity[]) => {
        const uniqueEntries: MapIdentity[] = [];
        const seen = new Set<string>();
        for (const entry of entries) {
            if (!entry?.name) continue;
            const key = mapKeyOf(entry);
            if (seen.has(key)) continue;
            seen.add(key);
            uniqueEntries.push({
                name: entry.name,
                folder: entry.folder ?? null,
            });
        }
        if (uniqueEntries.length === 0) return;

        const entriesToAdd = uniqueEntries.filter(
            (entry) => !scene.maps.some((m) => sameMap(m, entry))
        );

        try {
            let mapsToAppend: MapData[] = [];

            if (entriesToAdd.length > 0) {
                const API_BASE_URL = getApiUrl();
                const listResponse = await fetch(`${API_BASE_URL}/maps/list`, {
                    headers: { ...authService.getAuthHeader() },
                });
                if (!listResponse.ok) throw new Error('Failed to fetch map list');

                const listData = await listResponse.json();
                const libraryMaps: MapIdentity[] = listData.maps || [];

                const notFound: string[] = [];
                for (const entry of entriesToAdd) {
                    const mapInfo = libraryMaps.find((m) => sameMap(m, entry));
                    if (!mapInfo) {
                        notFound.push(mapKeyOf(entry));
                        continue;
                    }
                    const base = createMapDataForScene(mapInfo.name, {
                        folder: mapInfo.folder ?? null,
                    });
                    mapsToAppend.push(base);

                    // Auto-attach persisted AI overlay layers for this map.
                    try {
                        const layersResp = await fetchMapAiLayers(
                            mapInfo.folder ?? null,
                            mapInfo.name
                        );
                        const folder = mapInfo.folder ?? null;
                        const existingKeys = new Set([
                            ...scene.maps.map((m) => mapKeyOf(m)),
                            ...mapsToAppend.map((m) => mapKeyOf(m)),
                        ]);
                        for (const layer of layersResp.layers || []) {
                            const layerKey = folder
                                ? `${folder}/${layer.name}`
                                : layer.name;
                            if (existingKeys.has(layerKey)) continue;
                            const parentKey = folder
                                ? `${folder}/${layer.parentName}`
                                : layer.parentName;
                            mapsToAppend.push({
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
                            existingKeys.add(layerKey);
                        }
                    } catch (err) {
                        console.warn('Failed to load AI layers for map', mapInfo.name, err);
                    }
                }

                if (notFound.length > 0) {
                    toast({
                        title: 'Warning',
                        description: `Map(s) not found in library: ${notFound.join(', ')}`,
                        variant: 'destructive',
                        duration: 3000,
                    });
                }
            }

            const last = uniqueEntries[uniqueEntries.length - 1];
            const activeMapId = mapKeyOf(last);
            const nextMaps = [...scene.maps, ...mapsToAppend];
            const updatedScene = {
                ...scene,
                maps: nextMaps,
                activeMapId: normalizeActiveMapId(activeMapId, nextMaps) ?? activeMapId,
            };

            setScene(updatedScene);
            websocketService.sendSceneUpdate(updatedScene);

            if (mapsToAppend.length > 0) {
                const baseCount = mapsToAppend.filter((m) => !m.parentMapKey).length;
                toast({
                    title: 'Maps Added',
                    description:
                        baseCount === 1
                            ? `Map "${mapsToAppend.find((m) => !m.parentMapKey)?.name}" added to scene`
                            : `${baseCount} maps added to scene`,
                    duration: 3000,
                });
            }
        } catch (error) {
            console.error('Error adding maps to scene:', error);
            toast({
                title: 'Error',
                description: 'Failed to add maps to scene. Please try again.',
                variant: 'destructive',
                duration: 3000,
            });
        }
    };

    const handleMapsAdd = (entries: MapIdentity[]) => {
        void addMapsToScene(entries);
    };

    const handleMapSelect = async (mapId: string | null) => {
        if (!mapId) {
            const updatedScene = {
                ...scene,
                activeMapId: null,
            };
            setScene(updatedScene);
            websocketService.sendSceneUpdate(updatedScene);
            return;
        }

        const existing = scene.maps.find(
            (m) => mapKeyOf(m) === mapId || m.name === mapId
        );
        if (existing) {
            const key = mapKeyOf(existing);
            const updatedScene = {
                ...scene,
                activeMapId: key,
            };
            setScene(updatedScene);
            websocketService.sendSceneUpdate(updatedScene);
            return;
        }

        // Treat as mapKey or bare name from library
        const slash = mapId.lastIndexOf('/');
        if (slash > 0) {
            await addMapsToScene([
                { folder: mapId.slice(0, slash), name: mapId.slice(slash + 1) },
            ]);
        } else {
            await addMapsToScene([{ name: mapId, folder: null }]);
        }
    };

    const handleUpload = async (results: MapUploadCompleteResult[]) => {
        if (results.length === 0) return;
        await addMapsToScene(
            results.map((r) => ({
                name: r.filename,
                folder: r.folder ?? null,
            }))
        );
    };

    const buildScenePayload = (
        overrides: Partial<SceneType> = {}
    ): SceneType => ({
        ...scene,
        ...overrides,
        gridSettings: overrides.gridSettings || scene.gridSettings || {
            showGrid: true,
            gridSize: 50,
        },
        initiativeOrder: overrides.initiativeOrder ?? scene.initiativeOrder ?? [],
        encounterHistory: overrides.encounterHistory ?? scene.encounterHistory ?? [],
        showCurrentPlayer: overrides.showCurrentPlayer ?? scene.showCurrentPlayer ?? true,
        aoeMarkers: overrides.aoeMarkers ?? scene.aoeMarkers ?? [],
        fogOfWar: overrides.fogOfWar ?? scene.fogOfWar ?? [],
        images: overrides.images ?? scene.images ?? [],
        tableDisplay: overrides.tableDisplay ?? scene.tableDisplay,
    });

    const handleSaveScene = async (
        name: string,
        isSaveAs: boolean = false,
        folder?: string | null
    ) => {
        if (!isSaveAs && (!scene.id || scene.id === 'default')) {
            setIsSaveSceneOpen(true);
            return;
        }

        try {
            const sceneToSave = buildScenePayload(
                isSaveAs
                    ? {
                          name,
                          folder: folder || undefined,
                      }
                    : { name: scene.name }
            );

            const API_BASE_URL = getApiUrl();
            const endpoint = isSaveAs
                ? `${API_BASE_URL}/scenes/save`
                : `${API_BASE_URL}/scenes/${scene.id}`;
            const method = isSaveAs ? 'POST' : 'PUT';

            const response = await fetch(endpoint, {
                method,
                headers: {
                    'Content-Type': 'application/json',
                    ...authService.getAuthHeader(),
                },
                body: JSON.stringify(sceneToSave),
            });

            if (response.status === 404 && !isSaveAs) {
                setIsSaveSceneOpen(true);
                toast({
                    title: 'Scene not in library',
                    description: 'Choose a name to save this scene as a new library entry.',
                    duration: 4000,
                });
                return;
            }

            if (!response.ok) {
                throw new Error('Failed to save scene');
            }

            let savedScene = sceneToSave;
            if (isSaveAs) {
                const result = await response.json();
                savedScene = {
                    ...sceneToSave,
                    id: result.id || sceneToSave.id,
                    name: result.name || sceneToSave.name,
                };
            }

            setScene(savedScene);
            toast({
                title: 'Scene Saved',
                description: isSaveAs
                    ? `Saved "${savedScene.name}" to the library`
                    : `Updated "${savedScene.name}"`,
                duration: 3000,
            });
            setIsSaveSceneOpen(false);
        } catch (error) {
            console.error('Error saving scene:', error);
            toast({
                title: 'Error',
                description: 'Failed to save scene. Please try again.',
                variant: 'destructive',
                duration: 3000,
            });
        }
    };

    const handleSceneLoad = async (loadedScene: SceneType) => {
        try {
            const API_BASE_URL = getApiUrl();
            const response = await fetch(`${API_BASE_URL}/scenes/load/${loadedScene.id}`, {
                method: 'GET',
                headers: {
                    ...authService.getAuthHeader(),
                },
            });

            if (!response.ok) {
                throw new Error('Failed to load scene');
            }

            const sceneData = await response.json();
            const sceneWithDefaults = buildScenePayload({
                ...sceneData,
                gridSettings: sceneData.gridSettings || {
                    showGrid: true,
                    gridSize: 50,
                },
                initiativeOrder: sceneData.initiativeOrder || [],
                encounterHistory: sceneData.encounterHistory || [],
                showCurrentPlayer: sceneData.showCurrentPlayer ?? true,
                aoeMarkers: sceneData.aoeMarkers || [],
                fogOfWar: sceneData.fogOfWar || [],
                images: sceneData.images || [],
                sortOrder: sceneData.sortOrder,
                folder: sceneData.folder,
            });
            setScene(sceneWithDefaults);
            websocketService.sendSceneUpdate(sceneWithDefaults);
            toast({
                title: 'Scene Loaded',
                description: `"${sceneWithDefaults.name}" loaded`,
                duration: 3000,
            });
            setIsSceneManagementOpen(false);
        } catch (error) {
            console.error('Error loading scene:', error);
            toast({
                title: 'Error',
                description: 'Failed to load scene. Please try again.',
                variant: 'destructive',
                duration: 3000,
            });
        }
    };

    const handleGridToggle = () => {
        const updatedScene = {
            ...scene,
            gridSettings: {
                ...scene.gridSettings,
                showGrid: !scene.gridSettings.showGrid
            }
        };
        setScene(updatedScene);
        websocketService.sendSceneUpdate(updatedScene);
    };

    const handleUpdateCompass = (compass: NonNullable<SceneType['compass']>) => {
        applyScenePatch((prev) => ({ ...prev, compass }));
    };

    const handleUpdateGridSettings = (newGridSettings: any) => {
        const mergedGridSettings = { ...scene.gridSettings, ...newGridSettings };
        const wasSnap = scene.gridSettings.aoeSnapToGrid !== false;
        const willSnap = mergedGridSettings.aoeSnapToGrid !== false;

        // Check if useFixedGrid is being enabled
        const isEnablingFixedGrid = !scene.gridSettings.useFixedGrid && newGridSettings.useFixedGrid;
        // Check if grid size is being changed
        const isChangingGridSize = scene.gridSettings.gridSize !== newGridSettings.gridSize;

        // If enabling fixed grid, convert all positions to grid coordinates
        if (isEnablingFixedGrid) {
            // Calculate pixel-to-grid conversion factors
            const gridCellsX = newGridSettings.gridCellsX || scene.gridSettings.gridCellsX || 25;
            const gridCellsY = newGridSettings.gridCellsY || scene.gridSettings.gridCellsY || 13;
            const cellWidth = window.innerWidth / gridCellsX;
            const cellHeight = window.innerHeight / gridCellsY;

            // Convert all maps to use grid coordinates
            const updatedMaps = scene.maps.map(map => {
                // Only convert maps not already using grid coordinates
                if (!map.data.useGridCoordinates) {
                    const pixelPos = map.data.position;
                    const gridPos = {
                        x: pixelPos.x / cellWidth,
                        y: pixelPos.y / cellHeight
                    };

                    return {
                        ...map,
                        data: {
                            ...map.data,
                            position: gridPos,
                            useGridCoordinates: true,
                            useGridScaling: true // Enable grid scaling for better consistency
                        }
                    };
                }
                // Enable grid scaling for all maps when switching to fixed grid
                return {
                    ...map,
                    data: {
                        ...map.data,
                        useGridScaling: true
                    }
                };
            });

            // Convert all AoE markers to use grid coordinates
            let updatedMarkers = scene.aoeMarkers ? scene.aoeMarkers.map(marker => {
                // Only convert markers not already using grid coordinates
                if (!marker.useGridCoordinates) {
                    const pixelPos = marker.position;
                    const gridPos = {
                        x: pixelPos.x / cellWidth,
                        y: pixelPos.y / cellHeight
                    };

                    return {
                        ...marker,
                        position: gridPos,
                        useGridCoordinates: true
                    };
                }
                return marker;
            }) : [];

            if (!willSnap) {
                const gridCellsX =
                    newGridSettings.gridCellsX || scene.gridSettings.gridCellsX || 25;
                const gridCellsY =
                    newGridSettings.gridCellsY || scene.gridSettings.gridCellsY || 13;
                updatedMarkers = updatedMarkers.map((m) => ({
                    ...m,
                    position: {
                        x: (m.position.x + 0.5) / gridCellsX,
                        y: (m.position.y + 0.5) / gridCellsY,
                    },
                    useGridCoordinates: false,
                }));
            }

            // Update the scene with converted coordinates and new grid settings
            let updatedScene = {
                ...scene,
                gridSettings: mergedGridSettings,
                maps: updatedMaps,
                aoeMarkers: updatedMarkers
            };

            if (wasSnap !== willSnap) {
                updatedScene = {
                    ...updatedScene,
                    aoeMarkers: adaptAoEMarkersSnap(
                        updatedScene.aoeMarkers,
                        willSnap,
                        mergedGridSettings.gridCellsX || 25,
                        mergedGridSettings.gridCellsY || 13
                    ),
                };
            }

            setScene(updatedScene);
            websocketService.sendSceneUpdate(updatedScene);

            toast({
                title: "Grid System Updated",
                description: "All objects converted to grid coordinates for consistent scaling",
                duration: 3000,
            });
        }
        // If just changing grid size, ensure maps use grid scaling
        else if (isChangingGridSize) {
            // Enable grid scaling for all maps when changing grid size
            const updatedMaps = scene.maps.map(map => ({
                ...map,
                data: {
                    ...map.data,
                    useGridScaling: true // Enable grid scaling for better consistency
                }
            }));

            let updatedScene: SceneType = {
                ...scene,
                gridSettings: mergedGridSettings,
                maps: updatedMaps
            };

            if (wasSnap !== willSnap) {
                updatedScene = {
                    ...updatedScene,
                    aoeMarkers: adaptAoEMarkersSnap(
                        updatedScene.aoeMarkers,
                        willSnap,
                        mergedGridSettings.gridCellsX || 25,
                        mergedGridSettings.gridCellsY || 13
                    ),
                };
            }

            setScene(updatedScene);
            websocketService.sendSceneUpdate(updatedScene);

            toast({
                title: "Grid Size Updated",
                description: "Maps will scale with the grid for consistency",
                duration: 3000,
            });
        }
        else {
            let updatedScene: SceneType = {
                ...scene,
                gridSettings: mergedGridSettings
            };

            if (wasSnap !== willSnap) {
                updatedScene = {
                    ...updatedScene,
                    aoeMarkers: adaptAoEMarkersSnap(
                        updatedScene.aoeMarkers,
                        willSnap,
                        mergedGridSettings.gridCellsX || 25,
                        mergedGridSettings.gridCellsY || 13
                    ),
                };
            }

            setScene(updatedScene);
            websocketService.sendSceneUpdate(updatedScene);
        }
    };

    const handleMapVisibilityToggle = (mapId: string) => {
        const updatedScene = {
            ...scene,
            maps: scene.maps.map((m) =>
                mapKeyOf(m) === mapId
                    ? { ...m, data: { ...m.data, isHidden: !m.data.isHidden } }
                    : m
            ),
        };
        setScene(updatedScene);
        websocketService.sendSceneUpdate(updatedScene);
    };

    const handleMapsReorder = (newMaps: MapData[]) => {
        const updatedScene = {
            ...scene,
            maps: newMaps
        };
        setScene(updatedScene);
        websocketService.sendSceneUpdate(updatedScene);
    };

    const handleDeleteMap = (mapId: string) => {
        const target = scene.maps.find(
            (m) => mapKeyOf(m) === mapId || m.name === mapId
        );
        const removeFromScene = () => {
            const removeKeys = collectSubtreeKeys(mapId, scene.maps);
            const updatedScene = {
                ...scene,
                maps: scene.maps.filter((m) => !removeKeys.has(mapKeyOf(m))),
                activeMapId:
                    scene.activeMapId && removeKeys.has(scene.activeMapId)
                        ? null
                        : scene.activeMapId,
            };
            setScene(updatedScene);
            websocketService.sendSceneUpdate(updatedScene);
        };

        // AI children: permanently delete overlay files so re-attach cannot revive them.
        if (target && isAiLayerMap(target)) {
            void deleteAiLayerFile(target.name, target.folder ?? null)
                .then(removeFromScene)
                .catch((err) => {
                    console.error('Failed to delete AI layer', err);
                    toast({
                        title: 'Error',
                        description: 'Failed to delete AI layer. Please try again.',
                        variant: 'destructive',
                    });
                });
            return;
        }

        // Root maps: scene detach only — library files stay so re-add restores layers.
        removeFromScene();
    };

    const handleEncounterUpdate = (update: {
        entries?: InitiativeEntry[];
        encounterHistory?: EncounterHistoryEntry[];
    }) => {
        const updatedScene = {
            ...scene,
            ...(update.entries !== undefined && { initiativeOrder: update.entries }),
            ...(update.encounterHistory !== undefined && { encounterHistory: update.encounterHistory }),
        };
        setScene(updatedScene);
        websocketService.sendSceneUpdate(updatedScene);
    };

    const handleUpdateCombatantEntry = useCallback(
        (updatedEntry: InitiativeEntry, options?: LiveSyncOptions) => {
            applyScenePatch(
                (prev) => ({
                    ...prev,
                    initiativeOrder: prev.initiativeOrder.map((e) =>
                        e.id === updatedEntry.id ? updatedEntry : e,
                    ),
                }),
                options,
            );
        },
        [applyScenePatch],
    );

    const appendMovementStop = useCallback(
        (position: MapPosition) => {
            if (!currentTurnEntryId) {
                return;
            }
            applyScenePatch((prev) => {
                const entry = prev.initiativeOrder.find(
                    (e) => e.id === currentTurnEntryId
                );
                if (!entry) {
                    return prev;
                }
                const pathPrev =
                    entry.turnMovementPath ??
                    (entry.mapPosition ? [entry.mapPosition] : []);
                if (pathPrev.length === 0) {
                    return {
                        ...prev,
                        initiativeOrder: prev.initiativeOrder.map((e) =>
                            e.id === currentTurnEntryId
                                ? {
                                      ...e,
                                      turnMovementPath: [structuredClone(position)],
                                  }
                                : e
                        ),
                    };
                }
                const last = pathPrev[pathPrev.length - 1];
                if (mapPositionsEqual(last, position)) {
                    return prev;
                }
                return {
                    ...prev,
                    initiativeOrder: prev.initiativeOrder.map((e) =>
                        e.id === currentTurnEntryId
                            ? {
                                  ...e,
                                  turnMovementPath: [
                                      ...pathPrev,
                                      structuredClone(position),
                                  ],
                              }
                            : e
                    ),
                };
            });
        },
        [currentTurnEntryId, applyScenePatch],
    );

    const resetMovementPath = useCallback(() => {
        if (!currentTurnEntryId) {
            return;
        }
        applyScenePatch((prev) => {
            const entry = prev.initiativeOrder.find(
                (e) => e.id === currentTurnEntryId
            );
            if (!entry?.turnMovementPath?.length) {
                return prev;
            }
            return {
                ...prev,
                initiativeOrder: prev.initiativeOrder.map((e) =>
                    e.id === currentTurnEntryId
                        ? {
                              ...e,
                              turnMovementPath: [
                                  structuredClone(entry.turnMovementPath![0]),
                              ],
                          }
                        : e
                ),
            };
        });
    }, [currentTurnEntryId, applyScenePatch]);

    useEffect(() => {
        if (!currentTurnEntryId) {
            return;
        }
        // eslint-disable-next-line react-hooks/set-state-in-effect -- seeds the turn movement path and broadcasts via websocket; must run as an effect
        applyScenePatch((prev) => {
            const entry = prev.initiativeOrder.find(
                (e) => e.id === currentTurnEntryId
            );
            if (!entry?.mapPosition || entry.turnMovementPath?.length) {
                return prev;
            }
            return {
                ...prev,
                initiativeOrder: prev.initiativeOrder.map((e) =>
                    e.id === currentTurnEntryId
                        ? {
                              ...e,
                              turnMovementPath: [structuredClone(entry.mapPosition!)],
                          }
                        : e
                ),
            };
        });
    }, [currentTurnEntryId, applyScenePatch]);

    const handleStartPlaceEntry = (id: string) => {
        const entry = scene.initiativeOrder.find((e) => e.id === id);
        if (!entry) return;
        setPlacingEntryId(id);
        toast({
            title: 'Place token',
            description: `Click the map to place ${entry.name}`,
        });
    };

    const handleClearEntryPosition = (id: string) => {
        const entries = scene.initiativeOrder.map((e) =>
            e.id === id ? { ...e, mapPosition: undefined } : e
        );
        handleEncounterUpdate({ entries });
        if (placingEntryId === id) {
            setPlacingEntryId(null);
        }
    };

    const handleLocateEntry = useCallback(
        (entryId: string) => {
            const entry = scene.initiativeOrder.find((e) => e.id === entryId);
            if (!entry?.mapPosition || entry.isKilled) return;

            locatePulseIdRef.current += 1;
            setLocatePulse({ entryId, pulseId: locatePulseIdRef.current });

            toast({
                title: 'Located',
                description: entry.name,
                duration: 2000,
            });
        },
        [scene.initiativeOrder, toast]
    );

    const handlePlayAreaClick = (e: React.MouseEvent) => {
        if (isToolCaptureMode) return;
        if (!isAdmin || !placingEntryId) return;
        if ((e.target as HTMLElement).closest('[data-gameboard-ui]')) return;

        const containerRect = getPlayAreaRect(playAreaRef.current);
        const containerRelativeX = e.clientX - containerRect.left;
        const containerRelativeY = e.clientY - containerRect.top;
        const gridCellsX = scene.gridSettings.gridCellsX ?? 25;
        const gridCellsY = scene.gridSettings.gridCellsY ?? 13;
        const placingEntry = scene.initiativeOrder.find((e) => e.id === placingEntryId);
        if (!placingEntry) return;
        const footprint = normalizeTokenFootprint(
            placingEntry,
            scene.gridSettings.defaultTokenFootprint ?? DEFAULT_TOKEN_FOOTPRINT
        );

        const tokenSnapToGrid = scene.gridSettings.tokenSnapToGrid !== false;
        const { mapPosition } = pointerToTokenPosition(
            containerRelativeX,
            containerRelativeY,
            footprint,
            containerRect,
            gridCellsX,
            gridCellsY,
            tokenSnapToGrid
        );

        const entries = scene.initiativeOrder.map((entry) =>
            entry.id === placingEntryId
                ? { ...entry, mapPosition }
                : entry
        );
        const placed = entries.find((en) => en.id === placingEntryId);
        handleEncounterUpdate({ entries });
        setPlacingEntryId(null);
        toast({
            title: 'Token placed',
            description: placed?.name,
        });
    };

    const placedCombatants = scene.initiativeOrder.filter(
        (e) => e.mapPosition && !e.isKilled
    );

    const handleToggleCurrentPlayer = () => {
        const updatedScene = {
            ...scene,
            showCurrentPlayer: !scene.showCurrentPlayer
        };
        setScene(updatedScene);
        websocketService.sendSceneUpdate(updatedScene);
    };

    const handleMapRefresh = async () => {
        try {
            // Fetch all available maps
            const API_BASE_URL = getApiUrl();
            const response = await fetch(`${API_BASE_URL}/maps/list`, {
                headers: { ...authService.getAuthHeader() },
            });
            if (!response.ok) throw new Error('Failed to load maps');

            const data = await response.json();
            const availableMaps = data.maps || [];

            // Prefer exact folder+name match; fall back to unique name match for legacy refs
            const updatedMaps = scene.maps.map((currentMap) => {
                const exact = availableMaps.find((m: MapIdentity) =>
                    sameMap(m, currentMap)
                );
                if (exact) {
                    return { ...currentMap, folder: exact.folder ?? undefined };
                }
                const byName = availableMaps.filter(
                    (m: MapIdentity) => m.name === currentMap.name
                );
                if (byName.length === 1) {
                    return { ...currentMap, folder: byName[0].folder ?? undefined };
                }
                return currentMap;
            });

            const finalMaps = updatedMaps.filter((map) =>
                availableMaps.some(
                    (m: MapIdentity) =>
                        sameMap(m, map) ||
                        (m.name === map.name &&
                            availableMaps.filter((x: MapIdentity) => x.name === map.name)
                                .length === 1)
                )
            );

            const updatedScene = {
                ...scene,
                maps: finalMaps,
                activeMapId: normalizeActiveMapId(scene.activeMapId, finalMaps),
            };

            setScene(updatedScene);
            websocketService.sendSceneUpdate(updatedScene);

            toast({
                title: "Maps Refreshed",
                description: "Map list has been updated",
                duration: 3000,
            });
        } catch (error) {
            console.error('Error refreshing maps:', error);
            toast({
                title: "Error",
                description: "Failed to refresh maps. Please try again.",
                variant: "destructive",
                duration: 3000,
            });
        }
    };

    // Handle map renaming and reference updates (oldKey/newKey are mapKey strings)
    const handleMapRename = async (oldKey: string, newKey: string) => {
        console.log(`Handling map rename from "${oldKey}" to "${newKey}" in scene component`);

        if (scene.maps.some((m) => mapKeyOf(m) === oldKey || m.name === oldKey)) {
            try {
                const updatedMaps = scene.maps.map((map) => {
                    if (mapKeyOf(map) === oldKey || map.name === oldKey) {
                        const slash = newKey.lastIndexOf('/');
                        if (slash > 0) {
                            return {
                                ...map,
                                folder: newKey.slice(0, slash),
                                name: newKey.slice(slash + 1),
                            };
                        }
                        return { ...map, folder: undefined, name: newKey };
                    }
                    return map;
                });

                const updatedActiveMapId =
                    scene.activeMapId === oldKey || scene.activeMapId === oldKey.split('/').pop()
                        ? newKey
                        : normalizeActiveMapId(scene.activeMapId, updatedMaps);

                const updatedScene = {
                    ...scene,
                    maps: updatedMaps,
                    activeMapId: updatedActiveMapId,
                    _lastUpdated: Date.now(),
                };

                setScene(updatedScene);
                await new Promise((resolve) => setTimeout(resolve, 50));
                websocketService.sendSceneUpdate(updatedScene);

                const pendingRename = { oldName: oldKey, newName: newKey, timestamp: Date.now() };
                console.log(`Setting pending rename operation:`, pendingRename);

                setTimeout(() => {
                    const currentMaps = scene.maps || [];
                    const hasUpdatedMap = currentMaps.some((m) => mapKeyOf(m) === newKey);
                    const stillHasOldMap = currentMaps.some((m) => mapKeyOf(m) === oldKey);

                    if (!hasUpdatedMap && stillHasOldMap) {
                        console.log('Re-applying map rename - scene has reverted to old state');
                        setScene(updatedScene);
                        websocketService.sendSceneUpdate(updatedScene);
                    }
                }, 500);

                toast({
                    title: 'Map References Updated',
                    description: `Updated references to map "${newKey.split('/').pop()}" in the current scene`,
                    duration: 3000,
                });
            } catch (error) {
                console.error("Error updating map references:", error);
                toast({
                    title: "Error",
                    description: "Failed to update map references in the current scene",
                    variant: "destructive",
                    duration: 3000,
                });
            }
        } else {
            console.log(`Map "${oldKey}" not found in current scene - no updates needed`);
        }
    };

    // Handler for adding a new AoE marker
    const handleAddAoEMarker = (markerData: Omit<AoEMarkerType, 'id' | 'position'>) => {
        // Determine grid dimensions and calculate center cell
        const gridCellsX = scene.gridSettings.gridCellsX || 18;
        const gridCellsY = scene.gridSettings.gridCellsY || 32;

        // Calculate center position in grid cells
        // The gridCoordsToPixel function will add the 0.5 offset to center in cells
        const centerGridX = Math.floor(gridCellsX / 2);
        const centerGridY = Math.floor(gridCellsY / 2);

        const aoeSnapToGrid = scene.gridSettings.aoeSnapToGrid !== false;

        const newMarker: AoEMarkerType = {
            ...markerData,
            id: Date.now().toString(),
            position: aoeSnapToGrid
                ? { x: centerGridX, y: centerGridY }
                : { x: 0.5, y: 0.5 },
            useGridCoordinates: aoeSnapToGrid,
            ...(scene.gridSettings.aoeStagedReveal === true ? { revealed: false } : {}),
        };

        const updatedScene = {
            ...scene,
            aoeMarkers: [...(scene.aoeMarkers || []), newMarker]
        };

        setScene(updatedScene);
        websocketService.sendSceneUpdate(updatedScene);

        toast({
            title: "Marker Added",
            description: `Added ${markerData.shape} marker`,
            duration: 3000,
        });
    };

    const handleUpdateAoEMarker = useCallback(
        (updatedMarker: AoEMarkerType, options?: LiveSyncOptions) => {
            applyScenePatch(
                (prev) => {
                    if (!prev.aoeMarkers) return prev;
                    return {
                        ...prev,
                        aoeMarkers: prev.aoeMarkers.map((marker) =>
                            marker.id === updatedMarker.id ? updatedMarker : marker,
                        ),
                    };
                },
                options,
            );
        },
        [applyScenePatch],
    );

    const handleDeleteAoEMarker = useCallback((markerId: string) => {
        setScene((prev) => {
            if (!prev.aoeMarkers) return prev;
            const next = {
                ...prev,
                aoeMarkers: prev.aoeMarkers.filter((marker) => marker.id !== markerId),
            };
            websocketService.sendSceneUpdate(next);
            return next;
        });
        toast({
            title: "Marker Deleted",
            description: "AoE marker removed",
            duration: 3000,
        });
    }, [toast]);

    const handleTriggerAoEMarker = useCallback((markerId: string) => {
        const marker = scene.aoeMarkers?.find((m) => m.id === markerId);
        if (!marker || marker.revealed !== false) return;

        applyScenePatch((prev) => {
            if (!prev.aoeMarkers) return prev;
            return {
                ...prev,
                aoeMarkers: prev.aoeMarkers.map((m) =>
                    m.id === markerId ? { ...m, revealed: true } : m,
                ),
            };
        });
        toast({
            title: "Marker Triggered",
            description: marker.label || `${marker.shape} marker revealed to viewers`,
            duration: 2000,
        });
    }, [applyScenePatch, scene.aoeMarkers, toast]);

    const handleResetAoEMarker = useCallback((markerId: string) => {
        const marker = scene.aoeMarkers?.find((m) => m.id === markerId);
        if (!marker || marker.revealed !== true) return;

        applyScenePatch((prev) => {
            if (!prev.aoeMarkers) return prev;
            return {
                ...prev,
                aoeMarkers: prev.aoeMarkers.map((m) =>
                    m.id === markerId ? { ...m, revealed: false } : m,
                ),
            };
        });
        toast({
            title: "Marker Reset",
            description: marker.label || `${marker.shape} marker hidden from viewers`,
            duration: 2000,
        });
    }, [applyScenePatch, scene.aoeMarkers, toast]);

    const handleUpdateFogOfWar = useCallback(
        (updatedFogOfWar: FogOfWarType, options?: LiveSyncOptions) => {
            applyScenePatch(
                (prev) => {
                    if (!prev.fogOfWar) return prev;
                    return {
                        ...prev,
                        fogOfWar: prev.fogOfWar.map((fog) =>
                            fog.id === updatedFogOfWar.id ? updatedFogOfWar : fog,
                        ),
                    };
                },
                options,
            );
        },
        [applyScenePatch],
    );

    const handleDeleteFogOfWar = useCallback((fogOfWarId: string) => {
        setScene((prev) => {
            if (!prev.fogOfWar) return prev;
            const next = {
                ...prev,
                fogOfWar: prev.fogOfWar.filter((fog) => fog.id !== fogOfWarId),
            };
            websocketService.sendSceneUpdate(next);
            return next;
        });
        toast({
            title: "Fog of War Deleted",
            description: "Fog area removed",
            duration: 3000,
        });
    }, [toast]);

    // Handler for adding a new fog of war
    const handleAddFogOfWar = (fogOfWarData: Omit<FogOfWarType, 'id'>) => {
        const newFogOfWar: FogOfWarType = {
            ...fogOfWarData,
            id: Date.now().toString()
        };

        const updatedScene = {
            ...scene,
            fogOfWar: [...(scene.fogOfWar || []), newFogOfWar]
        };

        setScene(updatedScene);
        websocketService.sendSceneUpdate(updatedScene);

        toast({
            title: "Fog of War Added",
            description: "New fog area created",
            duration: 3000,
        });
    };

    // Handler for moving everything on the grid

    const handleMoveEverything = (dx: number, dy: number) => {
        const updatedScene = {
            ...scene,
            maps: scene.maps.map(map => ({
                ...map,
                data: {
                    ...map.data,
                    position: {
                        x: map.data.position.x + dx,
                        y: map.data.position.y + dy
                    }
                }
            })),
            aoeMarkers: scene.aoeMarkers?.map(marker => ({
                ...marker,
                position: {
                    x: marker.position.x + dx,
                    y: marker.position.y + dy
                }
            })),
            fogOfWar: scene.fogOfWar?.map(fog => ({
                ...fog,
                points: fog.points.map(point => ({
                    x: point.x + dx,
                    y: point.y + dy
                }))
            })),
            initiativeOrder: scene.initiativeOrder.map((entry) => {
                if (!entry.mapPosition) {
                    return entry;
                }
                const shiftedPosition = {
                    ...entry.mapPosition,
                    x: entry.mapPosition.x + dx,
                    y: entry.mapPosition.y + dy,
                };
                return {
                    ...entry,
                    mapPosition: shiftedPosition,
                    ...(entry.turnMovementPath?.length
                        ? {
                              turnMovementPath: entry.turnMovementPath.map((point) => ({
                                  ...point,
                                  x: point.x + dx,
                                  y: point.y + dy,
                              })),
                          }
                        : {}),
                };
            }),
        };
        setScene(updatedScene);
        websocketService.sendSceneUpdate(updatedScene);

        // Show toast notification
        const direction = dx > 0 ? 'right' : dx < 0 ? 'left' : dy > 0 ? 'down' : 'up';
        const amount = Math.abs(dx || dy);
        toast({
            title: "Everything Moved",
            description: `All elements moved ${amount} grid cell${amount > 1 ? 's' : ''} ${direction}`,
            duration: 3000,
        });
    };

    const handleToggleViewerBlank = () => {
        const newBlankState = !isViewerBlanked;
        setIsViewerBlanked(newBlankState); // Only for tracking state in admin UI

        console.log(`Admin ${newBlankState ? 'blanking' : 'unblanking'} viewer`);

        // Send websocket command to blank/unblank viewers
        const message = {
            type: newBlankState ? 'blank_viewer' : 'unblank_viewer',
            isBlank: newBlankState
        };

        websocketService.send(message);

        toast({
            title: newBlankState ? "Viewer Blanked" : "Viewer Unblanked",
            description: newBlankState ? "Viewer screens are now blank" : "Viewer screens are now visible",
            duration: 3000,
        });
    };

    const handleToggleViewerRotate = () => {
        const newRotateState = !isViewerRotated;
        setIsViewerRotated(newRotateState); // Only for tracking state in admin UI

        console.log(`Admin ${newRotateState ? 'rotating' : 'unrotating'} viewer`);

        // Send websocket command to rotate/unrotate viewers
        const message = {
            type: newRotateState ? 'rotate_viewer' : 'unrotate_viewer',
            isRotated: newRotateState
        };

        websocketService.send(message);

        toast({
            title: newRotateState ? "Viewer Rotated" : "Viewer Unrotated",
            description: newRotateState ? "Entire viewer viewport is now rotated 180°" : "Viewer viewport is now upright",
            duration: 3000,
        });
    };

    const handleToggleScreenShare = async () => {
        if (isScreenSharing) {
            stopSharing();
            toast({
                title: 'Screen sharing stopped',
                description: 'Viewers will return to the map',
                duration: 3000,
            });
            return;
        }

        try {
            const { audioAvailable } = await startSharing();
            toast({
                title: 'Screen sharing started',
                description: audioAvailable
                    ? 'Viewers can see and hear your shared screen'
                    : 'Viewers can see your screen (audio unavailable on this system)',
                duration: 4000,
            });
        } catch (error) {
            const name = error instanceof DOMException ? error.name : '';
            if (name === 'NotAllowedError' || name === 'AbortError') {
                toast({
                    title: 'Screen share cancelled',
                    description: 'Permission denied or picker closed',
                    variant: 'destructive',
                    duration: 4000,
                });
                return;
            }
            toast({
                title: 'Screen share failed',
                description:
                    error instanceof Error
                        ? error.message
                        : 'Could not start screen sharing (HTTPS or localhost required)',
                variant: 'destructive',
                duration: 5000,
            });
        }
    };

    return (
        <div className="dark flex h-dvh w-dvw overflow-hidden bg-gameboard">
            {/* Main Content */}
            <div
                ref={playAreaRef}
                className={cn(
                    'flex-1 relative w-full h-full overflow-hidden',
                    (placingEntryId && isAdmin || isToolCaptureMode) && 'cursor-crosshair'
                )}
                style={{ height: '100%', width: '100%', margin: 0, padding: 0 }}
                onClick={handlePlayAreaClick}
            >
                {(!scene.maps || scene.maps.length === 0) && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center">
                        <div className="glass-panel flex max-w-sm flex-col items-center gap-4 rounded-xl p-6">
                            <div className="rounded-lg bg-muted/50 p-3">
                                <ImageIcon className="h-8 w-8 text-muted-foreground" />
                            </div>
                            <div>
                                <h3 className="text-sm font-medium text-foreground">
                                    Welcome to SpellTable
                                </h3>
                                <p className="mt-1 text-sm text-muted-foreground">
                                    Upload your first map to get started
                                </p>
                            </div>
                            <Button
                                variant="default"
                                className="gap-2"
                                onClick={() => setIsUploadOpen(true)}
                            >
                                <Upload className="h-4 w-4" />
                                Upload Maps
                            </Button>
                        </div>
                    </div>
                )}
                {/* Maps Container - Allow individual map z-indices based on their order */}
                <div className={cn('absolute inset-0', isToolCaptureMode && 'pointer-events-none')}>
                    {scene.maps && (() => {
                        const byKey = mapsByKeyMap(scene.maps);
                        return scene.maps
                        .filter(map => !hideInvisibleMaps || !map.data.isHidden)
                        .map((map, index) => {
                            // Calculate z-index: active map gets highest, others get normal stacking
                            const mapId = mapKeyOf(map);
                            const isActive =
                                mapId === scene.activeMapId ||
                                map.name === scene.activeMapId;
                            const baseZIndex = (scene.maps?.length || 0) - index;
                            const zIndex = isActive ? (scene.maps?.length || 0) + 1 : baseZIndex;
                            const draftForMap =
                                mapAiDraft && mapAiDraft.mapKey === mapId
                                    ? mapAiDraft
                                    : null;
                            const parent =
                                map.parentMapKey
                                    ? byKey.get(map.parentMapKey)
                                    : undefined;
                            const parentWorld =
                                parent
                                    ? resolveWorldTransform(
                                          parent,
                                          byKey,
                                          scene.gridSettings,
                                          displayScale
                                      )
                                    : null;

                            return (
                                <Map
                                    key={`${mapId}:${mapArtRevision}`}
                                    map={map}
                                    isActive={isActive}
                                    onUpdate={handleMapUpdate}
                                    isViewerMode={isViewerMode}
                                    zIndex={zIndex}
                                    scale={displayScale}
                                    gridSettings={scene.gridSettings}
                                    onOpenAoEPalette={handleOpenAoEPalette}
                                    aiDraftUrl={
                                        draftForMap
                                            ? draftPreviewUrl(draftForMap.draftId)
                                            : null
                                    }
                                    showAiDraft={Boolean(draftForMap && showAiDraft)}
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

                {/* AoE Markers - Ensure they're above maps but below tokens */}
                <div
                    className={cn(
                        'absolute inset-0 pointer-events-none',
                        isToolCaptureMode
                            ? '[&>*]:pointer-events-none'
                            : '[&>*]:pointer-events-auto'
                    )}
                    style={{ zIndex: playAreaLayerZIndex(scene.maps?.length ?? 0, 'aoe') }}
                >
                    {scene.aoeMarkers && scene.aoeMarkers.map((marker) => (
                        <AoEMarker
                            key={marker.id}
                            marker={marker}
                            gridSize={scene.gridSettings.gridSize}
                            isActive={true}
                            isAdmin={isAdmin}
                            onUpdate={handleUpdateAoEMarker}
                            onDelete={handleDeleteAoEMarker}
                            onTrigger={handleTriggerAoEMarker}
                            onReset={handleResetAoEMarker}
                            scale={displayScale}
                            gridSettings={scene.gridSettings}
                            isHighlighted={marker.id === highlightedMarkerId}
                            containerRef={playAreaRef}
                        />
                    ))}
                </div>

                {/* Fog of War - Above AoE markers but below tokens */}
                <div
                    className={cn(
                        'absolute inset-0 pointer-events-none',
                        isToolCaptureMode
                            ? '[&>*]:pointer-events-none'
                            : '[&>*]:pointer-events-auto'
                    )}
                    style={{ zIndex: playAreaLayerZIndex(scene.maps?.length ?? 0, 'fog') }}
                >
                    {scene.fogOfWar && scene.fogOfWar.map((fog) => (
                        <FogOfWar
                            key={fog.id}
                            fogOfWar={fog}
                            gridSize={scene.gridSettings.gridSize}
                            isActive={true}
                            isAdmin={isAdmin}
                            isViewerMode={isViewerMode}
                            onUpdate={handleUpdateFogOfWar}
                            onDelete={handleDeleteFogOfWar}
                            scale={displayScale}
                            gridSettings={scene.gridSettings}
                            highlighted={fog.id === highlightedFogOfWarId}
                        />
                    ))}
                </div>

                {/* Combatant tokens - above fog/grid so viewers see them */}
                <div
                    className={cn(
                        'absolute inset-0 pointer-events-none',
                        isToolCaptureMode
                            ? '[&>*]:pointer-events-none'
                            : '[&>*]:pointer-events-auto'
                    )}
                    style={{ zIndex: playAreaLayerZIndex(scene.maps?.length ?? 0, 'tokens') }}
                >
                    {placedCombatants.map((entry) => (
                        <CombatantToken
                            key={entry.id}
                            entry={entry}
                            isAdmin={isAdmin}
                            onUpdate={handleUpdateCombatantEntry}
                            containerRef={playAreaRef}
                            gridSettings={scene.gridSettings}
                            defaultTokenFootprint={scene.gridSettings.defaultTokenFootprint}
                            locatePulseId={
                                locatePulse?.entryId === entry.id
                                    ? locatePulse.pulseId
                                    : undefined
                            }
                            movementPath={
                                entry.id === currentTurnEntryId
                                    ? movementPath
                                    : undefined
                            }
                            onMovementStop={
                                entry.id === currentTurnEntryId
                                    ? appendMovementStop
                                    : undefined
                            }
                            onResetMovement={
                                entry.id === currentTurnEntryId
                                    ? resetMovementPath
                                    : undefined
                            }
                            onMovementPreviewChange={
                                entry.id === currentTurnEntryId
                                    ? setMovementPreviewPoint
                                    : undefined
                            }
                        />
                    ))}
                </div>

                {currentTurnEntryId && movementPath.length > 0 && (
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

                {placingEntryId && isAdmin && (
                    <div
                        className="pointer-events-none absolute left-1/2 top-4 z-[1000] -translate-x-1/2 rounded-md border border-primary/50 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary"
                        data-gameboard-ui
                    >
                        Click the map to place{' '}
                        {scene.initiativeOrder.find((e) => e.id === placingEntryId)?.name}
                        <button
                            type="button"
                            className="ml-2 underline pointer-events-auto"
                            onClick={(e) => {
                                e.stopPropagation();
                                setPlacingEntryId(null);
                            }}
                        >
                            Cancel
                        </button>
                    </div>
                )}

                {/* Grid Overlay - above maps/markers, below initiative UI */}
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

                {/* Compass Rose overlay — topmost screen-space chrome */}
                {scene.compass && scene.compass.visible !== false && (
                    <CompassRose
                        corner={scene.compass.corner}
                        rotation={scene.compass.rotation}
                        zIndex={playAreaLayerZIndex(scene.maps?.length ?? 0, 'compass')}
                    />
                )}

                {!isAdmin && scene.showCurrentPlayer && (
                    <InitiativeIndicator
                        initiativeOrder={scene.initiativeOrder}
                        showCurrentPlayer={scene.showCurrentPlayer}
                    />
                )}
            </div>

            {/* Map List Sidebar */}
            {!isViewerMode && showMapList && (
                <div className="!z-[9999]">
                    <MapListSidebar
                        scene={scene}
                        onMapSelect={handleMapSelect}
                        onMapsAdd={handleMapsAdd}
                        onMapVisibilityToggle={handleMapVisibilityToggle}
                        onMapAdd={() => setIsUploadOpen(true)}
                        onMapsReorder={handleMapsReorder}
                        onMapDelete={handleDeleteMap}
                        onClose={() => setShowMapList(false)}
                        onMapRefresh={handleMapRefresh}
                        onMapRename={handleMapRename}
                        hideInvisibleMaps={hideInvisibleMaps}
                        onToggleHideInvisibleMaps={() => setHideInvisibleMaps(!hideInvisibleMaps)}
                        mapsLocked={scene.gridSettings.mapsLocked === true}
                        onToggleMapsLocked={() =>
                            handleUpdateGridSettings({
                                mapsLocked: !(scene.gridSettings.mapsLocked === true),
                            })
                        }
                    />
                </div>
            )}

            {/* GameboardMenu - Only show in normal layout */}
            {!isCleanLayout && (
                <GameboardMenu
                    connectionStatus={connectionStatus}
                    gridSettings={scene.gridSettings}
                    playAreaRef={playAreaRef}
                    mapCount={scene.maps?.length ?? 0}
                    isViewerBlanked={isViewerBlanked}
                    onToggleViewerBlank={handleToggleViewerBlank}
                    isDarkMode={isDarkMode}
                    brightness={brightness}
                    applyNightMode={applyNightMode}
                    onActiveToolChange={setGameboardActiveTool}
                />
            )}

            {/* Viewer Status Indicator - Only show when viewer is blanked */}
            {isViewerBlanked && (
                <div className="glass-panel absolute top-4 right-4 z-[1000] rounded-md border-destructive/50 bg-destructive/10 px-3 py-2">
                    <div className="flex items-center gap-2">
                        <EyeOff className="h-4 w-4 text-destructive" />
                        <span className="text-xs font-medium text-destructive">
                            Viewer Blanked
                        </span>
                    </div>
                </div>
            )}

            {isViewerRotated && (
                <div
                    className={cn(
                        'glass-panel absolute right-4 z-[1000] rounded-md border-primary/50 bg-primary/10 px-3 py-2',
                        isViewerBlanked ? 'top-16' : 'top-4'
                    )}
                >
                    <div className="flex items-center gap-2">
                        <RotateCw className="h-4 w-4 text-primary" />
                        <span className="text-xs font-medium text-primary">
                            Viewport Rotated 180°
                        </span>
                    </div>
                </div>
            )}

            {isScreenSharing && (
                <div
                    className={cn(
                        'glass-panel absolute right-4 z-[1000] rounded-md border-primary/50 bg-primary/10 px-3 py-2',
                        isViewerBlanked && isViewerRotated
                            ? 'top-28'
                            : isViewerBlanked || isViewerRotated
                              ? 'top-16'
                              : 'top-4'
                    )}
                >
                    <div className="flex items-center gap-2">
                        <ScreenShare className="h-4 w-4 text-primary" />
                        <span className="text-xs font-medium text-primary">
                            Sharing screen…
                        </span>
                    </div>
                </div>
            )}

            {/* Initiative Sidebar */}
            {showInitiative && (
                <div className="!z-[9999]">
                    <InitiativeSidebar
                        ref={initiativeSidebarRef}
                        isAdmin={isAdmin}
                        entries={scene.initiativeOrder}
                        encounterHistory={scene.encounterHistory || []}
                        sceneName={scene.name}
                        onEncounterUpdate={handleEncounterUpdate}
                        showCurrentPlayer={scene.showCurrentPlayer}
                        onToggleCurrentPlayer={handleToggleCurrentPlayer}
                        onClose={() => setShowInitiative(false)}
                        showEnemyStatBlock={showEnemyStatBlock}
                        onCloseEnemyStatBlock={() => setShowEnemyStatBlock(false)}
                        placingEntryId={placingEntryId}
                        onStartPlaceEntry={handleStartPlaceEntry}
                        onClearEntryPosition={handleClearEntryPosition}
                        onLocateEntry={handleLocateEntry}
                    />
                </div>
            )}

            {/* Floating Menu Button - Only show in non-viewer mode */}
            {!isViewerMode && (
                <div className="absolute top-4 left-4 z-[1000]">
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="outline"
                                size={isCleanLayout ? 'icon' : 'sm'}
                                className={cn('glass-panel', !isCleanLayout && 'gap-2')}
                            >
                                <Menu className="h-4 w-4" />
                                {!isCleanLayout && <span>Menu</span>}
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent className="glass-panel z-[1001] w-64 border-border/50">

                            {/* Scene Management */}
                            <div className="px-2 py-1">
                                <div className="flex items-center gap-2 px-2 py-1">
                                    <Settings className="h-4 w-4 text-muted-foreground" />
                                    <span className="text-xs font-medium text-foreground">Scene</span>
                                </div>
                                <p
                                    className="px-2 pb-1 text-[11px] text-muted-foreground truncate"
                                    title={
                                        !scene.id || scene.id === 'default'
                                            ? 'Unsaved'
                                            : scene.name
                                    }
                                >
                                    {!scene.id || scene.id === 'default'
                                        ? 'Unsaved'
                                        : scene.name}
                                </p>
                                <div className="space-y-1 mt-1">
                                    <DropdownMenuItem
                                        className="text-xs cursor-pointer"
                                        onClick={() => handleSaveScene(scene.name, false)}
                                    >
                                        <Save className="h-4 w-4 mr-2" />
                                        Save
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        className="text-xs cursor-pointer"
                                        onClick={() => setIsSaveSceneOpen(true)}
                                    >
                                        <Save className="h-4 w-4 mr-2" />
                                        Save As...
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        className="text-xs cursor-pointer"
                                        onClick={() => setIsSceneManagementOpen(true)}
                                    >
                                        <FolderOpen className="h-4 w-4 mr-2" />
                                        Manage Scenes
                                    </DropdownMenuItem>
                                </div>
                            </div>

                            <DropdownMenuSeparator />

                            {/* Players Section */}
                            <div className="px-2 py-1">
                                <div className="flex items-center gap-2 px-2 py-1">
                                    <Users className="h-4 w-4 text-muted-foreground" />
                                    <span className="text-xs font-medium text-foreground">Players</span>
                                </div>
                                <DropdownMenuItem
                                    className="text-xs cursor-pointer"
                                    onClick={() => setIsPresenceDialogOpen(true)}
                                >
                                    <Users className="h-4 w-4 mr-2" />
                                    Connected Players ({connectedClients.length})
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    className="text-xs cursor-pointer"
                                    onClick={() => window.open('/viewer', '_blank')}
                                >
                                    <ExternalLink className="h-4 w-4 mr-2" />
                                    Open Viewer Page
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    className="text-xs cursor-pointer"
                                    onClick={() => window.open('/initiative', '_blank')}
                                >
                                    <ExternalLink className="h-4 w-4 mr-2" />
                                    Open Initiative Page
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    className="text-xs cursor-pointer"
                                    onClick={() => window.open('/table', '_blank')}
                                >
                                    <ExternalLink className="h-4 w-4 mr-2" />
                                    Open Table Hub
                                </DropdownMenuItem>
                                {isAdmin && (
                                    <>
                                        <DropdownMenuItem
                                            className="text-xs cursor-pointer"
                                            onClick={() => setIsTableHandoutOpen(true)}
                                        >
                                            <ImageIcon className="h-4 w-4 mr-2" />
                                            Push Handout to Table
                                        </DropdownMenuItem>
                                        {scene.tableDisplay?.handout && (
                                            <DropdownMenuItem
                                                className="text-xs cursor-pointer"
                                                onClick={() => {
                                                    const updatedScene = {
                                                        ...scene,
                                                        tableDisplay: {
                                                            ...scene.tableDisplay,
                                                            handout: null,
                                                        },
                                                    };
                                                    setScene(updatedScene);
                                                    websocketService.sendSceneUpdate(
                                                        updatedScene
                                                    );
                                                    toast({
                                                        title: 'Handout cleared',
                                                        description:
                                                            'Table hub handout removed',
                                                    });
                                                }}
                                            >
                                                <EyeOff className="h-4 w-4 mr-2" />
                                                Clear Table Handout
                                            </DropdownMenuItem>
                                        )}
                                        <DropdownMenuItem
                                            className="text-xs cursor-pointer"
                                            onClick={() => {
                                                const next = !(
                                                    scene.tableDisplay
                                                        ?.autoShowMonsterArt ?? false
                                                );
                                                const updatedScene = {
                                                    ...scene,
                                                    tableDisplay: {
                                                        ...scene.tableDisplay,
                                                        autoShowMonsterArt: next,
                                                    },
                                                };
                                                setScene(updatedScene);
                                                websocketService.sendSceneUpdate(
                                                    updatedScene
                                                );
                                                toast({
                                                    title: next
                                                        ? 'Auto monster art on'
                                                        : 'Auto monster art off',
                                                    description: next
                                                        ? 'Table hub shows art on enemy turns'
                                                        : 'Table hub will not auto-show monster art',
                                                });
                                            }}
                                        >
                                            <ImageIcon className="h-4 w-4 mr-2" />
                                            {scene.tableDisplay?.autoShowMonsterArt
                                                ? 'Disable Auto Monster Art'
                                                : 'Enable Auto Monster Art'}
                                        </DropdownMenuItem>
                                    </>
                                )}
                                {isAdmin && (
                                    <DropdownMenuItem
                                        className="text-xs cursor-pointer"
                                        onClick={() =>
                                            setShowEnemyStatBlock(!showEnemyStatBlock)
                                        }
                                    >
                                        <Skull className="h-4 w-4 mr-2" />
                                        {showEnemyStatBlock
                                            ? 'Hide Enemy Stat Block'
                                            : 'Show Enemy Stat Block'}
                                    </DropdownMenuItem>
                                )}
                                <DropdownMenuItem
                                    className="text-xs cursor-pointer"
                                    onClick={handleToggleViewerBlank}
                                >
                                    <EyeOff className="h-4 w-4 mr-2" />
                                    {isViewerBlanked ? 'Unblank Viewer' : 'Blank Viewer'}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    className="text-xs cursor-pointer"
                                    onClick={handleToggleViewerRotate}
                                >
                                    <RotateCw className="h-4 w-4 mr-2" />
                                    {isViewerRotated ? 'Unrotate Viewer' : 'Rotate Viewer 180°'}
                                </DropdownMenuItem>
                                {isAdmin && (
                                    <DropdownMenuItem
                                        className="text-xs cursor-pointer"
                                        onClick={() => {
                                            void handleToggleScreenShare();
                                        }}
                                    >
                                        {isScreenSharing ? (
                                            <ScreenShareOff className="h-4 w-4 mr-2" />
                                        ) : (
                                            <ScreenShare className="h-4 w-4 mr-2" />
                                        )}
                                        {isScreenSharing ? 'Stop Sharing' : 'Share Screen'}
                                    </DropdownMenuItem>
                                )}
                            </div>

                            <DropdownMenuSeparator />

                            {/* Grid Settings */}
                            <div className="px-2 py-1">
                                <div className="flex items-center gap-2 px-2 py-1">
                                    <Grid className="h-4 w-4 text-muted-foreground" />
                                    <span className="text-xs font-medium text-foreground">Grid</span>
                                </div>
                                <div className="space-y-1 mt-1">
                                    <DropdownMenuItem
                                        className="text-xs cursor-pointer"
                                        onClick={handleGridToggle}
                                    >
                                        {scene.gridSettings.showGrid ? (
                                            <Eye className="h-4 w-4 mr-2" />
                                        ) : (
                                            <EyeOff className="h-4 w-4 mr-2" />
                                        )}
                                        {scene.gridSettings.showGrid ? 'Hide Grid' : 'Show Grid'}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        className="text-xs cursor-pointer"
                                        onClick={() => setIsGridSettingsOpen(true)}
                                    >
                                        <Settings className="h-4 w-4 mr-2" />
                                        Grid Settings
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        className="text-xs cursor-pointer"
                                        onClick={() => setIsCompassDialogOpen(true)}
                                    >
                                        <Compass className="h-4 w-4 mr-2" />
                                        Compass
                                    </DropdownMenuItem>
                                </div>
                            </div>

                            <DropdownMenuSeparator />

                            {/* User Management - Only show for admin users */}
                            {isUserAdmin && (
                                <div className="px-2 py-1">
                                    <div className="flex items-center gap-2 px-2 py-1">
                                        <Shield className="h-4 w-4 text-muted-foreground" />
                                        <span className="text-xs font-medium text-foreground">Admin</span>
                                    </div>
                                    <div className="space-y-1 mt-1">
                                        <DropdownMenuItem
                                            className="text-xs cursor-pointer"
                                            onClick={() => setIsUserManagementOpen(true)}
                                        >
                                            <UserPlus className="h-4 w-4 mr-2" />
                                            User Management
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                            className="text-xs cursor-pointer"
                                            onClick={() => router.push('/viewer/campaigns')}
                                        >
                                            <BookOpen className="h-4 w-4 mr-2" />
                                            Campaign Diary
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                            className="text-xs cursor-pointer"
                                            onClick={() => setIsMonsterManagementOpen(true)}
                                        >
                                            <Skull className="h-4 w-4 mr-2" />
                                            Monster Management
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                            className="text-xs cursor-pointer"
                                            onClick={() => setIsEncounterGeneratorOpen(true)}
                                        >
                                            <Dices className="h-4 w-4 mr-2" />
                                            Encounter Generator
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                            className="text-xs cursor-pointer"
                                            onClick={logout}
                                        >
                                            <Users className="h-4 w-4 mr-2" />
                                            Logout ({user?.username})
                                        </DropdownMenuItem>
                                    </div>
                                </div>
                            )}

                            <DropdownMenuSeparator />

                            <DropdownMenuItem onClick={() => setIsBackupDialogOpen(true)}>
                                <Database className="mr-2 h-4 w-4" />
                                <span>Backup & Restore</span>
                            </DropdownMenuItem>

                            <DropdownMenuSeparator />

                            {/* Move Everything */}
                            <DropdownMenuItem onClick={() => setIsMoveEverythingOpen(true)}>
                                <Move className="mr-2 h-4 w-4" />
                                <span>Move Everything</span>
                            </DropdownMenuItem>

                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            )}

            <UploadDialog
                isOpen={isUploadOpen}
                onClose={() => setIsUploadOpen(false)}
                onUpload={handleUpload}
            />

            <SaveSceneDialog
                isOpen={isSaveSceneOpen}
                onClose={() => setIsSaveSceneOpen(false)}
                onSave={handleSaveScene}
                currentName={
                    !scene.id || scene.id === 'default' ? '' : scene.name
                }
                currentFolder={scene.folder}
            />

            <SceneOperationStatusDialog
                isOpen={operationStatus !== null}
                onClose={() => setOperationStatus(null)}
                type={operationStatus?.type || 'info'}
                message={operationStatus?.message || ''}
            />

            {/* Scene Management Dialog */}
            <SceneManagement
                isOpen={isSceneManagementOpen}
                onClose={() => setIsSceneManagementOpen(false)}
                onLoad={handleSceneLoad}
                currentScene={scene}
                onCurrentSceneImagesChange={(images) =>
                    setScene((prev) => ({ ...prev, images }))
                }
            />

            {/* Tool dock */}
            {!isViewerMode && (
                <div className="absolute bottom-5 left-1/2 z-[1000] -translate-x-1/2">
                    <GameboardDock
                        items={[
                            {
                                id: 'initiative',
                                label: showInitiative ? 'Hide initiative' : 'Show initiative',
                                icon: <Users className="h-4 w-4" />,
                                active: showInitiative,
                                onClick: () => setShowInitiative(!showInitiative),
                            },
                            ...(isAdmin
                                ? [
                                      {
                                          id: 'enemy-stat-block',
                                          label: showEnemyStatBlock
                                              ? 'Hide enemy stats'
                                              : 'Show enemy stats',
                                          icon: <Skull className="h-4 w-4" />,
                                          active: showEnemyStatBlock,
                                          onClick: () =>
                                              setShowEnemyStatBlock(!showEnemyStatBlock),
                                      },
                                  ]
                                : []),
                            {
                                id: 'maps',
                                label: showMapList ? 'Hide maps' : 'Show maps',
                                icon: <MapIcon className="h-4 w-4" />,
                                active: showMapList,
                                onClick: () => setShowMapList(!showMapList),
                            },
                            {
                                id: 'soundboard',
                                label: isSoundboardOpen ? 'Hide soundboard' : 'Show soundboard',
                                icon: <Music className="h-4 w-4" />,
                                active: isSoundboardOpen,
                                onClick: () => setIsSoundboardOpen(!isSoundboardOpen),
                            },
                            {
                                id: 'aoe',
                                label: isAoEPaletteOpen ? 'Hide AoE palette' : 'Show AoE palette',
                                icon: <Zap className="h-4 w-4" />,
                                active: isAoEPaletteOpen,
                                onClick: () => setIsAoEPaletteOpen(!isAoEPaletteOpen),
                            },
                            {
                                id: 'fog',
                                label: isFogOfWarPaletteOpen ? 'Hide fog' : 'Show fog',
                                icon: <Cloud className="h-4 w-4" />,
                                active: isFogOfWarPaletteOpen,
                                onClick: () =>
                                    setIsFogOfWarPaletteOpen(!isFogOfWarPaletteOpen),
                            },
                            ...(comfyEnabled
                                ? [
                                      {
                                          id: 'ai-inpaint',
                                          label: isAiInpaintOpen
                                              ? 'Hide AI inpaint'
                                              : 'AI inpaint',
                                          icon: <Sparkles className="h-4 w-4" />,
                                          active: isAiInpaintOpen,
                                          onClick: () =>
                                              setIsAiInpaintOpen(!isAiInpaintOpen),
                                      },
                                  ]
                                : []),
                            {
                                id: 'layout',
                                label: isCleanLayout ? 'Full layout' : 'Clean layout',
                                icon: <LayoutGrid className="h-4 w-4" />,
                                active: isCleanLayout,
                                onClick: () => setIsCleanLayout(!isCleanLayout),
                            },
                        ]}
                    />
                </div>
            )}

            {/* Soundboard Component */}
            <Soundboard
                isOpen={isSoundboardOpen}
                onClose={() => setIsSoundboardOpen(false)}
            />

            {/* AoE Palette Component */}
            <AoEPalette
                isOpen={isAoEPaletteOpen}
                onClose={() => setIsAoEPaletteOpen(false)}
                onAddMarker={handleAddAoEMarker}
                aoeStagedReveal={scene.gridSettings.aoeStagedReveal === true}
                onStagedRevealChange={(enabled) =>
                    handleUpdateGridSettings({ ...scene.gridSettings, aoeStagedReveal: enabled })
                }
                aoeShowShapeOutline={scene.gridSettings.aoeShowShapeOutline === true}
                onShowShapeOutlineChange={(enabled) =>
                    handleUpdateGridSettings({ ...scene.gridSettings, aoeShowShapeOutline: enabled })
                }
                aoeEffectTheme={scene.gridSettings.aoeEffectTheme}
                onAoeEffectThemeChange={(theme) =>
                    handleUpdateGridSettings({ ...scene.gridSettings, aoeEffectTheme: theme })
                }
                activeMarkers={scene.aoeMarkers || []}
                onDeleteMarker={handleDeleteAoEMarker}
                onHighlightMarker={(markerId) => {
                    // Find the marker and highlight it
                    const marker = scene.aoeMarkers?.find(m => m.id === markerId);
                    if (marker) {
                        // Set the highlighted marker ID to trigger the animation
                        setHighlightedMarkerId(markerId);

                        // Clear the highlight after a short delay
                        setTimeout(() => {
                            setHighlightedMarkerId(null);
                        }, 2100); // Slightly longer than the animation duration

                        // Broadcast the highlight to viewers
                        websocketService.send({
                            type: 'highlight_marker',
                            markerId: markerId
                        });

                        toast({
                            title: "Marker Highlighted",
                            description: marker.label || `${marker.shape} marker highlighted`,
                            duration: 2000,
                        });
                    }
                }}
            />

            {/* Fog of War Palette Component */}
            {!isViewerMode && isAiInpaintOpen && (
                <MapInpaintTool
                    isOpen={isAiInpaintOpen}
                    onClose={() => setIsAiInpaintOpen(false)}
                    maps={scene.maps ?? []}
                    activeMapId={scene.activeMapId}
                    gridSettings={scene.gridSettings}
                    playAreaRef={playAreaRef}
                    onDraftReady={(draft) => {
                        setMapAiDraft({
                            draftId: draft.draftId,
                            mapKey: draft.mapKey,
                            previewUrl: draft.previewUrl,
                            prompt: draft.prompt,
                        });
                        setShowAiDraft(true);
                    }}
                />
            )}

            {!isViewerMode && mapAiDraft && (
                <MapAiDraftBar
                    draft={mapAiDraft}
                    showDraft={showAiDraft}
                    onToggleShowDraft={() => setShowAiDraft((v) => !v)}
                    onCleared={() => setMapAiDraft(null)}
                    onAccepted={(layer: AiAcceptLayerResult) => {
                        setMapAiDraft(null);
                        const folder = layer.folder || null;
                        const layerMap: MapData = {
                            name: layer.name,
                            folder: folder || undefined,
                            parentMapKey: layer.parentMapKey,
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
                        };
                        setScene((prev) => {
                            if (prev.maps.some((m) => mapKeyOf(m) === mapKeyOf(layerMap))) {
                                return prev;
                            }
                            const nextMaps = insertLayersNearParents(prev.maps, [
                                layerMap,
                            ]);
                            const updatedScene = {
                                ...prev,
                                maps: nextMaps,
                                activeMapId: layer.parentMapKey,
                            };
                            websocketService.sendSceneUpdate(updatedScene);
                            return updatedScene;
                        });
                        setMapArtRevision((n) => n + 1);
                    }}
                />
            )}

            <FogOfWarPalette
                isOpen={isFogOfWarPaletteOpen}
                onClose={() => setIsFogOfWarPaletteOpen(false)}
                onAddFogOfWar={handleAddFogOfWar}
                activeFogOfWar={scene.fogOfWar || []}
                onDeleteFogOfWar={handleDeleteFogOfWar}
                onHighlightFogOfWar={(fogOfWarId) => {
                    // Find the fog of war and highlight it
                    const fog = scene.fogOfWar?.find(f => f.id === fogOfWarId);
                    if (fog) {
                        // Set the highlighted fog of war ID to trigger the animation
                        setHighlightedFogOfWarId(fogOfWarId);

                        // Clear the highlight after a short delay
                        setTimeout(() => {
                            setHighlightedFogOfWarId(null);
                        }, 2100); // Slightly longer than the animation duration

                        toast({
                            title: "Fog of War Highlighted",
                            description: `Fog area highlighted`,
                            duration: 2000,
                        });
                    }
                }}
            />

            {/* Add Display Calculator Dialog */}
            <DisplayCalculator
                isOpen={isDisplayCalculatorOpen || isGridSettingsOpen}
                onClose={() => {
                    setIsDisplayCalculatorOpen(false);
                    setIsGridSettingsOpen(false);
                }}
                currentGridSize={scene.gridSettings.gridSize}
                gridSettings={scene.gridSettings}
                onApplyGridSize={(size) => handleUpdateGridSettings({ gridSize: size })}
                onUpdateGridSettings={handleUpdateGridSettings}
            />

            {/* Connected Players Dialog */}
            <Dialog
                open={isPresenceDialogOpen}
                onOpenChange={setIsPresenceDialogOpen}
            >
                <DialogContent className="max-w-sm">
                    <DialogHeader>
                        <DialogTitle>Connected players</DialogTitle>
                        <DialogDescription>
                            Live connections to this session.
                        </DialogDescription>
                    </DialogHeader>
                    {connectedClients.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                            No clients connected right now.
                        </p>
                    ) : (
                        <ul className="space-y-1.5">
                            {connectedClientsByName.map(([username, info]) => (
                                <li
                                    key={username}
                                    className="flex items-center gap-2 rounded-md border border-border/50 px-2.5 py-1.5 text-sm"
                                >
                                    <span className="flex-1 truncate font-medium text-foreground">
                                        {username}
                                        {info.count > 1 && (
                                            <span className="ml-1.5 text-xs text-muted-foreground">
                                                ×{info.count}
                                            </span>
                                        )}
                                    </span>
                                    <span
                                        className={cn(
                                            'rounded-md px-1.5 py-0.5 text-[10px] font-medium',
                                            info.role === 'admin'
                                                ? 'bg-amber-500/15 text-amber-500'
                                                : 'bg-muted/60 text-muted-foreground'
                                        )}
                                    >
                                        {info.role || 'member'}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                </DialogContent>
            </Dialog>

            {/* Compass Settings Dialog */}
            <CompassSettingsDialog
                open={isCompassDialogOpen}
                onClose={() => setIsCompassDialogOpen(false)}
                compass={scene.compass}
                onUpdate={handleUpdateCompass}
            />

            {/* Backup Dialog */}
            <BackupDialog
                isOpen={isBackupDialogOpen}
                onClose={() => setIsBackupDialogOpen(false)}
            />

            {/* Move Everything Dialog */}
            <MoveEverythingDialog
                isOpen={isMoveEverythingOpen}
                onClose={() => setIsMoveEverythingOpen(false)}
                onMove={handleMoveEverything}
            />

            {/* User Management Dialog */}
            <UserManagementDialog
                isOpen={isUserManagementOpen}
                onClose={() => setIsUserManagementOpen(false)}
            />

            {/* Monster Management Dialog */}
            <MonsterManagementDialog
                isOpen={isMonsterManagementOpen}
                onClose={() => setIsMonsterManagementOpen(false)}
            />
            <EncounterGeneratorDialog
                isOpen={isEncounterGeneratorOpen}
                onClose={() => setIsEncounterGeneratorOpen(false)}
                onAddToInitiative={(monsters) => {
                    const payload = monsters.map((m) => ({
                        name: m.name,
                        initiative: m.initiative,
                        hp: m.hp,
                        monsterName: m.name,
                    }));
                    const wasOpen = showInitiative;
                    setShowInitiative(true);
                    setIsEncounterGeneratorOpen(false);
                    const push = () => initiativeSidebarRef.current?.addEntries(payload);
                    if (wasOpen) {
                        push();
                    } else {
                        // Wait for sidebar mount when opening from closed state
                        window.setTimeout(push, 50);
                    }
                }}
            />

            <TableHandoutDialog
                open={isTableHandoutOpen}
                onOpenChange={setIsTableHandoutOpen}
                sceneImages={scene.images ?? []}
                onPush={(handout) => {
                    const updatedScene = {
                        ...scene,
                        tableDisplay: {
                            ...scene.tableDisplay,
                            handout,
                        },
                    };
                    setScene(updatedScene);
                    websocketService.sendSceneUpdate(updatedScene);
                }}
            />

        </div>
    );
}; 