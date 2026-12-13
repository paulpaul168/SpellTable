'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { getApiUrl } from '@/utils/api';
import { authService } from '@/services/auth';
import { toast } from '@/components/ui/use-toast';
import { cn } from '@/lib/utils';
import {
    deletePortrait,
    listPortraits,
    mapPortraitUrl,
    type PortraitItem,
} from '@/services/portraits';
import {
    findBestPortraitMatch,
    scorePortraitMatch,
} from '@/utils/portraitMatch';
import { Trash2 } from 'lucide-react';

interface FolderItem {
    name: string;
    path: string;
    parent?: string | null;
}

interface PlayerPortraitDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onApplied: (imagePath: string) => void;
    /** When set, highlight / prefer filename matches for this player. */
    playerName?: string;
}

export function PlayerPortraitDialog({
    open,
    onOpenChange,
    onApplied,
    playerName = '',
}: PlayerPortraitDialogProps) {
    const [folders, setFolders] = useState<FolderItem[]>([]);
    const [folder, setFolder] = useState('');
    const [portraits, setPortraits] = useState<PortraitItem[]>([]);
    const [allPortraits, setAllPortraits] = useState<PortraitItem[]>([]);
    const [foldersWithPortraits, setFoldersWithPortraits] = useState<Set<string>>(
        new Set()
    );
    const [loading, setLoading] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [portraitToDelete, setPortraitToDelete] = useState<PortraitItem | null>(
        null
    );
    const [deleting, setDeleting] = useState(false);

    const bestMatch = useMemo(
        () =>
            playerName.trim()
                ? findBestPortraitMatch(playerName, allPortraits)
                : null,
        [playerName, allPortraits]
    );

    const folderOptions = useMemo(() => {
        const sorted = [...folders].sort((a, b) => {
            const aHas = foldersWithPortraits.has(a.path) ? 0 : 1;
            const bHas = foldersWithPortraits.has(b.path) ? 0 : 1;
            if (aHas !== bHas) return aHas - bHas;
            return a.path.toLowerCase().localeCompare(b.path.toLowerCase());
        });
        return sorted;
    }, [folders, foldersWithPortraits]);

    const loadFolders = useCallback(async () => {
        const response = await fetch(`${getApiUrl()}/maps/folders`, {
            headers: { ...authService.getAuthHeader() },
        });
        if (!response.ok) throw new Error('Failed to list folders');
        const data = (await response.json()) as { folders: FolderItem[] };
        return data.folders || [];
    }, []);

    const refreshPortraits = useCallback(async (folderPath: string) => {
        setLoading(true);
        try {
            const [all, forFolder] = await Promise.all([
                listPortraits(),
                folderPath ? listPortraits(folderPath) : Promise.resolve([]),
            ]);
            setAllPortraits(all);
            setPortraits(forFolder);
            setFoldersWithPortraits(
                new Set(all.map((p) => p.folder).filter(Boolean))
            );
            return { all, forFolder };
        } finally {
            setLoading(false);
        }
    }, []);

    const [prevOpen, setPrevOpen] = useState(open);
    if (prevOpen !== open) {
        setPrevOpen(open);
        if (!open) {
            setFolder('');
            setPortraits([]);
            setAllPortraits([]);
        }
    }

    useEffect(() => {
        if (!open) return;

        void (async () => {
            try {
                const folderList = await loadFolders();
                setFolders(folderList);

                const { all } = await refreshPortraits('');
                const match = playerName.trim()
                    ? findBestPortraitMatch(playerName, all)
                    : null;

                const initial =
                    match?.folder ||
                    folderList.find((f) => f.path === 'CoS')?.path ||
                    folderList[0]?.path ||
                    '';
                setFolder(initial);
                if (initial) {
                    await refreshPortraits(initial);
                }
            } catch (error) {
                toast({
                    title: 'Could not load folders',
                    description:
                        error instanceof Error
                            ? error.message
                            : 'Failed to open portrait picker',
                    variant: 'destructive',
                });
            }
        })();
    }, [open, loadFolders, refreshPortraits, playerName]);

    useEffect(() => {
        if (!open || !folder) return;
        void (async () => {
            await refreshPortraits(folder);
        })();
    }, [folder]); // eslint-disable-line react-hooks/exhaustive-deps -- only reload when folder changes

    const sortedPortraits = useMemo(() => {
        if (!playerName.trim()) return portraits;
        return [...portraits].sort((a, b) => {
            const sa = scorePortraitMatch(playerName, a.name);
            const sb = scorePortraitMatch(playerName, b.name);
            if (sb !== sa) return sb - sa;
            return a.name.localeCompare(b.name);
        });
    }, [portraits, playerName]);

    const handleUpload = async (file: File | null) => {
        if (!file || !folder) return;
        setUploading(true);
        try {
            const form = new FormData();
            form.append('file', file);
            const renameTo = playerName.trim();
            if (renameTo) {
                form.append('character_name', renameTo);
            }
            const response = await fetch(
                `${getApiUrl()}/maps/portraits/${encodeURI(folder)}`,
                {
                    method: 'POST',
                    headers: { ...authService.getAuthHeader() },
                    body: form,
                }
            );
            if (!response.ok) {
                const err = await response.json().catch(() => ({}));
                throw new Error(err.detail || 'Upload failed');
            }
            const data = (await response.json()) as { path: string; name: string };
            onApplied(data.path);
            onOpenChange(false);
            toast({
                title: 'Portrait set',
                description: renameTo
                    ? `Saved as ${data.name}`
                    : data.path,
            });
        } catch (error) {
            toast({
                title: 'Upload failed',
                description:
                    error instanceof Error ? error.message : 'Could not upload',
                variant: 'destructive',
            });
        } finally {
            setUploading(false);
        }
    };

    const applyBestMatch = () => {
        if (!bestMatch) {
            toast({
                title: 'No match',
                description: `No portrait filename matches “${playerName}”.`,
                variant: 'destructive',
            });
            return;
        }
        onApplied(bestMatch.path);
        onOpenChange(false);
        toast({
            title: 'Portrait matched',
            description: bestMatch.name,
        });
    };

    const handleDeleteConfirmed = async () => {
        if (!portraitToDelete) return;
        setDeleting(true);
        try {
            await deletePortrait(portraitToDelete.path);
            toast({
                title: 'Portrait deleted',
                description: portraitToDelete.name,
            });
            setPortraitToDelete(null);
            if (folder) {
                await refreshPortraits(folder);
            }
        } catch (error) {
            toast({
                title: 'Delete failed',
                description:
                    error instanceof Error ? error.message : 'Could not delete',
                variant: 'destructive',
            });
        } finally {
            setDeleting(false);
        }
    };

    return (
        <>
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>Set player portrait</DialogTitle>
                    <DialogDescription>
                        Pick a campaign folder. Images live in{' '}
                        <code className="text-xs">
                            maps/{folder || '<folder>'}/portraits/
                        </code>{' '}
                        (the portraits folder is hidden from the map library).
                        {playerName.trim()
                            ? ` Matching filenames for “${playerName}” are highlighted.`
                            : null}
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-3">
                    <div className="space-y-1.5">
                        <Label>Campaign folder</Label>
                        <Select
                            value={folder}
                            onValueChange={setFolder}
                            disabled={folderOptions.length === 0}
                        >
                            <SelectTrigger>
                                <SelectValue placeholder="Select folder" />
                            </SelectTrigger>
                            <SelectContent>
                                {folderOptions.map((f) => (
                                    <SelectItem key={f.path} value={f.path}>
                                        {foldersWithPortraits.has(f.path)
                                            ? `${f.path}/portraits/`
                                            : f.path}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        {folder ? (
                            <p className="text-xs text-muted-foreground">
                                Looking in{' '}
                                <code className="text-[11px]">
                                    maps/{folder}/portraits/
                                </code>
                            </p>
                        ) : null}
                    </div>

                    <div className="flex flex-wrap gap-2">
                        {playerName.trim() && (
                            <Button
                                type="button"
                                variant="secondary"
                                disabled={!bestMatch}
                                onClick={applyBestMatch}
                            >
                                Use name match
                                {bestMatch ? ` (${bestMatch.name})` : ''}
                            </Button>
                        )}
                        <Button
                            type="button"
                            variant="default"
                            disabled={!folder || uploading}
                            asChild
                        >
                            <label className="cursor-pointer">
                                {uploading ? 'Uploading…' : 'Upload & apply'}
                                <input
                                    type="file"
                                    accept="image/png,image/jpeg,image/webp,image/gif"
                                    className="hidden"
                                    disabled={!folder || uploading}
                                    onChange={(e) => {
                                        const file = e.target.files?.[0] ?? null;
                                        void handleUpload(file);
                                        e.target.value = '';
                                    }}
                                />
                            </label>
                        </Button>
                    </div>

                    {loading ? (
                        <p className="text-sm text-muted-foreground">Loading…</p>
                    ) : sortedPortraits.length > 0 ? (
                        <div className="grid max-h-64 grid-cols-3 gap-2 overflow-y-auto">
                            {sortedPortraits.map((p) => {
                                const score = playerName.trim()
                                    ? scorePortraitMatch(playerName, p.name)
                                    : 0;
                                const isBest = bestMatch?.path === p.path;
                                return (
                                    <div
                                        key={p.path}
                                        className={cn(
                                            'relative overflow-hidden rounded-md border border-border',
                                            score > 0 && 'border-primary/60',
                                            isBest && 'ring-2 ring-primary'
                                        )}
                                    >
                                        <button
                                            type="button"
                                            className={cn(
                                                'block w-full',
                                                'hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
                                            )}
                                            onClick={() => {
                                                onApplied(p.path);
                                                onOpenChange(false);
                                                toast({
                                                    title: 'Portrait set',
                                                    description: p.name,
                                                });
                                            }}
                                        >
                                            {/* eslint-disable-next-line @next/next/no-img-element */}
                                            <img
                                                src={mapPortraitUrl(p.path)}
                                                alt={p.name}
                                                className="h-24 w-full object-cover"
                                            />
                                        </button>
                                        <Button
                                            type="button"
                                            size="icon"
                                            variant="destructive"
                                            className="absolute right-1 top-1 h-7 w-7"
                                            title={`Delete ${p.name}`}
                                            onClick={(e) => {
                                                e.preventDefault();
                                                e.stopPropagation();
                                                setPortraitToDelete(p);
                                            }}
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </Button>
                                    </div>
                                );
                            })}
                        </div>
                    ) : (
                        <p className="text-sm text-muted-foreground">
                            {folder
                                ? `No images in maps/${folder}/portraits/ yet. Use Upload & apply (e.g. Lyndon.png).`
                                : 'Select a campaign folder first.'}
                        </p>
                    )}
                </div>
            </DialogContent>
        </Dialog>

            <Dialog
                open={Boolean(portraitToDelete)}
                onOpenChange={(nextOpen) => {
                    if (!nextOpen && !deleting) setPortraitToDelete(null);
                }}
            >
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>Delete portrait</DialogTitle>
                        <DialogDescription>
                            Delete “{portraitToDelete?.name}” from{' '}
                            <code className="text-xs">
                                maps/{portraitToDelete?.folder}/portraits/
                            </code>
                            ? This cannot be undone.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="gap-2 sm:gap-0">
                        <Button
                            type="button"
                            variant="outline"
                            disabled={deleting}
                            onClick={() => setPortraitToDelete(null)}
                        >
                            Cancel
                        </Button>
                        <Button
                            type="button"
                            variant="destructive"
                            disabled={deleting}
                            onClick={() => void handleDeleteConfirmed()}
                        >
                            {deleting ? 'Deleting…' : 'Delete'}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
