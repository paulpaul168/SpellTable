'use client';

import React, { useMemo, useRef, useEffect, useCallback } from 'react';
import { Skull } from 'lucide-react';
import { InitiativeEntry } from '../types/map';
import { cn } from '@/lib/utils';

interface InitiativeViewerPanelProps {
    entries: InitiativeEntry[];
    /** Larger type and touch targets for the 55" table hub. */
    large?: boolean;
    /** Highlight a tapped combatant (table hub media focus). */
    selectedId?: string | null;
    onSelectEntry?: (entry: InitiativeEntry) => void;
    /** Override list max-height classes. */
    listClassName?: string;
    /** Extra classes for the root flex column (e.g. fill parent height). */
    className?: string;
}

function scrollRowIntoListCenter(
    container: HTMLDivElement,
    row: HTMLDivElement
) {
    const rowTop = row.offsetTop;
    const rowHeight = row.offsetHeight;
    const containerHeight = container.clientHeight;
    const targetScroll =
        rowTop - containerHeight / 2 + rowHeight / 2;
    container.scrollTo({
        top: Math.max(0, targetScroll),
        behavior: 'smooth',
    });
}

function sortByInitiative(entries: InitiativeEntry[]): InitiativeEntry[] {
    return [...entries].sort((a, b) => b.initiative - a.initiative);
}

/** Coarse 0–4 health pips from current vs max HP (no numeric display). */
function enemyHealthPips(entry: InitiativeEntry): number {
    if (entry.isKilled) return 0;
    if (entry.hp === undefined) return 0;
    const max = entry.initialHP ?? entry.hp;
    if (max <= 0) return 0;
    const ratio = Math.max(0, entry.hp) / max;
    if (ratio <= 0) return 0;
    return Math.min(4, Math.ceil(ratio * 4));
}

function EnemyHealthDots({
    entry,
    large = false,
}: {
    entry: InitiativeEntry;
    large?: boolean;
}) {
    if (entry.isPlayer || entry.hiddenFromPlayers || entry.hp === undefined) {
        return null;
    }

    const filled = enemyHealthPips(entry);

    return (
        <div
            className={cn(
                'flex shrink-0 items-center',
                large ? 'gap-1.5' : 'gap-1'
            )}
            role="img"
            aria-label={
                entry.isKilled
                    ? 'Defeated'
                    : `Health ${filled} of 4`
            }
        >
            {Array.from({ length: 4 }, (_, i) => (
                <span
                    key={i}
                    className={cn(
                        'rounded-full border',
                        large ? 'h-3.5 w-3.5' : 'h-2.5 w-2.5',
                        i < filled
                            ? 'border-red-400 bg-red-500'
                            : 'border-red-900/60 bg-red-950/40'
                    )}
                />
            ))}
        </div>
    );
}

