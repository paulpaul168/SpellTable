'use client';

import React, { useCallback, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { GlassPanel } from '@/components/gameboard/GlassPanel';
import type { MapData } from '@/types/map';
import {
    mapEffectiveScale,
    mapLocalToScreen,
    mapPixelOffset,
    screenToMapLocal,
} from '@/utils/mapTransform';
import {
    fetchMapPixelSize,
    hitTestMapAtScreen,
    type MapPixelSize,
} from '@/utils/mapHitTest';
import { mapKeyOf } from '@/utils/mapUrls';
import {
    aiEditMap,
    aiInpaintMap,
    cancelAiJob,
    estimateInpaintCropSize,
    estimateInpaintSeconds,
    formatComfyEta,
    type AiDraftResult,
} from '@/services/mapAi';
import { useToast } from '@/components/ui/use-toast';
import { createPortal } from 'react-dom';

interface MapInpaintToolProps {
    isOpen: boolean;
    onClose: () => void;
    maps: MapData[];
    activeMapId: string | null;
    gridSettings?: {
        gridSize?: number;
        useFixedGrid?: boolean;
        gridCellsX?: number;
        gridCellsY?: number;
    };
    playAreaRef: React.RefObject<HTMLDivElement | null>;
    onDraftReady: (draft: AiDraftResult & { prompt: string }) => void;
}

export const MapInpaintTool: React.FC<MapInpaintToolProps> = ({
    isOpen,
    onClose,
    maps,
    activeMapId,
    gridSettings,
    playAreaRef,
    onDraftReady,
}) => {
    const { toast } = useToast();
    const [points, setPoints] = useState<Array<{ x: number; y: number }>>([]);
    const [targetMap, setTargetMap] = useState<MapData | null>(null);
    const [sizes, setSizes] = useState<Map<string, MapPixelSize>>(() => new Map());
    const [prompt, setPrompt] = useState('add an oak tree, top-down battlemap');
    const [negative, setNegative] = useState(
        'people, text, watermark, blurry, isometric'
    );
    const [busy, setBusy] = useState(false);
    const [etaTotalSec, setEtaTotalSec] = useState<number | null>(null);
    const [etaStartedAt, setEtaStartedAt] = useState<number | null>(null);
    const [nowTick, setNowTick] = useState(() => Date.now());
    const abortRef = useRef<AbortController | null>(null);

    const clear = () => {
        setPoints([]);
        setTargetMap(null);
    };

    const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
    if (prevIsOpen !== isOpen) {
        setPrevIsOpen(isOpen);
        if (!isOpen) {
            setPoints([]);
            setTargetMap(null);
        }
    }

    React.useEffect(() => {
        if (!isOpen) return;
        let cancelled = false;
        (async () => {
            const next = new Map<string, MapPixelSize>();
            await Promise.all(
                maps
                    .filter((m) => !m.data.isHidden)
                    .map(async (m) => {
                        const size = await fetchMapPixelSize(m);
                        if (size) next.set(mapKeyOf(m), size);
                    })
            );
            if (!cancelled) setSizes(next);
        })();
        return () => {
            cancelled = true;
        };
    }, [isOpen, maps]);

    React.useEffect(() => {
        if (!busy || etaTotalSec == null) return;
        const id = window.setInterval(() => setNowTick(Date.now()), 1000);
        return () => window.clearInterval(id);
    }, [busy, etaTotalSec]);

    const remainingSec =
        busy && etaTotalSec != null && etaStartedAt != null
            ? Math.max(
                  0,
                  Math.ceil(etaTotalSec - (nowTick - etaStartedAt) / 1000)
              )
            : null;

    const beginBusy = (estimatedSeconds: number) => {
        setBusy(true);
        setEtaTotalSec(estimatedSeconds);
        setEtaStartedAt(Date.now());
        setNowTick(Date.now());
        const ac = new AbortController();
        abortRef.current = ac;
        return ac;
    };

    const endBusy = () => {
        setBusy(false);
        setEtaTotalSec(null);
        setEtaStartedAt(null);
        abortRef.current = null;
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

    const handlePlayAreaClick = useCallback(
        (e: MouseEvent) => {
            if (!isOpen || busy) return;
            const area = playAreaRef.current;
            if (!area) return;
            const el = e.target as HTMLElement | null;
            if (el?.closest('[data-map-inpaint-ui]')) return;

            const rect = area.getBoundingClientRect();
            const sx = e.clientX - rect.left;
            const sy = e.clientY - rect.top;

            if (targetMap) {
                const offset = mapPixelOffset(targetMap, gridSettings);
                const scale = mapEffectiveScale(targetMap, gridSettings, 1);
                const rotation = targetMap.data.rotation || 0;
                const local = screenToMapLocal(
                    sx,
                    sy,
                    offset.x,
                    offset.y,
                    scale,
                    rotation
                );
                setPoints((prev) => [...prev, local]);
                return;
            }

            const hit = hitTestMapAtScreen(
                sx,
                sy,
                maps,
                activeMapId,
                sizes,
                gridSettings,
                1
            );
            if (!hit) {
                toast({
                    title: 'No map under cursor',
                    description: 'Click on a visible map to start the polygon.',
                    variant: 'destructive',
                });
                return;
            }
            setTargetMap(hit.map);
            setPoints([hit.local]);
        },
        [
            isOpen,
            busy,
            playAreaRef,
            targetMap,
            sizes,
            maps,
            activeMapId,
            gridSettings,
            toast,
        ]
    );

    React.useEffect(() => {
        if (!isOpen) return;
        const area = playAreaRef.current;
        if (!area) return;
        area.addEventListener('click', handlePlayAreaClick);
        return () => area.removeEventListener('click', handlePlayAreaClick);
    }, [isOpen, handlePlayAreaClick, playAreaRef]);

    const screenPoints = React.useMemo(() => {
        if (!targetMap || points.length === 0) return [];
        const offset = mapPixelOffset(targetMap, gridSettings);
        const scale = mapEffectiveScale(targetMap, gridSettings, 1);
        const rotation = targetMap.data.rotation || 0;
        return points.map((p) =>
            mapLocalToScreen(p.x, p.y, offset.x, offset.y, scale, rotation)
        );
    }, [targetMap, points, gridSettings]);

    const pathD =
        screenPoints.length >= 2
            ? `M ${screenPoints.map((p) => `${p.x} ${p.y}`).join(' L ')}${
                  screenPoints.length >= 3 ? ' Z' : ''
              }`
            : '';

    const runInpaint = async () => {
        if (!targetMap || points.length < 3 || !prompt.trim() || busy) return;
        const mapSize = sizes.get(mapKeyOf(targetMap));
        const crop = estimateInpaintCropSize(
            points,
            mapSize?.width ?? 1024,
            mapSize?.height ?? 1024
        );
        const eta = estimateInpaintSeconds(crop.width, crop.height);
        const ac = beginBusy(eta);
        try {
            const result = await aiInpaintMap(
                {
                    name: targetMap.name,
                    folder: targetMap.folder ?? null,
                    prompt: prompt.trim(),
                    negative: negative.trim() || null,
                    points,
                },
                ac.signal
            );
            onDraftReady({ ...result, prompt: prompt.trim() });
            clear();
            toast({
                title: 'Draft ready',
                description: 'Preview the result, then Accept to show players.',
            });
        } catch (e) {
            if (ac.signal.aborted || (e instanceof DOMException && e.name === 'AbortError')) {
                return;
            }
            toast({
                title: 'Inpaint failed',
                description: e instanceof Error ? e.message : 'Unknown error',
                variant: 'destructive',
            });
        } finally {
            if (!ac.signal.aborted) endBusy();
        }
    };

    const runFullEdit = async () => {
        if (!prompt.trim() || busy) return;

        let map = targetMap;
        if (!map) {
            const area = playAreaRef.current;
            if (area && sizes.size > 0) {
                const hit = hitTestMapAtScreen(
                    area.clientWidth / 2,
                    area.clientHeight / 2,
                    maps,
                    activeMapId,
                    sizes,
                    gridSettings,
                    1
                );
                map = hit?.map ?? null;
            }
            if (!map) {
                map =
                    maps.find(
                        (m) =>
                            !m.data.isHidden &&
                            (mapKeyOf(m) === activeMapId ||
                                m.name === activeMapId)
                    ) ??
                    maps.find((m) => !m.data.isHidden) ??
                    null;
            }
        }
        if (!map) {
            toast({
                title: 'No map found',
                description: 'Click a map first, or add a map to the scene.',
                variant: 'destructive',
            });
            return;
        }

        const mapSize = sizes.get(mapKeyOf(map));
        const w = Math.min(mapSize?.width ?? 1024, 1280);
        const h = Math.min(mapSize?.height ?? 1024, 1280);
        const eta = estimateInpaintSeconds(w, h);
        const ac = beginBusy(eta);
        try {
            const result = await aiEditMap(
                {
                    name: map.name,
                    folder: map.folder ?? null,
                    prompt: prompt.trim(),
                    negative: negative.trim() || null,
                },
                ac.signal
            );
            onDraftReady({ ...result, prompt: prompt.trim() });
            clear();
            toast({
                title: 'Draft ready',
                description: 'Preview the full-map edit, then Accept to show players.',
            });
        } catch (e) {
            if (ac.signal.aborted || (e instanceof DOMException && e.name === 'AbortError')) {
                return;
            }
            toast({
                title: 'AI edit failed',
                description: e instanceof Error ? e.message : 'Unknown error',
                variant: 'destructive',
            });
        } finally {
            if (!ac.signal.aborted) endBusy();
        }
    };

    if (!isOpen) return null;

    const overlay =
        // eslint-disable-next-line react-hooks/refs -- portal target and mask geometry read the play area node during render while the tool is open
        pathD && playAreaRef.current
            ? createPortal(
                  <svg
                      className="pointer-events-none absolute inset-0 z-[1200]"
                      width="100%"
                      height="100%"
                  >
                      <path
                          d={pathD}
                          fill="rgba(56, 189, 248, 0.25)"
                          stroke="rgb(56, 189, 248)"
                          strokeWidth={2}
                      />
                      {screenPoints.map((p, i) => (
                          <circle
                              key={i}
                              cx={p.x}
                              cy={p.y}
                              r={4}
                              fill="rgb(56, 189, 248)"
                          />
                      ))}
                  </svg>,
                  // eslint-disable-next-line react-hooks/refs -- portal target read during render while the tool is open
                  playAreaRef.current
              )
            : null;

    const visibleMaps = maps.filter((m) => !m.data.isHidden);

    return (
        <>
            {overlay}
            <div data-map-inpaint-ui className="!z-[9999]">
                <GlassPanel
                    title="AI inpaint"
                    edge="left"
                    storageKey="ai-inpaint"
                    defaultWidth={320}
                    defaultHeight={Math.round(
                        typeof window !== 'undefined'
                            ? window.innerHeight * 0.8
                            : 560
                    )}
                    onClose={onClose}
                    footer={
                        <div className="flex flex-col gap-2">
                            {busy ? (
                                <>
                                    <p className="text-xs text-amber-200/90 text-center">
                                        Generating…
                                        {remainingSec != null && etaTotalSec != null
                                            ? ` ${formatComfyEta(etaTotalSec, remainingSec)}`
                                            : ''}
                                    </p>
                                    <Button
                                        size="sm"
                                        variant="destructive"
                                        onClick={() => void handleAbort()}
                                    >
                                        Abort
                                    </Button>
                                </>
                            ) : (
                                <>
                                    <Button
                                        size="sm"
                                        disabled={
                                            points.length < 3 ||
                                            !prompt.trim() ||
                                            !targetMap
                                        }
                                        onClick={() => void runInpaint()}
                                    >
                                        Inpaint region
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        disabled={!prompt.trim() || visibleMaps.length === 0}
                                        onClick={() => void runFullEdit()}
                                    >
                                        Edit whole map
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={points.length === 0 && !targetMap}
                                        onClick={clear}
                                    >
                                        Clear polygon
                                    </Button>
                                </>
                            )}
                        </div>
                    }
                >
                    <div className="space-y-3 p-1 text-sm">
                        {visibleMaps.length === 0 ? (
                            <p className="text-zinc-400">No visible maps in the scene.</p>
                        ) : (
                            <>
                                <p className="text-xs text-zinc-400">
                                    Click the map under the cursor to place polygon points
                                    (≥3), then describe what to add. Only the polygon region
                                    (+ padding) is sent to the model. Players will not see it
                                    until you Accept.
                                </p>
                                <p className="text-xs text-zinc-500">
                                    Points: {points.length}
                                    {targetMap
                                        ? ` · Map: ${targetMap.name}`
                                        : ' · Click a map to start'}
                                </p>
                                <div className="space-y-1">
                                    <Label htmlFor="inpaint-prompt">Prompt</Label>
                                    <textarea
                                        id="inpaint-prompt"
                                        className="w-full min-h-[72px] rounded-md border border-input bg-background px-2 py-1.5 text-sm"
                                        value={prompt}
                                        onChange={(e) => setPrompt(e.target.value)}
                                        disabled={busy}
                                    />
                                </div>
                                <div className="space-y-1">
                                    <Label htmlFor="inpaint-neg">Negative</Label>
                                    <textarea
                                        id="inpaint-neg"
                                        className="w-full min-h-[48px] rounded-md border border-input bg-background px-2 py-1.5 text-sm"
                                        value={negative}
                                        onChange={(e) => setNegative(e.target.value)}
                                        disabled={busy}
                                    />
                                </div>
                            </>
                        )}
                    </div>
                </GlassPanel>
            </div>
        </>
    );
};
