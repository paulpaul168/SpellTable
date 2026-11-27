import React, { useState } from 'react';
import { MapData } from '../types/map';
import { Button } from './ui/button';
import { cn } from '../lib/utils';
import { Eye, EyeOff, Trash2, GripVertical, FolderPlus, Lock, LockOpen } from 'lucide-react';
import {
    DndContext,
    closestCenter,
    KeyboardSensor,
    PointerSensor,
    useSensor,
    useSensors,
    DragEndEvent,
} from '@dnd-kit/core';
import {
    arrayMove,
    SortableContext,
    sortableKeyboardCoordinates,
    verticalListSortingStrategy,
    useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { MapManagement } from './MapManagement';
import { GlassPanel } from './gameboard/GlassPanel';
import { MapOverviewThumb } from './MapOverviewThumb';
import { mapKeyOf, type MapIdentity } from '@/utils/mapUrls';
import { isAiLayerMap, mapsByKeyMap, parentDepth } from '@/utils/mapParenting';

interface MapListItemProps {
    map: MapData;
    isActive: boolean;
    onSelect: () => void;
    onVisibilityToggle: () => void;
    onDelete: () => void;
    mapsLocked?: boolean;
    depth?: number;
}

const MapListItem: React.FC<MapListItemProps> = ({
    map,
    isActive,
    onSelect,
    onVisibilityToggle,
    onDelete,
    mapsLocked = false,
    depth = 0,
}) => {
    const id = mapKeyOf(map);
    const {
        attributes,
        listeners,
        setNodeRef,
        transform,
        transition,
    } = useSortable({ id, disabled: mapsLocked });

    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
    };

    return (
        <div
            ref={setNodeRef}
            style={{ ...style, paddingLeft: 6 + depth * 12 }}
            onClick={onSelect}
            className={cn(
                'group flex min-h-10 cursor-pointer items-center gap-2 rounded-md p-1.5 transition-colors',
                isActive
                    ? 'bg-accent/20 ring-1 ring-border'
                    : 'hover:bg-accent/10'
            )}
        >
            <div
                className={cn(
                    'rounded p-1 shrink-0',
                    mapsLocked
                        ? 'cursor-not-allowed opacity-40'
                        : 'cursor-grab hover:bg-accent/20',
                )}
                {...(mapsLocked ? {} : { ...attributes, ...listeners })}
            >
                <GripVertical className="h-3 w-3 text-muted-foreground" />
            </div>
            <MapOverviewThumb
                name={map.name}
                folder={map.folder}
                className="h-7 w-10 shrink-0 rounded"
            />
            <div className="flex min-w-0 flex-1 items-center justify-between gap-1">
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            onVisibilityToggle();
                        }}
                        className="shrink-0 rounded p-1 hover:bg-accent/20"
                    >
                        {map.data.isHidden ? (
                            <EyeOff className="h-4 w-4 text-muted-foreground" />
                        ) : (
                            <Eye className="h-4 w-4 text-muted-foreground" />
                        )}
                    </button>
                    <span
                        className="truncate text-sm text-foreground"
                        title={map.folder ? `${map.folder}/${map.name}` : map.name}
                    >
                        {isAiLayerMap(map) ? `↳ ${map.name}` : map.name}
                    </span>
                </div>
                <button
                    onClick={(e) => {
                        e.stopPropagation();
                        onDelete();
                    }}
                    className="shrink-0 rounded p-1 hover:bg-accent/20"
                >
                    <Trash2 className="h-4 w-4 text-muted-foreground" />
                </button>
            </div>
        </div>
    );
};

interface MapListSidebarProps {
    scene: {
        maps: MapData[];
        activeMapId: string | null;
    };
    onMapSelect: (mapId: string | null) => void;
    onMapsAdd: (maps: MapIdentity[]) => void;
    onMapVisibilityToggle: (mapId: string) => void;
    onMapAdd: () => void;
    onMapsReorder: (newMaps: MapData[]) => void;
    onMapDelete: (mapId: string) => void;
    onClose: () => void;
    onMapRefresh: () => void;
    onMapRename?: (oldKey: string, newKey: string) => void;
    hideInvisibleMaps: boolean;
    onToggleHideInvisibleMaps: () => void;
    mapsLocked?: boolean;
    onToggleMapsLocked?: () => void;
}

