import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MapData } from '@/types/map';
import { Button } from './ui/button';
import { Input } from './ui/input';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from './ui/dialog';
import { useToast } from './ui/use-toast';
import {
    Folder,
    FolderPlus,
    FolderMinus,
    ChevronRight,
    ChevronDown,
    Upload,
    Pencil,
    Trash2,
    Search,
    GripVertical,
    Sparkles,
} from 'lucide-react';
import { Checkbox } from './ui/checkbox';
import { MapUploadDialog } from './MapUploadDialog';
import { MapGenerateDialog } from './MapGenerateDialog';
import { MapOverviewThumb } from './MapOverviewThumb';
import { authService } from '@/services/auth';
import { fetchComfyStatus } from '@/services/mapAi';
import {
    DndContext,
    closestCenter,
    PointerSensor,
    KeyboardSensor,
    useSensor,
    useSensors,
    useDroppable,
    DragEndEvent,
    DragStartEvent,
    DragOverEvent,
    DragOverlay,
    defaultDropAnimationSideEffects,
} from '@dnd-kit/core';
import {
    arrayMove,
    SortableContext,
    sortableKeyboardCoordinates,
    rectSortingStrategy,
    useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { cn } from '@/lib/utils';
import { createPortal } from 'react-dom';
import { getApiUrl } from '@/utils/api';
import { mapKey, mapKeyOf, type MapIdentity } from '@/utils/mapUrls';

function authHeaders(json = true): HeadersInit {
    return {
        ...authService.getAuthHeader(),
        ...(json ? { 'Content-Type': 'application/json' } : {}),
    };
}

function ancestorPaths(folderPath: string | undefined | null): string[] {
    if (!folderPath) return [];
    const parts = folderPath.split('/').filter(Boolean);
    const paths: string[] = [];
    for (let i = 0; i < parts.length; i++) {
        paths.push(parts.slice(0, i + 1).join('/'));
    }
    return paths;
}

function folderQuery(folder: string | null | undefined): string {
    return `folder=${encodeURIComponent(folder ?? '')}`;
}

interface FolderItem {
    name: string;
    type: 'folder';
    path: string;
    parent: string;
}

interface MapManagementProps {
    isOpen: boolean;
    onClose: () => void;
    onMapSelect?: (mapName: string) => void;
    onMapsAdd: (maps: MapIdentity[]) => void;
    onRefreshMaps: () => void;
    onMapRename?: (oldKey: string, newKey: string) => void;
    maps: MapData[];
}

interface DroppableFolderProps {
    folder: FolderItem;
    level: number;
    isExpanded: boolean;
    isSelected: boolean;
    hasSubfolders: boolean;
    onToggle: () => void;
    onSelect: () => void;
    onAddSubfolder: () => void;
    onDelete: () => void;
    onRename: () => void;
    onUpload: () => void;
}

interface SortableMapCardProps {
    map: MapData;
    isSelected: boolean;
    showFolderBreadcrumb?: boolean;
    onToggleSelect: (key: string) => void;
    onRename: (map: MapData, newName: string) => void;
    onDelete: (map: MapData) => void;
    onEditWithAi?: (map: MapData) => void;
    thumbCacheBust?: number;
    dragOverlay?: boolean;
}

const DroppableFolder: React.FC<DroppableFolderProps> = ({
    folder,
    level,
    isExpanded,
    isSelected,
    hasSubfolders,
    onToggle,
    onSelect,
    onAddSubfolder,
    onDelete,
    onRename,
    onUpload,
}) => {
    const { setNodeRef, isOver } = useDroppable({
        id: folder.path,
        data: {
            type: 'folder',
            folderPath: folder.path,
            accepts: 'map',
        },
    });

    return (
        <div
            ref={setNodeRef}
            style={{ marginLeft: `${level * 12}px` }}
            className={cn(
                'flex items-center justify-between gap-1 rounded-md px-1.5 py-1.5 mb-0.5 cursor-pointer',
                isOver
                    ? 'bg-primary/20 border border-primary'
                    : isSelected
                      ? 'bg-accent/30 ring-1 ring-border'
                      : 'hover:bg-muted/50'
            )}
            onClick={() => {
                onSelect();
                if (!isExpanded) onToggle();
            }}
        >
            <div className="flex items-center gap-1.5 flex-1 min-w-0">
                {hasSubfolders ? (
                    <button
                        type="button"
                        className="p-1 rounded hover:bg-accent/30"
                        onClick={(e) => {
                            e.stopPropagation();
                            onToggle();
                        }}
                    >
                        {isExpanded ? (
                            <ChevronDown className="h-4 w-4 flex-shrink-0" />
                        ) : (
                            <ChevronRight className="h-4 w-4 flex-shrink-0" />
                        )}
                    </button>
                ) : (
                    <span className="inline-block w-6 shrink-0" aria-hidden />
                )}
                <Folder className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                <span className="text-sm truncate" title={folder.name}>
                    {folder.name}
                </span>
            </div>
            <div className="flex gap-0.5 shrink-0">
                <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 w-8 p-0"
                    onClick={(e) => {
                        e.stopPropagation();
                        onUpload();
                    }}
                    title="Upload map to this folder"
                >
                    <Upload className="h-4 w-4" />
                </Button>
                <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 w-8 p-0"
                    onClick={(e) => {
                        e.stopPropagation();
                        onAddSubfolder();
                    }}
                    title="Create subfolder"
                >
                    <FolderPlus className="h-4 w-4" />
                </Button>
                <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 w-8 p-0"
                    onClick={(e) => {
                        e.stopPropagation();
                        onRename();
                    }}
                    title="Rename folder"
                >
                    <Pencil className="h-4 w-4" />
                </Button>
                <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 w-8 p-0"
                    onClick={(e) => {
                        e.stopPropagation();
                        onDelete();
                    }}
                    title="Delete folder"
                >
                    <FolderMinus className="h-4 w-4" />
                </Button>
            </div>
        </div>
    );
};

const SortableMapCard: React.FC<SortableMapCardProps> = ({
    map,
    isSelected,
    showFolderBreadcrumb,
    onToggleSelect,
    onRename,
    onDelete,
    onEditWithAi,
    thumbCacheBust,
    dragOverlay,
}) => {
    const key = mapKeyOf(map);
    const getFileNameParts = (fileName: string) => {
        const lastDotIndex = fileName.lastIndexOf('.');
        if (lastDotIndex === -1) return { baseName: fileName, extension: '' };
        return {
            baseName: fileName.substring(0, lastDotIndex),
            extension: fileName.substring(lastDotIndex),
        };
    };
    const { baseName, extension } = getFileNameParts(map.name);
    const [isRenaming, setIsRenaming] = useState(false);
    const [newBaseName, setNewBaseName] = useState(baseName);

    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
        id: key,
        data: {
            type: 'map',
            currentFolder: map.folder || null,
            map,
        },
    });

    const style = dragOverlay
        ? { opacity: 0.9, width: 180 }
        : {
              transform: CSS.Transform.toString(transform),
              transition,
              opacity: isDragging ? 0.45 : 1,
          };

    const handleRenameSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = newBaseName.trim();
        if (trimmed && trimmed !== baseName) {
            onRename(map, trimmed + extension);
        }
        setIsRenaming(false);
    };

    return (
        <div
            ref={!dragOverlay ? setNodeRef : undefined}
            style={style}
            className={cn(
                'group relative flex flex-col rounded-md border overflow-hidden bg-zinc-900/40',
                isSelected ? 'border-primary ring-1 ring-primary' : 'border-zinc-800 hover:border-zinc-600'
            )}
        >
            <div className="relative aspect-[4/3] cursor-pointer" onClick={() => onToggleSelect(key)}>
                <MapOverviewThumb
                    name={map.name}
                    folder={map.folder}
                    cacheBust={thumbCacheBust}
                    className="absolute inset-0"
                />
                {!dragOverlay && (
                    <>
                        <div
                            className="absolute top-1.5 left-1.5 z-10"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <Checkbox
                                checked={isSelected}
                                onCheckedChange={() => onToggleSelect(key)}
                                className="bg-black/50 border-zinc-500"
                            />
                        </div>
                        <div
                            className="absolute top-1.5 right-1.5 z-10 rounded bg-black/50 p-0.5 cursor-grab opacity-0 group-hover:opacity-100"
                            {...attributes}
                            {...listeners}
                            onClick={(e) => e.stopPropagation()}
                        >
                            <GripVertical className="h-3.5 w-3.5 text-zinc-200" />
                        </div>
                    </>
                )}
            </div>
            <div className="flex items-start gap-1 p-2 min-w-0">
                <div className="flex-1 min-w-0">
                    {isRenaming && !dragOverlay ? (
                        <form onSubmit={handleRenameSubmit}>
                            <div className="flex items-center gap-0.5">
                                <Input
                                    className="h-7 py-1 text-xs"
                                    value={newBaseName}
                                    onChange={(e) => setNewBaseName(e.target.value)}
                                    autoFocus
                                    onBlur={handleRenameSubmit}
                                    onClick={(e) => e.stopPropagation()}
                                />
                                <span className="text-[10px] text-zinc-500 shrink-0">{extension}</span>
                            </div>
                        </form>
                    ) : (
                        <>
                            <p className="text-xs font-medium truncate" title={map.name}>
                                {map.name}
                            </p>
                            {showFolderBreadcrumb && map.folder && (
                                <p className="text-[10px] text-zinc-500 truncate" title={map.folder}>
                                    {map.folder}
                                </p>
                            )}
                        </>
                    )}
                </div>
                {!isRenaming && !dragOverlay && (
                    <div className="flex gap-0.5 opacity-0 group-hover:opacity-100 shrink-0">
                        {onEditWithAi && (
                            <Button
                                variant="ghost"
                                size="sm"
                                className="h-6 w-6 p-0"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    onEditWithAi(map);
                                }}
                                title="Edit with AI"
                            >
                                <Sparkles className="h-3 w-3" />
                            </Button>
                        )}
                        <Button
                            variant="ghost"
                            size="sm"
                            className="h-6 w-6 p-0"
                            onClick={(e) => {
                                e.stopPropagation();
                                setNewBaseName(baseName);
                                setIsRenaming(true);
                            }}
                            title="Rename map"
                        >
                            <Pencil className="h-3 w-3" />
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="h-6 w-6 p-0"
                            onClick={(e) => {
                                e.stopPropagation();
                                onDelete(map);
                            }}
                            title="Delete map"
                        >
                            <Trash2 className="h-3 w-3" />
                        </Button>
                    </div>
                )}
            </div>
        </div>
    );
};

