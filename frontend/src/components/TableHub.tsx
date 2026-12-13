'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    ChevronLeft,
    Maximize2,
    Minimize2,
    SkipForward,
} from 'lucide-react';
import type { InitiativeEntry, Scene, TableDisplay } from '@/types/map';
import { InitiativeViewerPanel } from '@/components/InitiativeViewerPanel';
import { AuthedImage } from '@/components/AuthedImage';
import { ViewerPlayArea } from '@/components/ViewerPlayArea';
import { RippleViewer } from '@/components/RippleViewer';
import { Button } from '@/components/ui/button';
import { websocketService } from '@/services/websocket';
import { monsterImageUrl } from '@/services/monster_service';
import { getApiUrl } from '@/utils/api';
import { cn } from '@/lib/utils';
import { toast } from '@/components/ui/use-toast';

/** Public URL for table hub handouts (no auth). */
function tableHandoutUrl(path: string): string {
    const relative = path.replace(/^table_handouts\//, '');
    return `${getApiUrl()}/scenes/table-handout-image/${encodeURI(relative)}`;
}

function sceneImageUrl(path: string): string {
    return `${getApiUrl()}/scenes/image/${encodeURI(path)}`;
}

function mapFileUrl(path: string): string {
    return `${getApiUrl()}/maps/file/${encodeURI(path)}`;
}

/** Resolve combatant art for the table hub (public URLs). */
export function combatantArtUrl(entry: InitiativeEntry): string | null {
    if (!entry.imagePath) return null;
    if (entry.imageSource === 'map') {
        return mapFileUrl(entry.imagePath);
    }
    return monsterImageUrl(entry.imagePath);
}

function SpellSlotPips({ entry }: { entry: InitiativeEntry }) {
    const maxima = entry.spellSlotMaximum;
    if (!maxima?.some((n) => n > 0)) return null;
    const expended = entry.spellSlotsExpended ?? [];
    return (
        <div className="mt-4 space-y-2">
            <p className="text-sm font-medium text-muted-foreground">Spell slots</p>
            <div className="flex flex-wrap gap-3">
                {maxima.map((max, tier) => {
                    if (!max) return null;
                    const used = expended[tier] ?? 0;
                    const left = Math.max(0, max - used);
                    return (
                        <div key={tier} className="flex items-center gap-1.5">
                            <span className="text-xs tabular-nums text-muted-foreground">
                                {tier + 1}
                            </span>
                            <div className="flex gap-1">
                                {Array.from({ length: max }, (_, i) => (
                                    <span
                                        key={i}
                                        className={cn(
                                            'h-3 w-3 rounded-full border',
                                            i < left
                                                ? 'border-sky-400 bg-sky-500'
                                                : 'border-muted-foreground/40 bg-transparent'
                                        )}
                                    />
                                ))}
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

interface TableHubProps {
    scene: Scene;
    connectionStatus: string;
    /** DM blanked the presentation — black out the whole hub. */
    isBlanked?: boolean;
    /** DM rotated the presentation 180° for a shared screen. */
    isRotated?: boolean;
}

export function TableHub({
    scene,
    connectionStatus,
    isBlanked = false,
    isRotated = false,
}: TableHubProps) {
    const [focusedId, setFocusedId] = useState<string | null>(null);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const playAreaRef = useRef<HTMLDivElement>(null);
    const tableDisplay: TableDisplay = scene.tableDisplay ?? {};
    const handout = tableDisplay.handout ?? null;
    const autoShow = Boolean(tableDisplay.autoShowMonsterArt);
    /** Eye toggle on initiative panel; when false, hub shows handout or live map. */
    const showCurrentPlayer = scene.showCurrentPlayer ?? true;
    const showMapStage = !showCurrentPlayer && !handout?.path;

    const entries = useMemo(() => scene.initiativeOrder ?? [], [scene.initiativeOrder]);
    const currentEntry = useMemo(
        () => entries.find((e) => e.isCurrentTurn && !e.isKilled),
        [entries]
    );
    const focusedEntry = useMemo(
        () => entries.find((e) => e.id === focusedId) ?? null,
        [entries, focusedId]
    );

    const gridCellsX = scene.gridSettings?.gridCellsX || 32;
    const gridCellsY = scene.gridSettings?.gridCellsY || 18;
    const playAreaAspect = `${gridCellsX} / ${gridCellsY}`;

    useEffect(() => {
        const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
        document.addEventListener('fullscreenchange', onFs);
        return () => document.removeEventListener('fullscreenchange', onFs);
    }, []);

    // Clear focus when that combatant leaves the order, is hidden from players,
    // or the hub is blanked
    if (focusedId) {
        const focused = entries.find((e) => e.id === focusedId);
        if (!showCurrentPlayer || !focused || focused.hiddenFromPlayers) {
            setFocusedId(null);
        }
    }

    const toggleFullscreen = useCallback(async () => {
        try {
            if (document.fullscreenElement) {
                await document.exitFullscreen();
                return;
            }
            const root = document.documentElement;
            if (!root.requestFullscreen) {
                toast({
                    title: 'Fullscreen unavailable',
                    description: 'This browser does not support the Fullscreen API.',
                    variant: 'destructive',
                });
                return;
            }
            await root.requestFullscreen();
        } catch {
            toast({
                title: 'Fullscreen failed',
                description: 'Could not enter fullscreen. Try again from a tap.',
                variant: 'destructive',
            });
        }
    }, []);

    const media = useMemo(() => {
        if (handout?.path) {
            const isPublicHandout =
                handout.path.replace(/\\/g, '/').startsWith('table_handouts/');
            return {
                kind: 'handout' as const,
                title: handout.name?.trim() || 'Handout',
                url: isPublicHandout
                    ? tableHandoutUrl(handout.path)
                    : sceneImageUrl(handout.path),
                entry: null as InitiativeEntry | null,
                publicUrl: isPublicHandout,
            };
        }
        // Eye off: map stage handles the rest
        if (!showCurrentPlayer) {
            return {
                kind: 'idle' as const,
                title: '',
                url: null as string | null,
                entry: null as InitiativeEntry | null,
                publicUrl: false,
            };
        }
        const visibleFocused =
            focusedEntry && !focusedEntry.hiddenFromPlayers
                ? focusedEntry
                : null;
        const visibleCurrent =
            currentEntry && !currentEntry.hiddenFromPlayers
                ? currentEntry
                : null;

        if (visibleFocused?.imagePath) {
            return {
                kind: 'focus' as const,
                title: visibleFocused.name,
                url: combatantArtUrl(visibleFocused),
                entry: visibleFocused,
                publicUrl: true,
            };
        }
        if (visibleFocused) {
            return {
                kind: 'focus' as const,
                title: visibleFocused.name,
                url: null as string | null,
                entry: visibleFocused,
                publicUrl: false,
            };
        }
        if (autoShow && visibleCurrent?.imagePath) {
            return {
                kind: 'auto' as const,
                title: visibleCurrent.name,
                url: combatantArtUrl(visibleCurrent),
                entry: visibleCurrent,
                publicUrl: true,
            };
        }
        if (visibleCurrent) {
            return {
                kind: 'turn' as const,
                title: visibleCurrent.name,
                url: null as string | null,
                entry: visibleCurrent,
                publicUrl: false,
            };
        }
        return {
            kind: 'idle' as const,
            title: 'Waiting',
            url: null as string | null,
            entry: null as InitiativeEntry | null,
            publicUrl: false,
        };
    }, [handout, showCurrentPlayer, focusedEntry, autoShow, currentEntry]);

    const chromeControls = (
        <div className="flex shrink-0 items-center gap-2">
            {handout && (
                <p className="text-sm text-amber-200/90">DM handout active</p>
            )}
            {!isFullscreen && (
                <div className="table-panel rounded-full px-2.5 py-1">
                    <div className="flex items-center gap-1.5">
                        {connectionStatus === 'connected' ? (
                            <>
                                <div className="h-2 w-2 rounded-full bg-primary" />
                                <span className="text-xs font-medium text-primary">
                                    Connected
                                </span>
                            </>
                        ) : (
                            <>
                                <div className="h-2 w-2 rounded-full bg-muted-foreground/50" />
                                <span className="text-xs font-medium capitalize text-muted-foreground">
                                    {connectionStatus}
                                </span>
                            </>
                        )}
                    </div>
                </div>
            )}
            <Button
                type="button"
                size="sm"
                variant="secondary"
                className="h-8 touch-manipulation gap-1.5 px-2.5 text-sm"
                onClick={() => void toggleFullscreen()}
            >
                {isFullscreen ? (
                    <Minimize2 className="h-4 w-4" />
                ) : (
                    <Maximize2 className="h-4 w-4" />
                )}
                {isFullscreen ? 'Exit' : 'Fullscreen'}
            </Button>
        </div>
    );

    if (showMapStage) {
        return (
            <div
                className="dark relative flex h-dvh w-dvw flex-col overflow-hidden bg-gameboard text-foreground"
                style={{ transform: isRotated ? 'rotate(180deg)' : undefined }}
            >
                <div className="absolute right-4 top-4 z-[1100]">{chromeControls}</div>
                <div className="flex min-h-0 flex-1 items-center justify-center p-4 lg:p-6">
                    <div
                        ref={playAreaRef}
                        className="relative overflow-hidden rounded-xl bg-black/40 shadow-lg"
                        style={{
                            aspectRatio: playAreaAspect,
                            width: `min(100%, calc((100dvh - 3rem) * ${gridCellsX} / ${gridCellsY}))`,
                            maxHeight: 'calc(100dvh - 3rem)',
                        }}
                    >
                        <ViewerPlayArea
                            scene={scene}
                            playAreaRef={playAreaRef}
                            displayScale={1}
                        />
                    </div>
                </div>

                <RippleViewer
                    hidden={isBlanked}
                    gridSettings={scene.gridSettings}
                    playAreaRef={playAreaRef}
                    mapCount={scene.maps?.length ?? 0}
                />
                {isBlanked && (
                    <div className="absolute inset-0 z-[9999] flex items-center justify-center bg-black">
                        <p className="text-sm text-zinc-400">
                            Waiting for presentation to resume…
                        </p>
                    </div>
                )}
            </div>
        );
    }

    const stageHeader = (
        <div className="mb-3 flex items-start justify-between gap-3">
            <div className="min-w-0">
                {(media.kind !== 'idle' || Boolean(media.title)) && (
                    <>
                        <p className="text-sm font-medium uppercase tracking-wide text-muted-foreground">
                            {media.kind === 'handout'
                                ? 'Handout'
                                : media.kind === 'focus'
                                  ? 'Focused'
                                  : media.kind === 'auto'
                                    ? 'Current turn'
                                    : media.kind === 'turn'
                                      ? 'Current turn'
                                      : 'Stage'}
                        </p>
                        {media.title ? (
                            <h2 className="truncate text-3xl font-bold tracking-tight lg:text-4xl">
                                {media.title}
                            </h2>
                        ) : null}
                    </>
                )}
            </div>
            {chromeControls}
        </div>
    );

    const stageBody = (
        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-lg bg-black/30">
            {media.url ? (
                media.publicUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                        src={media.url}
                        alt={media.title}
                        decoding="async"
                        draggable={false}
                        className="max-h-full max-w-full object-contain"
                    />
                ) : (
                    <AuthedImage
                        src={media.url}
                        alt={media.title}
                        decoding="async"
                        draggable={false}
                        className="max-h-full max-w-full object-contain"
                    />
                )
            ) : showCurrentPlayer ? (
                <div className="px-8 text-center">
                    <p className="text-2xl font-semibold text-foreground/90">
                        {media.entry?.name ?? 'No combat yet'}
                    </p>
                    <p className="mt-2 text-muted-foreground">
                        {media.kind === 'idle'
                            ? 'Waiting for the DM to start initiative'
                            : media.entry && !media.entry.isPlayer
                              ? 'No art for this combatant'
                              : 'Tap a combatant for details'}
                    </p>
                </div>
            ) : null}
        </div>
    );

    return (
        <div
            className="dark relative flex h-dvh w-dvw flex-col overflow-hidden bg-gameboard text-foreground"
            style={{ transform: isRotated ? 'rotate(180deg)' : undefined }}
        >
            <div
                className={cn(
                    'flex min-h-0 flex-1 gap-4 p-4 lg:gap-6 lg:p-6',
                    showCurrentPlayer ? 'pb-28 lg:pb-32' : 'pb-4 lg:pb-6'
                )}
            >
                {showCurrentPlayer && (
                    <section className="flex w-[40%] min-w-0 flex-col">
                        <h1 className="mb-3 text-2xl font-semibold tracking-tight lg:text-3xl">
                            Initiative
                        </h1>
                        <div className="min-h-0 flex-1 overflow-hidden">
                            <InitiativeViewerPanel
                                entries={entries}
                                large
                                selectedId={focusedId}
                                onSelectEntry={(entry) => {
                                    if (entry.hiddenFromPlayers) return;
                                    setFocusedId((id) =>
                                        id === entry.id ? null : entry.id
                                    );
                                }}
                                className="h-full min-h-0 flex flex-col"
                                listClassName="min-h-0 flex-1"
                            />
                        </div>
                    </section>
                )}

                <section
                    className={cn(
                        'flex min-w-0 flex-col',
                        showCurrentPlayer ? 'w-[60%]' : 'w-full'
                    )}
                >
                    <div className="table-panel flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl p-4 lg:p-6 contain-paint">
                        {stageHeader}
                        {stageBody}
                        {showCurrentPlayer && media.entry?.isPlayer && (
                            <SpellSlotPips entry={media.entry} />
                        )}
                    </div>
                </section>
            </div>

            {showCurrentPlayer && (
                <div className="absolute inset-x-0 bottom-0 z-[1000] flex items-center justify-center gap-3 border-t border-border/40 bg-gameboard px-4 py-3 lg:gap-4 lg:py-4">
                    <Button
                        type="button"
                        size="lg"
                        variant="secondary"
                        className="h-14 min-w-[7rem] touch-manipulation gap-2 px-5 text-lg"
                        onClick={() => websocketService.sendTableAction('prev_turn')}
                    >
                        <ChevronLeft className="h-6 w-6" />
                        Prev
                    </Button>
                    <Button
                        type="button"
                        size="lg"
                        className="h-16 min-w-[14rem] touch-manipulation gap-3 px-8 text-xl font-semibold"
                        onClick={() => websocketService.sendTableAction('next_turn')}
                    >
                        End Turn
                        <SkipForward className="h-6 w-6" />
                    </Button>
                </div>
            )}

            <RippleViewer
                hidden={isBlanked}
                gridSettings={scene.gridSettings}
                playAreaRef={playAreaRef}
                mapCount={scene.maps?.length ?? 0}
            />
            {isBlanked && (
                <div className="absolute inset-0 z-[9999] flex items-center justify-center bg-black">
                    <p className="text-sm text-zinc-400">
                        Waiting for presentation to resume…
                    </p>
                </div>
            )}
        </div>
    );
}
