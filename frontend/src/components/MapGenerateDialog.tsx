'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
    cancelAiJob,
    estimateInpaintSeconds,
    formatComfyEta,
    generateMap,
    replaceMapFile,
} from '@/services/mapAi';
import { mapUrls } from '@/utils/mapUrls';
import { authService } from '@/services/auth';
import { useToast } from '@/components/ui/use-toast';
import { cn } from '@/lib/utils';

const STORAGE_KEY = 'spelltable.comfy.generate.prompts';

const PRESETS = [
    { id: 'dungeon', label: 'Dungeon', text: 'stone dungeon corridor, torch light, top-down battlemap' },
    { id: 'forest', label: 'Forest', text: 'forest clearing, dirt path, trees, top-down battlemap' },
    { id: 'tavern', label: 'Tavern', text: 'tavern interior, wooden floors, tables, top-down battlemap' },
    { id: 'winter', label: 'Winter', text: 'snowy outdoor village street, winter, top-down battlemap' },
];

const DEFAULT_NEGATIVE =
    'people, characters, text, watermark, logo, UI, isometric, perspective, blurry, low quality';

const SIZE_PRESETS = [
    { label: '1024²', w: 1024, h: 1024 },
    { label: '1536²', w: 1536, h: 1536 },
    { label: '2048²', w: 2048, h: 2048 },
    { label: '1536×1024', w: 1536, h: 1024 },
];

export interface GenerateSourceMap {
    name: string;
    folder?: string | null;
}

type GenMode = 'new' | 'refine';

/** Lower = keep more of the selected image. */
const REFINE_STRENGTH = [
    { id: 'light', label: 'Light', denoise: 0.28 },
    { id: 'medium', label: 'Medium', denoise: 0.38 },
    { id: 'strong', label: 'Strong', denoise: 0.55 },
] as const;

type RefineStrengthId = (typeof REFINE_STRENGTH)[number]['id'];

type SessionVersion = {
    id: string;
    prompt: string;
    mode: 'new' | 'refine' | 'original';
    blobUrl: string;
    blob: Blob;
    filename: string;
    folder: string;
};

interface MapGenerateDialogProps {
    isOpen: boolean;
    onClose: () => void;
    targetFolder?: string | null;
    /** When set, dialog edits this library map with prompts (img2img). */
    sourceMap?: GenerateSourceMap | null;
    onComplete: (result: { filename: string; folder?: string }) => void;
}

