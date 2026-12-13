'use client';

import React, { useEffect, useState } from 'react';
import { Scene as SceneType } from '../../types/map';
import { websocketService } from '../../services/websocket';
import { ProtectedRoute } from '../../components/ProtectedRoute';
import { TableHub } from '../../components/TableHub';

const initialScene: SceneType = {
    id: 'default',
    name: 'Default Scene',
    maps: [],
    activeMapId: null,
    gridSettings: {
        showGrid: true,
        gridSize: 50,
        useFixedGrid: true,
        gridCellsX: 18,
        gridCellsY: 32,
    },
    initiativeOrder: [],
    showCurrentPlayer: true,
    aoeMarkers: [],
    fogOfWar: [],
    tableDisplay: {
        autoShowMonsterArt: false,
        handout: null,
    },
};

function TablePageInner() {
    const [scene, setScene] = useState<SceneType>(initialScene);
    const [connectionStatus, setConnectionStatus] = useState('connecting');
    const [isBlanked, setIsBlanked] = useState(false);
    const [isRotated, setIsRotated] = useState(false);

    useEffect(() => {
        websocketService.connect();

        const unsubscribe = websocketService.addListener((data) => {
            if (data.type === 'scene_update' && data.scene) {
                const updatedScene = {
                    ...data.scene,
                    initiativeOrder: data.scene.initiativeOrder || [],
                    aoeMarkers: data.scene.aoeMarkers || [],
                    fogOfWar: data.scene.fogOfWar || [],
                    tableDisplay: data.scene.tableDisplay,
                };
                if (updatedScene.maps?.length) {
                    updatedScene.maps = updatedScene.maps.map((map) => ({
                        ...map,
                        data: {
                            ...map.data,
                            useGridCoordinates: map.parentMapKey
                                ? false
                                : map.data.useGridCoordinates !== undefined
                                  ? map.data.useGridCoordinates
                                  : true,
                        },
                    }));
                }
                setScene(updatedScene);
            } else if (data.type === 'connection_status') {
                setConnectionStatus(data.status || 'unknown');
            } else if (data.type === 'blank_viewer') {
                setIsBlanked(true);
            } else if (data.type === 'unblank_viewer') {
                setIsBlanked(false);
            } else if (data.type === 'rotate_viewer') {
                setIsRotated(true);
            } else if (data.type === 'unrotate_viewer') {
                setIsRotated(false);
            }
        });

        return () => {
            unsubscribe();
            websocketService.disconnect();
        };
    }, []);

    return (
        <TableHub
            scene={scene}
            connectionStatus={connectionStatus}
            isBlanked={isBlanked}
            isRotated={isRotated}
        />
    );
}

export default function TablePage() {
    return (
        <ProtectedRoute>
            <TablePageInner />
        </ProtectedRoute>
    );
}