const DragOverlayWrapper: React.FC<{ children: React.ReactNode }> = ({ children }) =>
    createPortal(
        <div
            style={{
                position: 'fixed',
                pointerEvents: 'none',
                zIndex: 999,
                left: 0,
                top: 0,
                width: '100%',
                height: '100%',
            }}
        >
            {children}
        </div>,
        document.body
    );

export const MapManagement: React.FC<MapManagementProps> = ({
    isOpen,
    onClose,
    onMapsAdd,
    onRefreshMaps,
    onMapRename,
}) => {
    const { toast } = useToast();
    const [mapFolders, setMapFolders] = useState<FolderItem[]>([]);
    const [isCreateFolderOpen, setIsCreateFolderOpen] = useState(false);
    const [newFolderName, setNewFolderName] = useState('');
    const [parentFolder, setParentFolder] = useState<string | null>(null);
    const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
    const [selectedFolder, setSelectedFolder] = useState<string | null>(null); // null = root
    const [activeId, setActiveId] = useState<string | null>(null);
    const [activeMap, setActiveMap] = useState<MapData | null>(null);
    const [isUploadOpen, setIsUploadOpen] = useState(false);
    const [uploadFolder, setUploadFolder] = useState<string | null>(null);
    const [isGenerateOpen, setIsGenerateOpen] = useState(false);
    const [generateSourceMap, setGenerateSourceMap] = useState<{
        name: string;
        folder?: string | null;
    } | null>(null);
    const [thumbCacheBust, setThumbCacheBust] = useState<Record<string, number>>({});
    const [mapMtimes, setMapMtimes] = useState<Record<string, number>>({});
    const [comfyEnabled, setComfyEnabled] = useState(false);
    const [mapsByFolder, setMapsByFolder] = useState<Record<string, MapData[]>>({});
    const [allAvailableMaps, setAllAvailableMaps] = useState<MapData[]>([]);
    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const [itemToDelete, setItemToDelete] = useState<{
        type: 'map' | 'folder';
        name: string;
        path?: string;
        folder?: string | null;
    } | null>(null);
    const [selectedMapKeys, setSelectedMapKeys] = useState<Set<string>>(new Set());
    const [searchQuery, setSearchQuery] = useState('');
    const [isRenameFolderOpen, setIsRenameFolderOpen] = useState(false);
    const [folderToRename, setFolderToRename] = useState<FolderItem | null>(null);
    const [renameFolderName, setRenameFolderName] = useState('');
    const [sidebarWidth, setSidebarWidth] = useState(288); // ~w-72
    const [isResizingSidebar, setIsResizingSidebar] = useState(false);
    const splitPaneRef = useRef<HTMLDivElement>(null);

    const SIDEBAR_MIN = 200;
    const SIDEBAR_MAX = 560;

    useEffect(() => {
        if (!isResizingSidebar) return;

        const onMove = (e: PointerEvent) => {
            const pane = splitPaneRef.current;
            if (!pane) return;
            const left = pane.getBoundingClientRect().left;
            const next = Math.min(
                SIDEBAR_MAX,
                Math.max(SIDEBAR_MIN, e.clientX - left)
            );
            setSidebarWidth(next);
        };
        const onUp = () => setIsResizingSidebar(false);

        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        return () => {
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
        };
    }, [isResizingSidebar]);

    const sensors = useSensors(
        useSensor(PointerSensor, {
            activationConstraint: { distance: 5 },
        }),
        useSensor(KeyboardSensor, {
            coordinateGetter: sortableKeyboardCoordinates,
        })
    );

    const loadAllMaps = useCallback(async () => {
        try {
            const response = await fetch(`${getApiUrl()}/maps/list`, {
                headers: authHeaders(),
            });
            if (!response.ok) throw new Error('Failed to load maps');

            const data = await response.json();
            const availableMaps = data.maps || [];

            const mtimes: Record<string, number> = {};
            const convertedMaps: MapData[] = availableMaps.map(
                (m: { name: string; folder?: string; mtime?: number }) => {
                    if (typeof m.mtime === 'number') {
                        mtimes[mapKey(m.folder, m.name)] = m.mtime;
                    }
                    return {
                        name: m.name,
                        folder: m.folder,
                        data: {
                            position: { x: 9, y: 16 },
                            useGridCoordinates: true,
                            scale: 1,
                            rotation: 0,
                            isHidden: true,
                        },
                    };
                }
            );
            setMapMtimes(mtimes);

            setAllAvailableMaps(convertedMaps);

            const folderMaps: Record<string, MapData[]> = {};
            convertedMaps.forEach((map) => {
                const folder = map.folder || 'root';
                if (!folderMaps[folder]) folderMaps[folder] = [];
                folderMaps[folder].push(map);
            });
            setMapsByFolder(folderMaps);
        } catch (error) {
            console.error('Error loading maps:', error);
            toast({
                title: 'Error',
                description: 'Failed to load maps. Please try again.',
                variant: 'destructive',
            });
        }
    }, [toast]);

    const loadMapFolders = useCallback(async () => {
        try {
            const response = await fetch(`${getApiUrl()}/maps/folders`, {
                headers: authHeaders(),
            });
            if (!response.ok) throw new Error('Failed to load map folders');
            const data = await response.json();
            setMapFolders(data.folders || []);
        } catch (error) {
            console.error('Error loading map folders:', error);
            toast({
                title: 'Error',
                description: 'Failed to load map folders. Please try again.',
                variant: 'destructive',
            });
        }
    }, [toast]);

    const refreshData = useCallback(() => {
        void loadAllMaps();
        void loadMapFolders();
        onRefreshMaps();
    }, [loadAllMaps, loadMapFolders, onRefreshMaps]);

    const [prevIsOpen, setPrevIsOpen] = useState<boolean | null>(null);
    if (prevIsOpen !== isOpen) {
        setPrevIsOpen(isOpen);
        if (isOpen) {
            setSearchQuery('');
        } else {
            setSelectedMapKeys(new Set());
        }
    }

    useEffect(() => {
        if (!isOpen) return;
        void (async () => {
            await Promise.all([loadAllMaps(), loadMapFolders()]);
        })();
        void fetchComfyStatus()
            .then((s) => setComfyEnabled(s.enabled && s.reachable))
            .catch(() => setComfyEnabled(false));
    }, [isOpen, loadAllMaps, loadMapFolders]);

    const query = searchQuery.trim().toLowerCase();

    const filteredFolders = useMemo(() => {
        if (!query) return mapFolders;
        const matchingMapFolders = new Set(
            allAvailableMaps
                .filter((m) => m.name.toLowerCase().includes(query))
                .map((m) => m.folder)
                .filter(Boolean) as string[]
        );
        return mapFolders.filter((f) => {
            if (f.name.toLowerCase().includes(query) || f.path.toLowerCase().includes(query)) {
                return true;
            }
            return [...matchingMapFolders].some(
                (path) => path === f.path || path.startsWith(f.path + '/')
            );
        });
    }, [mapFolders, allAvailableMaps, query]);

    const [prevExpandKey, setPrevExpandKey] = useState({
        query,
        folders: filteredFolders,
        maps: allAvailableMaps,
    });
    if (
        prevExpandKey.query !== query ||
        prevExpandKey.folders !== filteredFolders ||
        prevExpandKey.maps !== allAvailableMaps
    ) {
        setPrevExpandKey({
            query,
            folders: filteredFolders,
            maps: allAvailableMaps,
        });
        if (query) {
            const toExpand = new Set<string>();
            for (const f of filteredFolders) {
                toExpand.add(f.path);
                for (const a of ancestorPaths(f.path)) toExpand.add(a);
            }
            for (const m of allAvailableMaps) {
                if (m.name.toLowerCase().includes(query) && m.folder) {
                    for (const a of ancestorPaths(m.folder)) toExpand.add(a);
                }
            }
            if (toExpand.size > 0) {
                setExpandedFolders((prev) => {
                    const next = new Set(prev);
                    toExpand.forEach((p) => next.add(p));
                    return next;
                });
            }
        }
    }

    // When a folder has no maps of its own (only subfolders), preview nested maps instead
    const folderHasOnlySubfolders = useMemo(() => {
        if (query) return false;
        const directKey = selectedFolder || 'root';
        const directMaps = mapsByFolder[directKey] || [];
        if (directMaps.length > 0) return false;
        if (selectedFolder === null) {
            return mapFolders.some((f) => !f.parent || f.parent === '');
        }
        return mapFolders.some((f) => f.parent === selectedFolder);
    }, [query, selectedFolder, mapsByFolder, mapFolders]);

    const gridMaps = useMemo(() => {
        if (query) {
            return allAvailableMaps.filter(
                (m) =>
                    m.name.toLowerCase().includes(query) ||
                    (m.folder && m.folder.toLowerCase().includes(query))
            );
        }
        if (folderHasOnlySubfolders) {
            if (selectedFolder === null) return allAvailableMaps;
            const prefix = selectedFolder + '/';
            return allAvailableMaps.filter((m) => m.folder?.startsWith(prefix) ?? false);
        }
        const folderKey = selectedFolder || 'root';
        return mapsByFolder[folderKey] || [];
    }, [
        query,
        allAvailableMaps,
        selectedFolder,
        mapsByFolder,
        folderHasOnlySubfolders,
    ]);

    const handleCreateFolder = async () => {
        if (!newFolderName.trim()) return;
        try {
            const folderName = newFolderName.trim();
            const response = await fetch(`${getApiUrl()}/maps/folder`, {
                method: 'POST',
                headers: authHeaders(),
                body: JSON.stringify({
                    folder_name: folderName,
                    parent_folder: parentFolder,
                }),
            });
            if (!response.ok) {
                const err = await response.json().catch(() => ({}));
                throw new Error(err.detail || 'Failed to create folder');
            }
            const isPortraits = folderName.toLowerCase() === 'portraits';
            toast({
                title: 'Success',
                description: isPortraits
                    ? 'portraits/ created — use initiative Set portrait to add images (hidden from map library)'
                    : 'Folder created successfully',
            });
            setIsCreateFolderOpen(false);
            setNewFolderName('');
            setParentFolder(null);
            refreshData();
        } catch (error) {
            console.error('Error creating folder:', error);
            toast({
                title: 'Error',
                description:
                    error instanceof Error
                        ? error.message
                        : 'Failed to create folder. Please try again.',
                variant: 'destructive',
            });
        }
    };

    const handleDeleteFolder = async (folderPath: string) => {
        try {
            const response = await fetch(
                `${getApiUrl()}/maps/folder/${encodeURI(folderPath)}`,
                { method: 'DELETE', headers: authHeaders(false) }
            );
            if (!response.ok) throw new Error('Failed to delete folder');
            toast({ title: 'Success', description: 'Folder deleted successfully' });
            if (selectedFolder === folderPath || selectedFolder?.startsWith(folderPath + '/')) {
                setSelectedFolder(null);
            }
            refreshData();
        } catch (error) {
            console.error('Error deleting folder:', error);
            toast({
                title: 'Error',
                description: 'Failed to delete folder. Please try again.',
                variant: 'destructive',
            });
        }
    };

    const handleRenameFolder = async () => {
        if (!folderToRename || !renameFolderName.trim()) return;
        try {
            const response = await fetch(
                `${getApiUrl()}/maps/folder/${encodeURI(folderToRename.path)}`,
                {
                    method: 'PUT',
                    headers: authHeaders(),
                    body: JSON.stringify({ new_name: renameFolderName.trim() }),
                }
            );
            if (!response.ok) throw new Error('Failed to rename folder');
            toast({ title: 'Success', description: 'Folder renamed successfully' });
            setIsRenameFolderOpen(false);
            setFolderToRename(null);
            refreshData();
        } catch (error) {
            console.error('Error renaming folder:', error);
            toast({
                title: 'Error',
                description: 'Failed to rename folder. Please try again.',
                variant: 'destructive',
            });
        }
    };

    const toggleMapSelection = (key: string) => {
        setSelectedMapKeys((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    };

    const handleAddToScene = () => {
        const entries: MapIdentity[] = [];
        for (const key of selectedMapKeys) {
            const map = allAvailableMaps.find((m) => mapKeyOf(m) === key);
            if (map) entries.push({ name: map.name, folder: map.folder ?? null });
        }
        if (entries.length === 0) return;
        onMapsAdd(entries);
        setSelectedMapKeys(new Set());
        onClose();
    };

    const handleUploadComplete = (results: { filename: string; folder?: string }[]) => {
        if (results.length > 0) {
            toast({
                title: 'Success',
                description:
                    results.length === 1
                        ? `Uploaded ${results[0].filename}`
                        : `Uploaded ${results.length} maps`,
            });
            refreshData();
        }
    };

    const handleGenerateComplete = (result: { filename: string; folder?: string }) => {
        const key = mapKey(result.folder, result.filename);
        const bump = () =>
            setThumbCacheBust((prev) => ({ ...prev, [key]: Date.now() }));
        bump();
        // Overview.webp is rebuilt async after overwrite; refresh thumb again shortly.
        window.setTimeout(bump, 2500);
        window.setTimeout(bump, 8000);
        refreshData();
    };

    const openGenerateDialog = (source?: { name: string; folder?: string | null } | null) => {
        setGenerateSourceMap(source ?? null);
        setIsGenerateOpen(true);
    };

    const handleRenameMap = async (map: MapData, newName: string) => {
        try {
            const folder = map.folder ?? null;
            const response = await fetch(
                `${getApiUrl()}/maps/rename/${encodeURIComponent(map.name)}?${folderQuery(folder)}`,
                {
                    method: 'PUT',
                    headers: authHeaders(),
                    body: JSON.stringify({ new_name: newName, folder: folder ?? '' }),
                }
            );
            if (!response.ok) {
                const errorText = await response.text();
                throw new Error(`Failed to rename map: ${errorText}`);
            }
            const data = await response.json();
            const oldKey = mapKey(folder, map.name);
            const newKey = mapKey(folder, newName);
            const scenesUpdated = data.scenes_updated || 0;
            const sceneMessage =
                scenesUpdated > 0
                    ? `Updated references in ${scenesUpdated} scene${scenesUpdated === 1 ? '' : 's'}.`
                    : '';
            toast({
                title: 'Success',
                description: `Map renamed to "${newName}". ${sceneMessage}`,
            });
            if (onMapRename) {
                onMapRename(oldKey, newKey);
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
            refreshData();
        } catch (error) {
            console.error('Error renaming map:', error);
            toast({
                title: 'Error',
                description:
                    error instanceof Error ? error.message : 'Failed to rename map. Please try again.',
                variant: 'destructive',
            });
        }
    };

    const handleDeleteMap = async (map: MapData) => {
        try {
            const folder = map.folder ?? null;
            const response = await fetch(
                `${getApiUrl()}/maps/file/${encodeURIComponent(map.name)}?${folderQuery(folder)}`,
                { method: 'DELETE', headers: authHeaders(false) }
            );
            if (!response.ok) throw new Error('Failed to delete map');
            toast({ title: 'Success', description: 'Map deleted successfully' });
            setSelectedMapKeys((prev) => {
                const next = new Set(prev);
                next.delete(mapKeyOf(map));
                return next;
            });
            refreshData();
        } catch (error) {
            console.error('Error deleting map:', error);
            toast({
                title: 'Error',
                description: 'Failed to delete map. Please try again.',
                variant: 'destructive',
            });
        }
    };

    const handleMoveMap = async (
        mapName: string,
        sourceFolder: string | null,
        targetFolder: string | null
    ) => {
        try {
            const response = await fetch(
                `${getApiUrl()}/maps/move/${encodeURIComponent(mapName)}?${folderQuery(sourceFolder)}`,
                {
                    method: 'PUT',
                    headers: authHeaders(),
                    body: JSON.stringify({
                        folder: targetFolder || null,
                        source_folder: sourceFolder ?? '',
                    }),
                }
            );
            if (!response.ok) throw new Error('Failed to move map');
            toast({ title: 'Success', description: 'Map moved successfully' });
            refreshData();
        } catch (error) {
            console.error('Error moving map:', error);
            toast({
                title: 'Error',
                description: 'Failed to move map. Please try again.',
                variant: 'destructive',
            });
        }
    };

    const toggleFolder = (folderName: string) => {
        setExpandedFolders((prev) => {
            const next = new Set(prev);
            if (next.has(folderName)) next.delete(folderName);
            else next.add(folderName);
            return next;
        });
    };

    const handleDragStart = (event: DragStartEvent) => {
        setActiveId(event.active.id as string);
        if (event.active.data.current?.type === 'map') {
            setActiveMap((event.active.data.current.map as MapData) || null);
        }
    };

    const handleDragOver = (_event: DragOverEvent) => {
        // Folder highlight comes from useDroppable isOver
    };

    const handleDragEnd = async (event: DragEndEvent) => {
        const { active, over } = event;
        setActiveId(null);
        setActiveMap(null);
        if (!over) return;
        if (active.id === over.id) return;

        const activeData = active.data.current;
        const overData = over.data.current;

        if (overData?.type === 'folder') {
            const targetFolder = over.id as string;
            const sourceMap = activeData?.map as MapData | undefined;
            const mapName = sourceMap?.name ?? String(active.id).split('/').pop();
            const currentFolder =
                activeData?.currentFolder ?? sourceMap?.folder ?? null;
            const normalizedTarget = targetFolder === 'root' ? null : targetFolder;
            if (normalizedTarget !== currentFolder && mapName) {
                await handleMoveMap(mapName, currentFolder, normalizedTarget);
                if (normalizedTarget) {
                    setExpandedFolders((prev) => new Set(prev).add(normalizedTarget));
                }
            }
            return;
        }

        const sourceFolder = activeData?.currentFolder ?? null;
        const targetFolder = overData?.currentFolder ?? null;
        const sourceKey = sourceFolder || 'root';
        const targetKey = targetFolder || 'root';
        if (sourceKey !== targetKey || !mapsByFolder[sourceKey]) return;

        const oldIndex = mapsByFolder[sourceKey].findIndex((m) => mapKeyOf(m) === active.id);
        const newIndex = mapsByFolder[sourceKey].findIndex((m) => mapKeyOf(m) === over.id);
        if (oldIndex === -1 || newIndex === -1) return;

        const newMaps = arrayMove([...mapsByFolder[sourceKey]], oldIndex, newIndex);
        setMapsByFolder({ ...mapsByFolder, [sourceKey]: newMaps });
        try {
            const response = await fetch(`${getApiUrl()}/maps/order`, {
                method: 'PUT',
                headers: authHeaders(),
                body: JSON.stringify({
                    folder: sourceFolder,
                    filenames: newMaps.map((m) => m.name),
                }),
            });
            if (!response.ok) throw new Error('Failed to save order');
        } catch (error) {
            console.error(error);
            toast({
                title: 'Error',
                description: 'Failed to save map order. Reloading…',
                variant: 'destructive',
            });
            refreshData();
        }
    };

    const confirmDeleteFolder = (folder: FolderItem) => {
        setItemToDelete({ type: 'folder', name: folder.name, path: folder.path });
        setDeleteConfirmOpen(true);
    };

    const confirmDeleteMap = (map: MapData) => {
        setItemToDelete({
            type: 'map',
            name: map.name,
            folder: map.folder ?? null,
        });
        setDeleteConfirmOpen(true);
    };

    const executeDelete = async () => {
        if (!itemToDelete) return;
        try {
            if (itemToDelete.type === 'folder') {
                await handleDeleteFolder(itemToDelete.path || itemToDelete.name);
            } else {
                await handleDeleteMap({
                    name: itemToDelete.name,
                    folder: itemToDelete.folder,
                    data: {
                        position: { x: 0, y: 0 },
                        scale: 1,
                        rotation: 0,
                        isHidden: false,
                    },
                });
            }
        } finally {
            setDeleteConfirmOpen(false);
            setItemToDelete(null);
        }
    };

    const renderFolderTree = (parent: string | null = null, level: number = 0): React.ReactNode => {
        const childFolders = filteredFolders.filter((f) =>
            parent === null
                ? f.parent === null || f.parent === ''
                : f.parent === parent
        );
        return childFolders.map((folder) => {
            const hasSubfolders = filteredFolders.some((f) => f.parent === folder.path);
            return (
                <div key={folder.path}>
                    <DroppableFolder
                        folder={folder}
                        level={level}
                        isExpanded={expandedFolders.has(folder.path)}
                        isSelected={selectedFolder === folder.path}
                        hasSubfolders={hasSubfolders}
                        onToggle={() => toggleFolder(folder.path)}
                        onSelect={() => setSelectedFolder(folder.path)}
                        onAddSubfolder={() => {
                            setParentFolder(folder.path);
                            setIsCreateFolderOpen(true);
                        }}
                        onDelete={() => confirmDeleteFolder(folder)}
                        onRename={() => {
                            setFolderToRename(folder);
                            setRenameFolderName(folder.name);
                            setIsRenameFolderOpen(true);
                        }}
                        onUpload={() => {
                            setUploadFolder(folder.path);
                            setIsUploadOpen(true);
                        }}
                    />
                    {hasSubfolders &&
                        expandedFolders.has(folder.path) &&
                        renderFolderTree(folder.path, level + 1)}
                </div>
            );
        });
    };

    const { setNodeRef: setRootNodeRef, isOver: isRootOver } = useDroppable({
        id: 'root',
        data: { type: 'folder', folderPath: 'root', accepts: 'map' },
    });

    const dropAnimation = {
        sideEffects: defaultDropAnimationSideEffects({
            styles: { active: { opacity: '0.5' } },
        }),
    };

    const folderLabel =
        query
            ? `Search results (${gridMaps.length})`
            : selectedFolder
              ? `${selectedFolder} (${gridMaps.length})`
              : `All maps (${gridMaps.length})`;

    return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="!flex w-[98vw] max-w-[98vw] sm:max-w-[98vw] h-[96vh] max-h-[96vh] flex-col gap-3 overflow-hidden p-4 sm:p-6">
                <DialogHeader className="shrink-0">
                    <DialogTitle>Map Library</DialogTitle>
                    <DialogDescription>
                        Browse folders and select maps with previews to add to the scene
                    </DialogDescription>
                </DialogHeader>

                <div className="flex flex-col gap-3 min-h-0 flex-1 overflow-hidden">
                    <div className="relative">
                        <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="Search maps…"
                            className="pl-8"
                        />
                    </div>

                    <div className="flex flex-wrap justify-between items-center gap-2">
                        <div className="flex flex-wrap gap-2">
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                    setParentFolder(null);
                                    setIsCreateFolderOpen(true);
                                }}
                                className="gap-2"
                            >
                                <FolderPlus className="h-4 w-4" />
                                New Folder
                            </Button>
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                    setUploadFolder(selectedFolder);
                                    setIsUploadOpen(true);
                                }}
                                className="gap-2"
                            >
                                <Upload className="h-4 w-4" />
                                Upload Maps
                            </Button>
                            {comfyEnabled && (
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => openGenerateDialog(null)}
                                    className="gap-2"
                                >
                                    <Sparkles className="h-4 w-4" />
                                    Generate map
                                </Button>
                            )}
                        </div>
                        <Button
                            size="sm"
                            disabled={selectedMapKeys.size === 0}
                            onClick={handleAddToScene}
                        >
                            Add to scene ({selectedMapKeys.size})
                        </Button>
                    </div>

                    <DndContext
                        sensors={sensors}
                        collisionDetection={closestCenter}
                        onDragStart={handleDragStart}
                        onDragOver={handleDragOver}
                        onDragEnd={handleDragEnd}
                        modifiers={[
                            ({ activatorEvent, transform }) => {
                                if (activatorEvent && 'clientX' in activatorEvent) {
                                    return {
                                        ...transform,
                                        x: transform.x - 20,
                                        y: transform.y - 10,
                                    };
                                }
                                return transform;
                            },
                        ]}
                    >
                        <div
                            ref={splitPaneRef}
                            className="flex min-h-0 flex-1 overflow-hidden"
                        >
                            <div
                                ref={setRootNodeRef}
                                style={{ width: sidebarWidth }}
                                className={cn(
                                    'shrink-0 border rounded-md p-2 overflow-y-auto',
                                    isRootOver
                                        ? 'bg-blue-500/20 border-blue-500'
                                        : 'border-zinc-800'
                                )}
                            >
                                <button
                                    type="button"
                                    className={cn(
                                        'w-full text-left text-sm rounded-md px-2 py-1.5 mb-1',
                                        selectedFolder === null
                                            ? 'bg-accent/30 ring-1 ring-border'
                                            : 'hover:bg-muted/50'
                                    )}
                                    onClick={() => setSelectedFolder(null)}
                                >
                                    All maps
                                </button>
                                {renderFolderTree(null, 0)}
                            </div>

                            <div
                                role="separator"
                                aria-orientation="vertical"
                                aria-label="Resize folder sidebar"
                                aria-valuenow={Math.round(sidebarWidth)}
                                aria-valuemin={SIDEBAR_MIN}
                                aria-valuemax={SIDEBAR_MAX}
                                tabIndex={0}
                                className={cn(
                                    'group relative w-2 shrink-0 cursor-col-resize',
                                    'flex items-stretch justify-center',
                                    isResizingSidebar && 'bg-primary/20'
                                )}
                                onPointerDown={(e) => {
                                    e.preventDefault();
                                    setIsResizingSidebar(true);
                                }}
                                onKeyDown={(e) => {
                                    if (e.key === 'ArrowLeft') {
                                        e.preventDefault();
                                        setSidebarWidth((w) => Math.max(SIDEBAR_MIN, w - 16));
                                    } else if (e.key === 'ArrowRight') {
                                        e.preventDefault();
                                        setSidebarWidth((w) => Math.min(SIDEBAR_MAX, w + 16));
                                    }
                                }}
                            >
                                <div
                                    className={cn(
                                        'w-px self-stretch bg-zinc-700 transition-colors',
                                        'group-hover:bg-zinc-400',
                                        isResizingSidebar && 'bg-primary'
                                    )}
                                />
                            </div>

                            <div className="flex-1 min-w-0 border border-zinc-800 rounded-md p-3 overflow-y-auto">
                                <p className="text-xs text-zinc-500 mb-3 truncate" title={folderLabel}>
                                    {folderLabel}
                                </p>
                                <SortableContext
                                    items={gridMaps.map((m) => mapKeyOf(m))}
                                    strategy={rectSortingStrategy}
                                >
                                    {gridMaps.length === 0 ? (
                                        <p className="text-sm text-zinc-500 py-8 text-center">
                                            No maps in this folder
                                        </p>
                                    ) : (
                                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
                                            {gridMaps.map((map) => (
                                                <SortableMapCard
                                                    key={mapKeyOf(map)}
                                                    map={map}
                                                    isSelected={selectedMapKeys.has(mapKeyOf(map))}
                                                    showFolderBreadcrumb={
                                                        Boolean(query) || folderHasOnlySubfolders
                                                    }
                                                    onToggleSelect={toggleMapSelection}
                                                    onRename={handleRenameMap}
                                                    onDelete={confirmDeleteMap}
                                                    onEditWithAi={
                                                        comfyEnabled
                                                            ? (m) =>
                                                                  openGenerateDialog({
                                                                      name: m.name,
                                                                      folder: m.folder,
                                                                  })
                                                            : undefined
                                                    }
                                                    thumbCacheBust={
                                                        thumbCacheBust[mapKeyOf(map)] ??
                                                        mapMtimes[mapKeyOf(map)]
                                                    }
                                                />
                                            ))}
                                        </div>
                                    )}
                                </SortableContext>
                            </div>
                        </div>

                        <DragOverlayWrapper>
                            <DragOverlay dropAnimation={dropAnimation} style={{ cursor: 'grabbing' }}>
                                {activeId && activeMap ? (
                                    <SortableMapCard
                                        map={activeMap}
                                        isSelected={false}
                                        onToggleSelect={() => {}}
                                        onRename={() => {}}
                                        onDelete={() => {}}
                                        dragOverlay
                                    />
                                ) : null}
                            </DragOverlay>
                        </DragOverlayWrapper>
                    </DndContext>
                </div>

                <DialogFooter>
                    <Button variant="outline" onClick={onClose}>
                        Close
                    </Button>
                </DialogFooter>
            </DialogContent>

            <Dialog open={isCreateFolderOpen} onOpenChange={setIsCreateFolderOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Create New Folder</DialogTitle>
                        <DialogDescription>Enter a name for the new folder</DialogDescription>
                    </DialogHeader>
                    <Input
                        value={newFolderName}
                        onChange={(e) => setNewFolderName(e.target.value)}
                        placeholder="Folder name"
                    />
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setIsCreateFolderOpen(false)}>
                            Cancel
                        </Button>
                        <Button onClick={handleCreateFolder}>Create</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <MapUploadDialog
                isOpen={isUploadOpen}
                onClose={() => setIsUploadOpen(false)}
                targetFolder={uploadFolder}
                onComplete={handleUploadComplete}
            />

            <MapGenerateDialog
                isOpen={isGenerateOpen}
                onClose={() => {
                    setIsGenerateOpen(false);
                    setGenerateSourceMap(null);
                }}
                targetFolder={selectedFolder}
                sourceMap={generateSourceMap}
                onComplete={handleGenerateComplete}
            />

            <Dialog open={isRenameFolderOpen} onOpenChange={setIsRenameFolderOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Rename Folder</DialogTitle>
                        <DialogDescription>
                            Enter a new name for “{folderToRename?.name}”
                        </DialogDescription>
                    </DialogHeader>
                    <Input
                        value={renameFolderName}
                        onChange={(e) => setRenameFolderName(e.target.value)}
                        placeholder="New folder name"
                    />
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setIsRenameFolderOpen(false)}>
                            Cancel
                        </Button>
                        <Button onClick={() => void handleRenameFolder()}>Rename</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
                <DialogContent className="sm:max-w-[425px]">
                    <DialogHeader>
                        <DialogTitle>Confirm Deletion</DialogTitle>
                        <DialogDescription>
                            {itemToDelete?.type === 'folder'
                                ? `Are you sure you want to delete the folder "${itemToDelete.name}" and all its contents?`
                                : `Are you sure you want to delete the map "${itemToDelete?.name}"? Any AI overlay layers stored with it will also be permanently deleted.`}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setDeleteConfirmOpen(false)}>
                            Cancel
                        </Button>
                        <Button variant="destructive" onClick={() => void executeDelete()}>
                            Delete
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </Dialog>
    );
};