function newVersionId(): string {
    return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

async function fetchMapBlob(folder: string | null | undefined, filename: string): Promise<Blob> {
    const url = mapUrls(folder, filename).original;
    const res = await fetch(`${url}?v=${Date.now()}`, {
        headers: { ...authService.getAuthHeader() },
    });
    if (!res.ok) throw new Error('Failed to load map image');
    return res.blob();
}

export const MapGenerateDialog: React.FC<MapGenerateDialogProps> = ({
    isOpen,
    onClose,
    targetFolder = null,
    sourceMap = null,
    onComplete,
}) => {
    const { toast } = useToast();
    const [prompt, setPrompt] = useState('');
    const [negative, setNegative] = useState(DEFAULT_NEGATIVE);
    const [width, setWidth] = useState(1024);
    const [height, setHeight] = useState(1024);
    const [seed, setSeed] = useState('');
    const [randomSeed, setRandomSeed] = useState(true);
    const [busy, setBusy] = useState(false);
    const [etaTotalSec, setEtaTotalSec] = useState<number | null>(null);
    const [etaStartedAt, setEtaStartedAt] = useState<number | null>(null);
    const [nowTick, setNowTick] = useState(() => Date.now());
    const [versions, setVersions] = useState<SessionVersion[]>([]);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [lastWrittenId, setLastWrittenId] = useState<string | null>(null);
    const [workingFilename, setWorkingFilename] = useState<string | null>(null);
    const [workingFolder, setWorkingFolder] = useState<string | null>(null);
    const [mode, setMode] = useState<GenMode>('new');
    const [refineStrength, setRefineStrength] = useState<RefineStrengthId>('light');
    const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);
    const [confirmIntent, setConfirmIntent] = useState<'discard' | 'done'>('discard');
    const abortRef = useRef<AbortController | null>(null);
    const versionsRef = useRef<SessionVersion[]>([]);
    useEffect(() => {
        versionsRef.current = versions;
    }, [versions]);

    const editingExisting = Boolean(sourceMap?.name);
    const selected = versions.find((v) => v.id === selectedId) ?? null;
    const hasHistory = versions.length > 0;
    const showModeToggle = hasHistory;

    const clearSession = useCallback(() => {
        for (const v of versionsRef.current) {
            URL.revokeObjectURL(v.blobUrl);
        }
        setVersions([]);
        setSelectedId(null);
        setLastWrittenId(null);
        setWorkingFilename(null);
        setWorkingFolder(null);
        setMode('new');
        setConfirmCloseOpen(false);
    }, []);

    const endBusy = () => {
        setBusy(false);
        setEtaTotalSec(null);
        setEtaStartedAt(null);
        abortRef.current = null;
    };

    const appendVersion = (v: SessionVersion) => {
        setVersions((prev) => [...prev, v]);
        setSelectedId(v.id);
        setLastWrittenId(v.id);
        setWorkingFilename(v.filename);
        setWorkingFolder(v.folder || null);
    };

    useEffect(() => {
        if (!isOpen) {
            void (async () => {
                clearSession();
                endBusy();
            })();
            return;
        }

        let cancelled = false;
        void (async () => {
            try {
                const raw = localStorage.getItem(STORAGE_KEY);
                if (raw) {
                    const saved = JSON.parse(raw) as { prompt?: string; negative?: string };
                    if (saved.prompt && !sourceMap) setPrompt(saved.prompt);
                    if (saved.negative != null) setNegative(saved.negative);
                }
            } catch {
                /* ignore */
            }

            const folder = sourceMap?.folder ?? targetFolder ?? null;
            setWorkingFolder(folder);

            if (sourceMap?.name) {
                setWorkingFilename(sourceMap.name);
                setMode('refine');
                setPrompt((prev) => prev || 'top-down battlemap, improve detail, keep layout');
                (async () => {
                    try {
                        const blob = await fetchMapBlob(sourceMap.folder, sourceMap.name);
                        if (cancelled) return;
                        const blobUrl = URL.createObjectURL(blob);
                        const original: SessionVersion = {
                            id: newVersionId(),
                            prompt: '(original)',
                            mode: 'original',
                            blob,
                            blobUrl,
                            filename: sourceMap.name,
                            folder: sourceMap.folder || '',
                        };
                        setVersions([original]);
                        setSelectedId(original.id);
                        setLastWrittenId(original.id);
                    } catch (e) {
                        if (!cancelled) {
                            toast({
                                title: 'Could not load map',
                                description: e instanceof Error ? e.message : 'Unknown error',
                                variant: 'destructive',
                            });
                        }
                    }
                })();
            } else {
                setWorkingFilename(null);
                setMode('new');
                setVersions([]);
                setSelectedId(null);
                setLastWrittenId(null);
            }
        })();

        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, sourceMap?.name, sourceMap?.folder, targetFolder]);

    useEffect(() => {
        if (!busy || etaTotalSec == null) return;
        const id = window.setInterval(() => setNowTick(Date.now()), 1000);
        return () => window.clearInterval(id);
    }, [busy, etaTotalSec]);

    const remainingSec =
        busy && etaTotalSec != null && etaStartedAt != null
            ? Math.max(0, Math.ceil(etaTotalSec - (nowTick - etaStartedAt) / 1000))
            : null;

    const persistPrompts = (p: string, n: string) => {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify({ prompt: p, negative: n }));
        } catch {
            /* ignore */
        }
    };

    const appendPreset = (text: string) => {
        setPrompt((prev) => (prev.trim() ? `${prev.trim()}, ${text}` : text));
    };

    const ensureDiskMatchesSelected = async (
        version: SessionVersion,
        signal?: AbortSignal
    ): Promise<void> => {
        if (version.id === lastWrittenId) return;
        await replaceMapFile(version.blob, version.filename, version.folder || null, signal);
        setLastWrittenId(version.id);
        onComplete({
            filename: version.filename,
            folder: version.folder || undefined,
        });
    };

    const requestClose = (intent: 'discard' | 'done' = 'discard') => {
        if (busy) return;
        if (!hasHistory) {
            clearSession();
            onClose();
            return;
        }
        setConfirmIntent(intent);
        setConfirmCloseOpen(true);
    };

    const handleDialogOpenChange = (open: boolean) => {
        if (open) return;
        if (busy) return;
        requestClose('discard');
    };

    const confirmDiscardClose = () => {
        setConfirmCloseOpen(false);
        clearSession();
        onClose();
    };

    const confirmDoneClose = async () => {
        if (!selected) {
            confirmDiscardClose();
            return;
        }
        setBusy(true);
        try {
            await ensureDiskMatchesSelected(selected);
            onComplete({
                filename: selected.filename,
                folder: selected.folder || undefined,
            });
            setConfirmCloseOpen(false);
            clearSession();
            onClose();
        } catch (e) {
            toast({
                title: 'Could not save selected version',
                description: e instanceof Error ? e.message : 'Unknown error',
                variant: 'destructive',
            });
        } finally {
            endBusy();
        }
    };

    const handleAbort = async () => {
        abortRef.current?.abort();
        try {
            await cancelAiJob();
        } catch {
            /* best-effort */
        }
        toast({ title: 'Generation aborted' });
        endBusy();
    };

    const handleGenerate = async () => {
        if (!prompt.trim() || busy) return;
        persistPrompts(prompt, negative);

        const effectiveMode: GenMode =
            !workingFilename || !hasHistory ? 'new' : mode;
        const isRefine = effectiveMode === 'refine' && Boolean(workingFilename) && Boolean(selected);

        const eta = estimateInpaintSeconds(
            isRefine ? Math.min(width, 1280) : width,
            isRefine ? Math.min(height, 1280) : height
        );
        setBusy(true);
        setEtaTotalSec(eta);
        setEtaStartedAt(Date.now());
        setNowTick(Date.now());
        const ac = new AbortController();
        abortRef.current = ac;

        try {
            if (isRefine && selected) {
                await ensureDiskMatchesSelected(selected, ac.signal);
            }

            const folder = workingFolder ?? targetFolder ?? null;
            const filenameForReplace =
                workingFilename || (editingExisting ? sourceMap?.name ?? null : null);

            const strength =
                REFINE_STRENGTH.find((s) => s.id === refineStrength) ?? REFINE_STRENGTH[0];
            const result = await generateMap(
                {
                    prompt: prompt.trim(),
                    negative: negative.trim() || null,
                    width,
                    height,
                    seed: randomSeed || !seed ? null : Number(seed),
                    folder,
                    sourceName: isRefine ? filenameForReplace : null,
                    // Replace in place when we already have a working file (new or refine).
                    filename: filenameForReplace,
                    denoise: isRefine ? strength.denoise : null,
                },
                ac.signal
            );

            const blob = await fetchMapBlob(result.folder || null, result.filename);
            if (ac.signal.aborted) return;
            const blobUrl = URL.createObjectURL(blob);
            const version: SessionVersion = {
                id: newVersionId(),
                prompt: prompt.trim(),
                mode: isRefine ? 'refine' : 'new',
                blob,
                blobUrl,
                filename: result.filename,
                folder: result.folder || '',
            };
            appendVersion(version);
            if (!isRefine && hasHistory) {
                // Stay on generate-new after a fresh replace unless user switches.
                setMode('new');
            } else if (isRefine) {
                setMode('refine');
            } else {
                // First create → default next action to refine.
                setMode('refine');
            }

            toast({
                title: isRefine ? 'Map refined' : 'Map generated',
                description: `Saved ${result.filename}`,
            });
            onComplete({
                filename: result.filename,
                folder: result.folder || undefined,
            });
        } catch (e) {
            if (ac.signal.aborted || (e instanceof DOMException && e.name === 'AbortError')) {
                return;
            }
            toast({
                title: 'Generate failed',
                description: e instanceof Error ? e.message : 'Unknown error',
                variant: 'destructive',
            });
        } finally {
            if (!ac.signal.aborted) endBusy();
        }
    };

    const selectVersion = (v: SessionVersion) => {
        if (busy) return;
        setSelectedId(v.id);
        if (v.mode !== 'original' && v.prompt && v.prompt !== '(original)') {
            setPrompt(v.prompt);
        }
    };

    const primaryLabel = !hasHistory
        ? 'Generate'
        : mode === 'new'
          ? 'Generate new'
          : 'Refine selected';

    return (
        <>
            <Dialog open={isOpen} onOpenChange={handleDialogOpenChange}>
                <DialogContent
                    className="sm:max-w-xl max-h-[90vh] overflow-y-auto"
                    onPointerDownOutside={(e) => {
                        if (busy || hasHistory) {
                            e.preventDefault();
                            if (!busy && hasHistory) requestClose('discard');
                        }
                    }}
                    onEscapeKeyDown={(e) => {
                        if (busy || hasHistory) {
                            e.preventDefault();
                            if (!busy && hasHistory) requestClose('discard');
                        }
                    }}
                    onInteractOutside={(e) => {
                        if (busy || hasHistory) {
                            e.preventDefault();
                            if (!busy && hasHistory) requestClose('discard');
                        }
                    }}
                >
                    <DialogHeader>
                        <DialogTitle>
                            {editingExisting ? 'Edit map with AI' : 'Generate map'}
                        </DialogTitle>
                        <DialogDescription>
                            {editingExisting
                                ? `Edit “${sourceMap?.name}”. Refine the selected version or generate a completely new image (replaces the file). History is kept until you Done or close.`
                                : `Create a battle map with ComfyUI${
                                      targetFolder ? ` into “${targetFolder}”` : ' (library root)'
                                  }. Use history to go back; Done keeps the selected version.`}
                        </DialogDescription>
                    </DialogHeader>

                    <div className="space-y-3">
                        {selected && (
                            <div className="space-y-1.5">
                                <Label>Preview</Label>
                                <div className="relative overflow-hidden rounded-md border border-border bg-black/40">
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                        src={selected.blobUrl}
                                        alt={selected.filename}
                                        className="mx-auto max-h-[280px] w-full object-contain"
                                    />
                                    {busy && (
                                        <div className="absolute inset-0 flex items-center justify-center bg-black/50 text-xs text-amber-100">
                                            Updating…
                                        </div>
                                    )}
                                </div>
                                <p
                                    className="truncate text-xs text-muted-foreground"
                                    title={selected.filename}
                                >
                                    {selected.filename}
                                    {selected.mode === 'original' ? ' · original' : ''}
                                </p>
                            </div>
                        )}

                        {versions.length > 0 && (
                            <div className="space-y-1.5">
                                <Label>History</Label>
                                <div className="flex gap-2 overflow-x-auto pb-1">
                                    {versions.map((v, i) => (
                                        <button
                                            key={v.id}
                                            type="button"
                                            disabled={busy}
                                            onClick={() => selectVersion(v)}
                                            className={cn(
                                                'relative h-16 w-16 shrink-0 overflow-hidden rounded border bg-black/40',
                                                selectedId === v.id
                                                    ? 'border-primary ring-1 ring-primary'
                                                    : 'border-border hover:border-zinc-500'
                                            )}
                                            title={
                                                v.mode === 'original'
                                                    ? 'Original'
                                                    : v.prompt.slice(0, 80)
                                            }
                                        >
                                            {/* eslint-disable-next-line @next/next/no-img-element */}
                                            <img
                                                src={v.blobUrl}
                                                alt={`Version ${i}`}
                                                className="h-full w-full object-cover"
                                            />
                                            <span className="absolute bottom-0 inset-x-0 bg-black/60 text-[9px] text-center text-zinc-100 py-0.5">
                                                {v.mode === 'original' ? 'Orig' : i}
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}

                        {showModeToggle && (
                            <div className="space-y-1.5">
                                <Label>Next run</Label>
                                <div className="flex flex-wrap gap-1.5">
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant={mode === 'refine' ? 'default' : 'outline'}
                                        className="h-7 text-xs"
                                        disabled={busy}
                                        onClick={() => setMode('refine')}
                                    >
                                        Refine selected
                                    </Button>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant={mode === 'new' ? 'default' : 'outline'}
                                        className="h-7 text-xs"
                                        disabled={busy}
                                        onClick={() => setMode('new')}
                                    >
                                        Generate new (replace)
                                    </Button>
                                </div>
                                <p className="text-[11px] text-muted-foreground">
                                    {mode === 'refine'
                                        ? 'Soft edit of the selected image. Short prompts like “add a boat in the river” work best with Light strength.'
                                        : 'Text-to-image from scratch; overwrites the library file. Older versions stay in history.'}
                                </p>
                                {mode === 'refine' && (
                                    <div className="flex flex-wrap gap-1.5 pt-1">
                                        {REFINE_STRENGTH.map((s) => (
                                            <Button
                                                key={s.id}
                                                type="button"
                                                size="sm"
                                                variant={
                                                    refineStrength === s.id
                                                        ? 'default'
                                                        : 'outline'
                                                }
                                                className="h-7 text-xs"
                                                disabled={busy}
                                                onClick={() => setRefineStrength(s.id)}
                                            >
                                                {s.label}
                                            </Button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="space-y-1.5">
                            <Label htmlFor="gen-prompt">Prompt</Label>
                            <textarea
                                id="gen-prompt"
                                className="w-full min-h-[96px] rounded-md border border-input bg-background px-3 py-2 text-sm"
                                value={prompt}
                                onChange={(e) => setPrompt(e.target.value)}
                                placeholder="top-down dnd battlemap, …"
                                disabled={busy}
                            />
                            <div className="flex flex-wrap gap-1.5">
                                {PRESETS.map((p) => (
                                    <Button
                                        key={p.id}
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="h-7 text-xs"
                                        disabled={busy}
                                        onClick={() => appendPreset(p.text)}
                                    >
                                        {p.label}
                                    </Button>
                                ))}
                            </div>
                        </div>

                        <div className="space-y-1.5">
                            <Label htmlFor="gen-neg">Negative prompt</Label>
                            <textarea
                                id="gen-neg"
                                className="w-full min-h-[64px] rounded-md border border-input bg-background px-3 py-2 text-sm"
                                value={negative}
                                onChange={(e) => setNegative(e.target.value)}
                                disabled={busy}
                            />
                        </div>

                        {!editingExisting && !workingFilename && (
                            <div className="space-y-1.5">
                                <Label>Size</Label>
                                <div className="flex flex-wrap gap-1.5">
                                    {SIZE_PRESETS.map((s) => (
                                        <Button
                                            key={s.label}
                                            type="button"
                                            variant={
                                                width === s.w && height === s.h
                                                    ? 'default'
                                                    : 'outline'
                                            }
                                            size="sm"
                                            className="h-7 text-xs"
                                            disabled={busy}
                                            onClick={() => {
                                                setWidth(s.w);
                                                setHeight(s.h);
                                            }}
                                        >
                                            {s.label}
                                        </Button>
                                    ))}
                                </div>
                            </div>
                        )}

                        <div className="flex items-end gap-2">
                            <div className="flex-1 space-y-1.5">
                                <Label htmlFor="gen-seed">Seed</Label>
                                <Input
                                    id="gen-seed"
                                    type="number"
                                    value={seed}
                                    disabled={busy || randomSeed}
                                    onChange={(e) => setSeed(e.target.value)}
                                />
                            </div>
                            <label className="flex items-center gap-2 text-sm pb-2 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={randomSeed}
                                    disabled={busy}
                                    onChange={(e) => setRandomSeed(e.target.checked)}
                                />
                                Random
                            </label>
                        </div>
                    </div>

                    <DialogFooter className="gap-2 sm:justify-between">
                        {busy ? (
                            <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                <p className="text-xs text-amber-600 dark:text-amber-200/90">
                                    Generating…
                                    {remainingSec != null && etaTotalSec != null
                                        ? ` ${formatComfyEta(etaTotalSec, remainingSec)}`
                                        : ''}
                                </p>
                                <Button
                                    variant="destructive"
                                    onClick={() => void handleAbort()}
                                >
                                    Abort
                                </Button>
                            </div>
                        ) : (
                            <>
                                <Button
                                    variant="outline"
                                    onClick={() => requestClose('done')}
                                >
                                    Done
                                </Button>
                                <Button
                                    onClick={() => void handleGenerate()}
                                    disabled={!prompt.trim()}
                                >
                                    {primaryLabel}
                                </Button>
                            </>
                        )}
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog
                open={confirmCloseOpen}
                onOpenChange={(open) => !busy && setConfirmCloseOpen(open)}
            >
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>
                            {confirmIntent === 'done' ? 'Finish and close?' : 'Close generate session?'}
                        </DialogTitle>
                        <DialogDescription>
                            {confirmIntent === 'done'
                                ? 'The selected history version will be written to the library file. Session history is discarded after close.'
                                : 'Closing discards this session’s history. The library file stays as last written until you Done with a selected version.'}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            disabled={busy}
                            onClick={() => setConfirmCloseOpen(false)}
                        >
                            Keep editing
                        </Button>
                        {confirmIntent === 'done' ? (
                            <Button
                                disabled={busy}
                                onClick={() => void confirmDoneClose()}
                            >
                                {busy ? 'Saving…' : 'Save selected & close'}
                            </Button>
                        ) : (
                            <Button
                                variant="destructive"
                                disabled={busy}
                                onClick={confirmDiscardClose}
                            >
                                Close anyway
                            </Button>
                        )}
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
};