export const InitiativeViewerPanel: React.FC<InitiativeViewerPanelProps> = ({
    entries,
    large = false,
    selectedId = null,
    onSelectEntry,
    listClassName,
    className,
}) => {
    const sorted = useMemo(() => sortByInitiative(entries), [entries]);
    const currentEntry = sorted.find((e) => e.isCurrentTurn);
    const listRef = useRef<HTMLDivElement>(null);
    const currentRowRef = useRef<HTMLDivElement | null>(null);
    const prevCurrentIdRef = useRef<string | null>(null);

    const scrollToCurrentTurn = useCallback(() => {
        const container = listRef.current;
        const row = currentRowRef.current;
        if (container && row) {
            scrollRowIntoListCenter(container, row);
        }
    }, []);

    useEffect(() => {
        const currentId = currentEntry?.id ?? null;
        if (!currentId) {
            prevCurrentIdRef.current = null;
            return;
        }

        const turnChanged = currentId !== prevCurrentIdRef.current;
        prevCurrentIdRef.current = currentId;

        if (!turnChanged) return;

        const id = requestAnimationFrame(() => {
            scrollToCurrentTurn();
            // Retry after layout when hero/list height settles
            window.setTimeout(scrollToCurrentTurn, 100);
        });

        return () => cancelAnimationFrame(id);
    }, [currentEntry?.id, scrollToCurrentTurn]);

    const assignCurrentRowRef = useCallback(
        (el: HTMLDivElement | null, isCurrentTurn: boolean) => {
            if (isCurrentTurn) {
                currentRowRef.current = el;
            } else if (currentRowRef.current === el) {
                currentRowRef.current = null;
            }
        },
        []
    );

    const panelClass = large ? 'table-panel' : 'glass-panel';

    if (sorted.length === 0) {
        return (
            <div className={cn(panelClass, 'rounded-xl px-8 py-12 text-center')}>
                <p className="text-muted-foreground">
                    No initiative order has been set
                </p>
                <p className="mt-2 text-sm text-muted-foreground/70">
                    Waiting for the DM to start combat
                </p>
            </div>
        );
    }

    return (
        <div
            className={cn(
                'flex w-full flex-col',
                large ? 'gap-5' : 'gap-4',
                className
            )}
        >
            {currentEntry && (
                <div
                    className={cn(
                        panelClass,
                        'rounded-xl',
                        large ? 'px-8 py-6' : 'px-6 py-5 lg:px-8 lg:py-6'
                    )}
                >
                    <div className="flex flex-wrap items-center justify-between gap-4">
                        <div className="flex min-w-0 items-center gap-4">
                            <div
                                className={cn(
                                    'shrink-0 animate-pulse rounded-full bg-primary',
                                    large ? 'h-4 w-4' : 'h-3 w-3'
                                )}
                            />
                            <div className="min-w-0">
                                <p
                                    className={cn(
                                        'font-medium text-muted-foreground',
                                        large ? 'text-base' : 'text-sm'
                                    )}
                                >
                                    Active turn · Initiative {currentEntry.initiative}
                                </p>
                                {currentEntry.hiddenFromPlayers ? (
                                    <span
                                        className={cn(
                                            'mt-1 block rounded-sm bg-white',
                                            large
                                                ? 'h-10 w-48 xl:h-12 xl:w-56'
                                                : 'h-8 w-40 lg:h-10 lg:w-48'
                                        )}
                                        role="img"
                                        aria-label="Hidden combatant"
                                    />
                                ) : (
                                    <p
                                        className={cn(
                                            'truncate font-bold tracking-tight',
                                            large
                                                ? 'text-4xl xl:text-5xl'
                                                : 'text-3xl lg:text-4xl',
                                            currentEntry.isPlayer
                                                ? 'text-foreground'
                                                : 'text-red-200'
                                        )}
                                    >
                                        {currentEntry.name}
                                    </p>
                                )}
                            </div>
                        </div>
                        <EnemyHealthDots entry={currentEntry} large={large} />
                    </div>
                </div>
            )}

            <div
                ref={listRef}
                className={cn(
                    panelClass,
                    'glass-panel-scroll overflow-y-auto rounded-xl',
                    listClassName ?? 'max-h-[min(70vh,32rem)]'
                )}
                role="list"
                aria-label="Initiative order"
            >
                <div className="divide-y divide-border/50">
                    {sorted.map((entry, index) => {
                        const isSelected = selectedId === entry.id;
                        const interactive = Boolean(onSelectEntry);
                        return (
                            <div
                                key={entry.id}
                                ref={(el) =>
                                    assignCurrentRowRef(el, entry.isCurrentTurn)
                                }
                                role={interactive ? 'button' : 'listitem'}
                                tabIndex={interactive ? 0 : undefined}
                                onClick={
                                    interactive
                                        ? () => onSelectEntry?.(entry)
                                        : undefined
                                }
                                onKeyDown={
                                    interactive
                                        ? (e) => {
                                              if (
                                                  e.key === 'Enter' ||
                                                  e.key === ' '
                                              ) {
                                                  e.preventDefault();
                                                  onSelectEntry?.(entry);
                                              }
                                          }
                                        : undefined
                                }
                                className={cn(
                                    'flex items-center border-l-2 transition-colors',
                                    large
                                        ? 'gap-4 px-5 py-4 min-h-[3.5rem]'
                                        : 'gap-3 px-4 py-3 lg:gap-4 lg:px-5 lg:py-3.5',
                                    entry.isCurrentTurn
                                        ? 'border-primary bg-accent/20'
                                        : 'border-transparent',
                                    isSelected &&
                                        !entry.isCurrentTurn &&
                                        'bg-accent/10',
                                    isSelected && 'ring-1 ring-inset ring-primary/40',
                                    entry.isKilled && 'opacity-50',
                                    interactive &&
                                        'cursor-pointer touch-manipulation active:bg-accent/30'
                                )}
                            >
                                <span
                                    className={cn(
                                        'w-8 shrink-0 font-medium tabular-nums text-muted-foreground',
                                        large ? 'text-base' : 'text-sm'
                                    )}
                                >
                                    #{index + 1}
                                </span>
                                <span
                                    className={cn(
                                        'shrink-0 font-mono tabular-nums text-muted-foreground',
                                        large
                                            ? 'w-14 text-lg'
                                            : 'w-10 text-sm lg:w-12 lg:text-base'
                                    )}
                                >
                                    {entry.initiative}
                                </span>
                                <div className="flex min-w-0 flex-1 items-center gap-2">
                                    {entry.isCurrentTurn && (
                                        <div className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-primary" />
                                    )}
                                    {entry.isKilled && (
                                        <Skull
                                            className="h-4 w-4 shrink-0 text-muted-foreground"
                                            aria-hidden
                                        />
                                    )}
                                    {entry.hiddenFromPlayers ? (
                                        <span
                                            className={cn(
                                                'rounded-sm bg-white',
                                                large
                                                    ? 'h-5 w-36'
                                                    : 'h-4 w-28 lg:h-5 lg:w-32'
                                            )}
                                            role="img"
                                            aria-label="Hidden combatant"
                                        />
                                    ) : (
                                        <span
                                            className={cn(
                                                'truncate font-medium',
                                                large
                                                    ? 'text-xl'
                                                    : 'text-base lg:text-lg',
                                                entry.isKilled && 'line-through',
                                                entry.isPlayer
                                                    ? 'text-foreground'
                                                    : 'text-red-200'
                                            )}
                                        >
                                            {entry.name}
                                        </span>
                                    )}
                                </div>
                                <EnemyHealthDots entry={entry} />
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
    );
};