export const MapListSidebar: React.FC<MapListSidebarProps> = ({
    scene,
    onMapSelect,
    onMapsAdd,
    onMapVisibilityToggle,
    onMapDelete,
    onClose,
    onMapRefresh,
    onMapRename,
    hideInvisibleMaps,
    onToggleHideInvisibleMaps,
    onMapsReorder,
    mapsLocked = false,
    onToggleMapsLocked,
}) => {
    const [isMapManagementOpen, setIsMapManagementOpen] = useState(false);

    const handleOpenMapManagement = () => {
        onMapRefresh();
        setIsMapManagementOpen(true);
    };

    const sensors = useSensors(
        useSensor(PointerSensor),
        useSensor(KeyboardSensor, {
            coordinateGetter: sortableKeyboardCoordinates,
        })
    );

    const handleDragEnd = (event: DragEndEvent) => {
        if (mapsLocked) return;
        const { active, over } = event;
        if (over && active.id !== over.id) {
            const oldIndex = scene.maps.findIndex((map) => mapKeyOf(map) === active.id);
            const newIndex = scene.maps.findIndex((map) => mapKeyOf(map) === over.id);
            if (oldIndex < 0 || newIndex < 0) return;
            const newMaps = arrayMove([...scene.maps], oldIndex, newIndex);
            onMapsReorder(newMaps);
        }
    };

    return (
        <>
            <GlassPanel
                title="Maps"
                edge="right"
                storageKey="maps"
                defaultWidth={320}
                defaultHeight={Math.round(
                    typeof window !== 'undefined'
                        ? window.innerHeight * 0.8
                        : 560
                )}
                onClose={onClose}
                headerActions={
                    <>
                        {onToggleMapsLocked && (
                            <Button
                                variant="ghost"
                                size="icon"
                                className={cn('h-7 w-7', mapsLocked && 'text-amber-400')}
                                onClick={onToggleMapsLocked}
                                title={mapsLocked ? 'Unlock maps (allow move/scale/rotate)' : 'Lock maps in place'}
                            >
                                {mapsLocked ? (
                                    <Lock className="h-4 w-4" />
                                ) : (
                                    <LockOpen className="h-4 w-4" />
                                )}
                            </Button>
                        )}
                        <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            onClick={onToggleHideInvisibleMaps}
                            title={hideInvisibleMaps ? 'Show hidden maps' : 'Hide hidden maps'}
                        >
                            {hideInvisibleMaps ? (
                                <Eye className="h-4 w-4" />
                            ) : (
                                <EyeOff className="h-4 w-4" />
                            )}
                        </Button>
                    </>
                }
                footer={
                    <Button
                        variant="outline"
                        size="sm"
                        className="w-full gap-2"
                        onClick={handleOpenMapManagement}
                    >
                        <FolderPlus className="h-4 w-4" />
                        Manage Maps
                    </Button>
                }
            >
                <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragEnd={handleDragEnd}
                >
                    <SortableContext
                        items={scene.maps.map((map) => mapKeyOf(map))}
                        strategy={verticalListSortingStrategy}
                    >
                        <div className="space-y-1">
                            {(() => {
                                const byKey = mapsByKeyMap(scene.maps);
                                return scene.maps.map((map) => {
                                    const id = mapKeyOf(map);
                                    return (
                                        <MapListItem
                                            key={id}
                                            map={map}
                                            depth={parentDepth(map, byKey)}
                                            isActive={
                                                id === scene.activeMapId ||
                                                map.name === scene.activeMapId
                                            }
                                            onSelect={() => onMapSelect(id)}
                                            onVisibilityToggle={() =>
                                                onMapVisibilityToggle(id)
                                            }
                                            onDelete={() => onMapDelete(id)}
                                            mapsLocked={mapsLocked}
                                        />
                                    );
                                });
                            })()}
                        </div>
                    </SortableContext>
                </DndContext>
            </GlassPanel>

            <MapManagement
                isOpen={isMapManagementOpen}
                onClose={() => setIsMapManagementOpen(false)}
                onMapsAdd={(entries) => {
                    onMapsAdd(entries);
                    setIsMapManagementOpen(false);
                }}
                onRefreshMaps={onMapRefresh}
                onMapRename={onMapRename}
                maps={scene.maps}
            />
        </>
    );
};
