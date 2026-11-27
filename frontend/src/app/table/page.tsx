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
    showCurrentPlayer: false,
    aoeMarkers: [],
    tableDisplay: {
        autoShowMonsterArt: false,
        handout: null,
    },
};

function TablePageInner() {
    const [scene, setScene] = useState<SceneType>(initialScene);
    const [connectionStatus, setConnectionStatus] = useState('connecting');

    useEffect(() => {
        websocketService.connect();

        const unsubscribe = websocketService.addListener((data) => {
            if (data.type === 'scene_update' && data.scene) {
                setScene({
                    ...data.scene,
                    initiativeOrder: data.scene.initiativeOrder || [],
                    tableDisplay: data.scene.tableDisplay,
                });
            } else if (data.type === 'connection_status') {
                setConnectionStatus(data.status || 'unknown');
            }
        });

        return () => {
            unsubscribe();
            websocketService.disconnect();
        };
    }, []);

    return <TableHub scene={scene} connectionStatus={connectionStatus} />;
}

export default function TablePage() {
    return (
        <ProtectedRoute>
            <TablePageInner />
        </ProtectedRoute>
    );
}
