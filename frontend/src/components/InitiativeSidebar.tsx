import React, {
    forwardRef,
    useState,
    useRef,
    useEffect,
    useCallback,
    useMemo,
    useImperativeHandle,
} from 'react';
import { createPortal } from 'react-dom';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { useToast } from './ui/use-toast';
import { Plus, Trash2, ChevronDown, ChevronUp, Eye, EyeOff, Skull, X, ChevronRight, ScrollText, MapPin, MapPinOff, Pencil, Crosshair, Image as ImageIcon, UserRound } from 'lucide-react';
import { EncounterHistoryEntry, InitiativeEntry } from '../types/map';
import type { AuroraMonsterSummary, Fc5MonsterSummary, Monster } from '@/types/monster';
import { CombatantArtDialog } from '@/components/CombatantArtDialog';
import { PlayerPortraitDialog } from '@/components/PlayerPortraitDialog';
import { findPortraitForPlayer } from '@/services/portraits';
import { applyTurnChangeToEntries } from '@/utils/turnMovementTrail';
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
} from '@dnd-kit/sortable';
import { cn } from '../lib/utils';
import { GlassPanel } from './gameboard/GlassPanel';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from './ui/dialog';
import { Label } from './ui/label';
import {
    isDiceExpression,
    parseInitiativeModifier,
    resolveHP,
    resolveInitiative,
    rollDiceExpression,
    rollInitiative,
} from '../utils/dice';
import { monsterService } from '@/services/monster_service';
import { EnemyCombatPanel } from '@/components/EnemyCombatPanel';
import {
    dexInitiativeModifier,
    resolveMonsterHP,
    sizeToTokenFootprint,
    snapshotSpellSlots,
} from '@/utils/monsterCombat';
import { emptySpellSlotArray } from '@/utils/spellSlots';
import { Checkbox } from '@/components/ui/checkbox';

function createEntryId(): string {
    return crypto.randomUUID();
}

function createInitiativeEntry(
    name: string,
    initiative: number,
    isPlayer: boolean,
    hp?: number,
    extras?: Partial<InitiativeEntry>
): InitiativeEntry {
    return {
        id: createEntryId(),
        name,
        initiative,
        isPlayer,
        isCurrentTurn: false,
        hp,
        initialHP: hp,
        isKilled: false,
        ...extras,
    };
}

function buildHistoryMarkdown(
    sceneName: string,
    history: EncounterHistoryEntry[]
): string {
    const title = sceneName.trim() || 'Encounter';
    const lines: string[] = [
        `# ${title} — encounter log`,
        '',
        `_Exported ${new Date().toLocaleString()}_`,
        '',
    ];
    // History is stored newest-first; export chronologically.
    for (const event of [...history].reverse()) {
        const time = new Date(event.timestamp).toLocaleTimeString();
        lines.push(`- **${time}** — ${event.text}`);
    }
    lines.push('');
    return lines.join('\n');
}

function slugifyFilename(value: string): string {
    return (
        value
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'encounter'
    );
}

function createHistoryEntry(text: string): EncounterHistoryEntry {
    return {
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        text,
    };
}

function formatHistoryTime(timestamp: number): string {
    return new Date(timestamp).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
    });
}

interface EncounterUpdate {
    entries?: InitiativeEntry[];
    encounterHistory?: EncounterHistoryEntry[];
}

interface InitiativeSidebarProps {
    isAdmin: boolean;
    entries: InitiativeEntry[];
    encounterHistory: EncounterHistoryEntry[];
    sceneName?: string;
    onEncounterUpdate: (update: EncounterUpdate) => void;
    showCurrentPlayer: boolean;
    onToggleCurrentPlayer: () => void;
    onClose: () => void;
    showEnemyStatBlock?: boolean;
    onCloseEnemyStatBlock?: () => void;
    placingEntryId?: string | null;
    onStartPlaceEntry?: (id: string) => void;
    onClearEntryPosition?: (id: string) => void;
    onLocateEntry?: (id: string) => void;
}

export interface InitiativeSidebarHandle {
    addEntries: (
        entries: Array<{
            name: string;
            initiative: number;
            hp?: number;
            monsterName?: string;
            imagePath?: string;
        }>
    ) => void;
}

export const InitiativeSidebar = forwardRef<
    InitiativeSidebarHandle,
    InitiativeSidebarProps
>(function InitiativeSidebar(
    {
    isAdmin,
    entries = [],
    encounterHistory = [],
    sceneName = '',
    onEncounterUpdate,
    showCurrentPlayer,
    onToggleCurrentPlayer,
    onClose,
    showEnemyStatBlock = true,
    onCloseEnemyStatBlock,
    placingEntryId = null,
    onStartPlaceEntry,
    onClearEntryPosition,
    onLocateEntry,
    },
    ref
) {
    const { toast } = useToast();
    const [isVisible, setIsVisible] = useState(true);
    const [addDialogOpen, setAddDialogOpen] = useState(false);
    const [historyDialogOpen, setHistoryDialogOpen] = useState(false);
    const [playerName, setPlayerName] = useState('');
    const [playerInitiative, setPlayerInitiative] = useState('');
    const [enemyName, setEnemyName] = useState('');
    const [enemyInitiative, setEnemyInitiative] = useState('');
    const [enemyHP, setEnemyHP] = useState('');
    const [enemyCount, setEnemyCount] = useState('');
    const [bulkEnemyName, setBulkEnemyName] = useState('');
    const [bulkEnemyHP, setBulkEnemyHP] = useState('');
    const [bulkEnemyInitMod, setBulkEnemyInitMod] = useState('');
    const [playerNames, setPlayerNames] = useState<string[]>([]);
    const [libraryMonsters, setLibraryMonsters] = useState<Monster[]>([]);
    const [auroraMonsters, setAuroraMonsters] = useState<AuroraMonsterSummary[]>([]);
    const [fc5Monsters, setFc5Monsters] = useState<Fc5MonsterSummary[]>([]);
    const [fc5Available, setFc5Available] = useState(false);
    const [fc5TotalCount, setFc5TotalCount] = useState(0);
    const [libraryLoading, setLibraryLoading] = useState(false);
    const [libraryError, setLibraryError] = useState<string | null>(null);
    const [libraryQuery, setLibraryQuery] = useState('');
    const [libraryCount, setLibraryCount] = useState('1');
    const [libraryRollHP, setLibraryRollHP] = useState(true);
    const [librarySource, setLibrarySource] = useState<'all' | 'local' | 'aurora' | 'fc5'>('all');
    const [selectedEnemyId, setSelectedEnemyId] = useState<string | null>(null);
    const [entryContextMenu, setEntryContextMenu] = useState<{
        entryId: string;
        x: number;
        y: number;
    } | null>(null);
    const [editEntryId, setEditEntryId] = useState<string | null>(null);
    const [editName, setEditName] = useState('');
    const [editInitiative, setEditInitiative] = useState('');
    const [editHP, setEditHP] = useState('');
    const [editInitialHP, setEditInitialHP] = useState('');
    const [artDialogEntryId, setArtDialogEntryId] = useState<string | null>(null);
    const [portraitDialogEntryId, setPortraitDialogEntryId] = useState<string | null>(
        null
    );
    const playerNameRef = useRef<HTMLInputElement>(null);
    const enemyNameRef = useRef<HTMLInputElement>(null);
    const bulkEnemyNameRef = useRef<HTMLInputElement>(null);
    const editNameRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!addDialogOpen) return;
        let cancelled = false;
        setLibraryLoading(true);
        setLibraryError(null);
        Promise.all([
            monsterService.getMonsters().catch((err) => {
                throw err;
            }),
            monsterService.getAuroraMonsters().catch(() => [] as AuroraMonsterSummary[]),
            monsterService.getFc5CatalogStatus().catch(() => ({
                available: false,
                count: 0,
            })),
            monsterService.getFc5Monsters(undefined, 20000).catch(() => [] as Fc5MonsterSummary[]),
        ])
            .then(([local, aurora, fc5Status, fc5]) => {
                if (cancelled) return;
                setLibraryMonsters(local);
                setAuroraMonsters(aurora);
                setFc5Available(fc5Status.available || fc5.length > 0);
                setFc5TotalCount(fc5Status.count || fc5.length);
                setFc5Monsters(fc5);
            })
            .catch((err) => {
                if (!cancelled) {
                    setLibraryMonsters([]);
                    setAuroraMonsters([]);
                    setFc5Monsters([]);
                    setLibraryError(
                        err instanceof Error ? err.message : 'Failed to load monsters'
                    );
                }
            })
            .finally(() => {
                if (!cancelled) setLibraryLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [addDialogOpen]);

    const filteredFc5ForLibrary = useMemo(() => {
        const q = libraryQuery.trim().toLowerCase();
        if (librarySource === 'all' && q.length < 2) return [];
        if (librarySource !== 'fc5' && librarySource !== 'all') return [];
        const matches = q
            ? fc5Monsters.filter((m) => m.name.toLowerCase().includes(q))
            : fc5Monsters;
        return matches.slice(0, 80);
    }, [fc5Monsters, libraryQuery, librarySource]);

    const currentEnemyTurnId = useMemo(
        () =>
            entries.find((e) => e.isCurrentTurn && !e.isPlayer && !e.isKilled)?.id ?? null,
        [entries]
    );

    const focusedEnemy = useMemo(() => {
        const byId = selectedEnemyId
            ? entries.find((e) => e.id === selectedEnemyId && !e.isPlayer)
            : undefined;
        if (byId) return byId;
        return (
            entries.find((e) => e.id === currentEnemyTurnId && !e.isPlayer) ?? null
        );
    }, [entries, selectedEnemyId, currentEnemyTurnId]);

    // Auto-focus the enemy whose turn it is; DM can still click another enemy until the turn changes.
    useEffect(() => {
        if (currentEnemyTurnId) {
            setSelectedEnemyId(currentEnemyTurnId);
        }
    }, [currentEnemyTurnId]);

    const sensors = useSensors(
        useSensor(PointerSensor),
        useSensor(KeyboardSensor, {
            coordinateGetter: sortableKeyboardCoordinates,
        })
    );

    useEffect(() => {
        if (!entryContextMenu) return;

        const handlePointerDown = (e: PointerEvent) => {
            if (e.button === 2) return;
            const target = e.target as Node;
            if (
                target instanceof Element &&
                target.closest('[data-initiative-context-menu]')
            ) {
                return;
            }
            setEntryContextMenu(null);
        };

        const handleScroll = () => setEntryContextMenu(null);
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setEntryContextMenu(null);
        };

        const timerId = window.setTimeout(() => {
            document.addEventListener('pointerdown', handlePointerDown, true);
            document.addEventListener('scroll', handleScroll, true);
            document.addEventListener('keydown', handleKeyDown);
        }, 0);

        return () => {
            window.clearTimeout(timerId);
            document.removeEventListener('pointerdown', handlePointerDown, true);
            document.removeEventListener('scroll', handleScroll, true);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [entryContextMenu]);

    useEffect(() => {
        if (editEntryId && editNameRef.current) {
            editNameRef.current.focus();
            editNameRef.current.select();
        }
    }, [editEntryId]);

    const openEntryContextMenu = useCallback(
        (entryId: string, clientX: number, clientY: number) => {
            if (!isAdmin) return;
            setEntryContextMenu({ entryId, x: clientX, y: clientY });
        },
        [isAdmin]
    );

    const openEditDialog = useCallback(
        (entryId: string) => {
            const entry = entries.find((e) => e.id === entryId);
            if (!entry) return;

            setEditEntryId(entryId);
            setEditName(entry.name);
            setEditInitiative(String(entry.initiative));
            setEditHP(entry.hp !== undefined ? String(entry.hp) : '');
            setEditInitialHP(
                entry.initialHP !== undefined
                    ? String(entry.initialHP)
                    : entry.hp !== undefined
                      ? String(entry.hp)
                      : ''
            );
            setEntryContextMenu(null);
        },
        [entries]
    );

    const closeEditDialog = () => {
        setEditEntryId(null);
        setEditName('');
        setEditInitiative('');
        setEditHP('');
        setEditInitialHP('');
    };

    const saveEditedEntry = () => {
        const entry = entries.find((e) => e.id === editEntryId);
        if (!entry) return;

        const name = editName.trim();
        if (!name) {
            toast({
                title: 'Error',
                description: 'Name is required',
                variant: 'destructive',
            });
            return;
        }

        const initiative = parseInt(editInitiative, 10);
        if (Number.isNaN(initiative)) {
            toast({
                title: 'Error',
                description: 'Initiative must be a number',
                variant: 'destructive',
            });
            return;
        }

        let hp = entry.hp;
        let initialHP = entry.initialHP;

        if (!entry.isPlayer) {
            const hpTrimmed = editHP.trim();
            const maxTrimmed = editInitialHP.trim();

            if (hpTrimmed || maxTrimmed) {
                if (hpTrimmed) {
                    const parsedHP = parseInt(hpTrimmed, 10);
                    if (Number.isNaN(parsedHP)) {
                        toast({
                            title: 'Error',
                            description: 'Current HP must be a number',
                            variant: 'destructive',
                        });
                        return;
                    }
                    hp = parsedHP;
                }

                if (maxTrimmed) {
                    const parsedMax = parseInt(maxTrimmed, 10);
                    if (Number.isNaN(parsedMax)) {
                        toast({
                            title: 'Error',
                            description: 'Max HP must be a number',
                            variant: 'destructive',
                        });
                        return;
                    }
                    initialHP = parsedMax;
                } else if (hpTrimmed) {
                    initialHP = hp;
                }
            } else {
                hp = undefined;
                initialHP = undefined;
            }
        }

        const updatedEntry: InitiativeEntry = {
            ...entry,
            name,
            initiative,
            ...(entry.isPlayer ? {} : { hp, initialHP }),
        };

        const newEntries = entries
            .map((e) => (e.id === entry.id ? updatedEntry : e))
            .sort((a, b) => b.initiative - a.initiative);

        const changes: string[] = [];
        if (entry.name !== name) changes.push(`name → ${name}`);
        if (entry.initiative !== initiative) changes.push(`init → ${initiative}`);
        if (!entry.isPlayer && entry.hp !== hp) {
            changes.push(`HP → ${hp ?? '—'}`);
        }
        if (!entry.isPlayer && entry.initialHP !== initialHP) {
            changes.push(`max HP → ${initialHP ?? '—'}`);
        }

        const logSuffix = changes.length > 0 ? ` (${changes.join(', ')})` : '';
        updateWithLog(newEntries, `Edited ${entry.name}${logSuffix}`);

        if (entry.isPlayer && !playerNames.includes(name)) {
            setPlayerNames((prev) => [...prev, name]);
        }

        closeEditDialog();
    };

    const pushEncounterUpdate = (update: EncounterUpdate) => {
        onEncounterUpdate(update);
    };

    const updateWithLog = (newEntries: InitiativeEntry[], text: string) => {
        pushEncounterUpdate({
            entries: newEntries,
            encounterHistory: [createHistoryEntry(text), ...encounterHistory],
        });
    };

    const getAliveEntries = () => entries.filter(entry => !entry.isKilled);

    const getTurnName = (entryList: InitiativeEntry[]) => {
        const alive = entryList.filter(entry => !entry.isKilled);
        const current = alive.find(entry => entry.isCurrentTurn) ?? alive[0];
        return current?.name;
    };

    const addEntry = (
        name: string,
        initiative: number,
        isPlayer: boolean,
        hp?: number,
        logText?: string,
        extras?: Partial<InitiativeEntry>
    ) => {
        const newEntry = createInitiativeEntry(name, initiative, isPlayer, hp, extras);

        const newEntries = [...entries, newEntry].sort((a, b) => b.initiative - a.initiative);
        if (logText) {
            updateWithLog(newEntries, logText);
        } else {
            pushEncounterUpdate({ entries: newEntries });
        }

        if (isPlayer && !playerNames.includes(name)) {
            setPlayerNames(prev => [...prev, name]);
        }

        setPlayerName('');
        setPlayerInitiative('');
        setEnemyName('');
        setEnemyInitiative('');
        setEnemyHP('');

        if (!isPlayer) {
            setSelectedEnemyId(newEntry.id);
        }
    };

    const addEntriesBatch = (
        toAdd: Array<{
            name: string;
            initiative: number;
            hp?: number;
            monsterName?: string;
            imagePath?: string;
        }>
    ) => {
        if (!toAdd.length) return;

        const nameCounts = new Map<string, number>();
        const created: InitiativeEntry[] = toAdd.map((item) => {
            const count = (nameCounts.get(item.name) ?? 0) + 1;
            nameCounts.set(item.name, count);
            const sameNameTotal = toAdd.filter((e) => e.name === item.name).length;
            const displayName =
                sameNameTotal > 1 ? `${item.name}_${count}` : item.name;
            return createInitiativeEntry(displayName, item.initiative, false, item.hp, {
                monsterName: item.monsterName ?? item.name,
                ...(item.imagePath
                    ? {
                          imagePath: item.imagePath,
                          imageSource: 'monster' as const,
                      }
                    : {}),
            });
        });

        const newEntries = [...entries, ...created].sort(
            (a, b) => b.initiative - a.initiative
        );
        updateWithLog(
            newEntries,
            `Added encounter (${created.length} combatant${created.length === 1 ? '' : 's'})`
        );
        const lastEnemy = created[created.length - 1];
        if (lastEnemy) setSelectedEnemyId(lastEnemy.id);
    };

    useImperativeHandle(ref, () => ({
        addEntries: addEntriesBatch,
    }));

    const patchEntry = (id: string, patch: Partial<InitiativeEntry>) => {
        const newEntries = entries.map((e) => (e.id === id ? { ...e, ...patch } : e));
        pushEncounterUpdate({ entries: newEntries });
    };

    const linkMonsterToEntry = async (entryId: string, monsterName: string) => {
        try {
            const monster = await monsterService.getMonster(monsterName);
            const slots = snapshotSpellSlots(monster);
            patchEntry(entryId, {
                // Keep aurora:/fc5: lookup key — display name alone 404s on local JSON.
                monsterName,
                spellSlotMaximum: slots,
                spellSlotsExpended: emptySpellSlotArray(),
                innateUsesExpended: {},
                tokenFootprint: sizeToTokenFootprint(monster.size),
                ...(monster.image_path
                    ? {
                          imagePath: monster.image_path,
                          imageSource: 'monster' as const,
                      }
                    : { imagePath: undefined, imageSource: undefined }),
            });
            toast({
                title: 'Linked',
                description: `Linked ${monster.name} to combatant`,
            });
        } catch (error) {
            toast({
                title: 'Error',
                description:
                    error instanceof Error ? error.message : 'Failed to link monster',
                variant: 'destructive',
            });
        }
    };

    const addFromLibrary = (monster: Monster, templateRef?: string) => {
        const count = Math.max(1, parseInt(libraryCount, 10) || 1);
        const initMod = dexInitiativeModifier(monster);
        const slots = snapshotSpellSlots(monster);
        const footprint = sizeToTokenFootprint(monster.size);
        const templateName = templateRef || monster.name;
        const added: InitiativeEntry[] = [];

        for (let i = 0; i < count; i++) {
            const hp = resolveMonsterHP(monster, libraryRollHP);
            const initiative = rollInitiative(initMod);
            const name = count === 1 ? monster.name : `${monster.name}_${i + 1}`;
            added.push(
                createInitiativeEntry(name, initiative, false, hp, {
                    monsterName: templateName,
                    spellSlotMaximum: slots,
                    spellSlotsExpended: emptySpellSlotArray(),
                    innateUsesExpended: {},
                    tokenFootprint: footprint,
                    ...(monster.image_path
                        ? {
                              imagePath: monster.image_path,
                              imageSource: 'monster' as const,
                          }
                        : {}),
                })
            );
        }

        const newEntries = [...entries, ...added].sort((a, b) => b.initiative - a.initiative);
        updateWithLog(
            newEntries,
            `Added ${count}× ${monster.name} from library (DEX ${initMod >= 0 ? '+' : ''}${initMod})`
        );
        if (added[0]) setSelectedEnemyId(added[0].id);
        toast({
            title: 'Added',
            description: `Added ${count}× ${monster.name}`,
        });
    };

    const addFromAuroraLibrary = async (summary: AuroraMonsterSummary) => {
        try {
            const monster = await monsterService.getMonster(summary.monsterName);
            addFromLibrary(monster, summary.monsterName);
        } catch (error) {
            toast({
                title: 'Error',
                description:
                    error instanceof Error
                        ? error.message
                        : 'Failed to load Aurora creature',
                variant: 'destructive',
            });
        }
    };

    const addFromFc5Library = async (summary: Fc5MonsterSummary) => {
        try {
            const monster = await monsterService.getMonster(summary.monsterName);
            addFromLibrary(monster, summary.monsterName);
        } catch (error) {
            toast({
                title: 'Error',
                description:
                    error instanceof Error ? error.message : 'Failed to load FC5 creature',
                variant: 'destructive',
            });
        }
    };

    const removeEntry = (id: string) => {
        const entry = entries.find(e => e.id === id);
        if (!entry) return;

        const newEntries = entries.filter(entry => entry.id !== id);
        updateWithLog(newEntries, `Removed ${entry.name}`);
    };

    const killEntry = (id: string) => {
        const killedEntry = entries.find(e => e.id === id);
        if (!killedEntry) return;

        // If the entry was the current turn, move to the next alive entry first
        if (killedEntry.isCurrentTurn) {
            const aliveEntries = entries.filter(entry => !entry.isKilled);
            if (aliveEntries.length > 0) {
                const currentIndex = aliveEntries.findIndex(entry => entry.id === id);
                const nextIndex = (currentIndex + 1) % aliveEntries.length;
                const newCurrentId = aliveEntries[nextIndex].id;

                let finalEntries = applyTurnChangeToEntries(entries, newCurrentId);
                finalEntries = finalEntries.map((entry) =>
                    entry.id === id
                        ? {
                              ...entry,
                              isKilled: true,
                              isCurrentTurn: false,
                              turnMovementPath: undefined,
                          }
                        : entry
                );

                updateWithLog(finalEntries, `Killed ${killedEntry.name}`);
                return;
            }
        }

        // If not current turn, just mark as killed
        const newEntries = entries.map(entry =>
            entry.id === id ? { ...entry, isKilled: true, isCurrentTurn: false } : entry
        );
        updateWithLog(newEntries, `Killed ${killedEntry.name}`);
    };

    const reviveEntry = (id: string) => {
        const entry = entries.find(e => e.id === id);
        if (!entry) return;

        const newEntries = entries.map(entry =>
            entry.id === id ? { ...entry, isKilled: false, hp: 1 } : entry
        );
        updateWithLog(newEntries, `Revived ${entry.name} (1 HP)`);
    };

    const clearKilledEntries = () => {
        const killedCount = entries.filter(entry => entry.isKilled).length;
        if (killedCount === 0) return;

        const newEntries = entries.filter(entry => !entry.isKilled);
        updateWithLog(newEntries, `Cleared ${killedCount} killed ${killedCount === 1 ? 'entry' : 'entries'}`);
    };


    const adjustHP = (id: string, adjustment: string) => {
        const entry = entries.find(e => e.id === id);
        if (!entry || entry.hp === undefined) return;

        const currentHP = entry.hp;
        const adjustmentValue = parseInt(adjustment);
        if (isNaN(adjustmentValue)) return;

        const newHP = currentHP + adjustmentValue;
        const finalHP = newHP <= 0 ? newHP : Math.max(0, newHP);
        const deltaLabel = adjustmentValue >= 0 ? `+${adjustmentValue}` : `${adjustmentValue}`;

        // Update HP first
        const newEntries = entries.map(entry =>
            entry.id === id ? { ...entry, hp: finalHP } : entry
        );

        // Then kill if needed
        if (newHP <= 0) {
            const logText = `${entry.name} HP ${deltaLabel} → ${finalHP}, killed`;

            // If the entry was the current turn, move to the next alive entry first
            if (entry.isCurrentTurn) {
                const aliveEntries = entries.filter(entry => !entry.isKilled);
                if (aliveEntries.length > 0) {
                    const currentIndex = aliveEntries.findIndex(e => e.id === id);
                    const nextIndex = (currentIndex + 1) % aliveEntries.length;
                    const newCurrentId = aliveEntries[nextIndex].id;

                    let finalEntries = applyTurnChangeToEntries(newEntries, newCurrentId);
                    finalEntries = finalEntries.map((entry) =>
                        entry.id === id
                            ? {
                                  ...entry,
                                  isKilled: true,
                                  isCurrentTurn: false,
                                  turnMovementPath: undefined,
                              }
                            : entry
                    );

                    updateWithLog(finalEntries, logText);
                    return;
                }
            }

            // If not current turn, just mark as killed
            const killedEntries = newEntries.map(entry =>
                entry.id === id ? { ...entry, isKilled: true, isCurrentTurn: false } : entry
            );
            updateWithLog(killedEntries, logText);
            return;
        }

        updateWithLog(newEntries, `${entry.name} HP ${deltaLabel} → ${finalHP}`);
    };

    const moveToNextTurn = () => {
        if (entries.length === 0) return;

        const aliveEntries = getAliveEntries();
        if (aliveEntries.length === 0) return;

        const fromName = getTurnName(entries);
        const currentIndex = aliveEntries.findIndex(entry => entry.isCurrentTurn);
        const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % aliveEntries.length;
        const toName = aliveEntries[nextIndex]?.name;

        const newEntries = applyTurnChangeToEntries(
            entries,
            aliveEntries[nextIndex].id
        );

        if (fromName && toName && fromName !== toName) {
            updateWithLog(newEntries, `Turn: ${fromName} → ${toName}`);
        } else {
            pushEncounterUpdate({ entries: newEntries });
        }
    };

    const moveToPreviousTurn = () => {
        if (entries.length === 0) return;

        const aliveEntries = getAliveEntries();
        if (aliveEntries.length === 0) return;

        const fromName = getTurnName(entries);
        const currentIndex = aliveEntries.findIndex(entry => entry.isCurrentTurn);
        const prevIndex = currentIndex === -1 ? aliveEntries.length - 1 : (currentIndex - 1 + aliveEntries.length) % aliveEntries.length;
        const toName = aliveEntries[prevIndex]?.name;

        const newEntries = applyTurnChangeToEntries(
            entries,
            aliveEntries[prevIndex].id
        );

        if (fromName && toName && fromName !== toName) {
            updateWithLog(newEntries, `Turn: ${fromName} → ${toName}`);
        } else {
            pushEncounterUpdate({ entries: newEntries });
        }
    };

    const handleDragEnd = (event: DragEndEvent) => {
        const { active, over } = event;

        if (over && active.id !== over.id) {
            const oldIndex = entries.findIndex((entry) => entry.id === active.id);
            const newIndex = entries.findIndex((entry) => entry.id === over.id);

            const newEntries = arrayMove(entries, oldIndex, newIndex);
            updateWithLog(newEntries, 'Reordered initiative');
        }
    };

    const clearEncounterHistory = () => {
        pushEncounterUpdate({ encounterHistory: [] });
    };

    const exportHistoryMarkdown = () => {
        const markdown = buildHistoryMarkdown(sceneName, encounterHistory);
        const blob = new Blob([markdown], {
            type: 'text/markdown;charset=utf-8',
        });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `encounter-log-${slugifyFilename(sceneName)}-${new Date()
            .toISOString()
            .slice(0, 10)}.md`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(url);
        toast({
            title: 'Encounter log exported',
            description: 'Downloaded as Markdown.',
        });
    };

    const resetEncounter = () => {
        if (!window.confirm('Clear all initiative entries and history? This cannot be undone.')) {
            return;
        }

        pushEncounterUpdate({ entries: [], encounterHistory: [] });
        setHistoryDialogOpen(false);
    };

    const addPlayerEntry = () => {
        if (!playerName || !playerInitiative) {
            toast({
                title: "Error",
                description: "Please enter both name and initiative",
                variant: "destructive",
            });
            return;
        }
        const name = playerName.trim();
        const initiative = parseInt(playerInitiative);
        setPlayerName('');
        setPlayerInitiative('');
        playerNameRef.current?.focus();

        void (async () => {
            let extras: Partial<InitiativeEntry> = {};
            try {
                const match = await findPortraitForPlayer(name);
                if (match) {
                    extras = {
                        imagePath: match.path,
                        imageSource: 'map',
                    };
                    toast({
                        title: 'Portrait matched',
                        description: `${name} → ${match.name}`,
                    });
                }
            } catch {
                // best-effort
            }
            addEntry(
                name,
                initiative,
                true,
                undefined,
                `Added player ${name} (init ${initiative})`,
                extras
            );
        })();
    };

    const addEnemyEntry = () => {
        if (!enemyName || !enemyInitiative) {
            toast({
                title: "Error",
                description: "Please enter both name and initiative",
                variant: "destructive",
            });
            return;
        }

        const initInput = enemyInitiative.trim();
        const hpInput = enemyHP.trim();
        const initRolled = /^[+-]/.test(initInput);
        const hpRolled = hpInput !== '' && isDiceExpression(hpInput);

        let initiative: number;
        let hp: number | undefined;

        try {
            initiative = resolveInitiative(enemyInitiative);
            hp = resolveHP(enemyHP);
        } catch (error) {
            toast({
                title: 'Error',
                description: error instanceof Error ? error.message : 'Invalid HP or initiative value',
                variant: 'destructive',
            });
            return;
        }

        const initLabel = initRolled ? `init ${initiative} from ${initInput}` : `init ${initiative}`;
        const hpLabel =
            hp === undefined
                ? ''
                : hpRolled
                  ? `, HP ${hp} from ${hpInput}`
                  : `, HP ${hp}`;

        addEntry(
            enemyName,
            initiative,
            false,
            hp,
            `Added enemy ${enemyName} (${initLabel}${hpLabel})`
        );
        setEnemyName('');
        setEnemyInitiative('');
        setEnemyHP('');
        enemyNameRef.current?.focus();
    };

    const addBulkEnemyEntries = () => {
        const count = parseInt(enemyCount, 10);
        const baseName = bulkEnemyName.trim();

        if (!baseName || !enemyCount || Number.isNaN(count) || count < 1) {
            toast({
                title: 'Error',
                description: 'Please enter a count (≥ 1) and enemy name',
                variant: 'destructive',
            });
            return;
        }

        if (!bulkEnemyHP.trim()) {
            toast({
                title: 'Error',
                description: 'Please enter an HP dice expression (e.g. 5d6+6)',
                variant: 'destructive',
            });
            return;
        }

        let initiativeModifier: number;
        try {
            initiativeModifier = parseInitiativeModifier(bulkEnemyInitMod);
        } catch {
            toast({
                title: 'Error',
                description: 'Please enter a valid initiative modifier (e.g. +3)',
                variant: 'destructive',
            });
            return;
        }

        const rolledHP: number[] = [];
        const rolledInit: number[] = [];
        const newEntries: InitiativeEntry[] = [];

        try {
            for (let i = 0; i < count; i++) {
                const hp = rollDiceExpression(bulkEnemyHP);
                const initiative = rollInitiative(initiativeModifier);
                rolledHP.push(hp);
                rolledInit.push(initiative);
                newEntries.push(
                    createInitiativeEntry(`${baseName}_${i + 1}`, initiative, false, hp)
                );
            }
        } catch (error) {
            toast({
                title: 'Error',
                description: error instanceof Error ? error.message : 'Invalid HP dice expression',
                variant: 'destructive',
            });
            return;
        }

        const sortedEntries = [...entries, ...newEntries].sort((a, b) => b.initiative - a.initiative);
        const logText = `Added ${count} ${baseName}${count === 1 ? '' : 's'} — HP: ${rolledHP.join(', ')} | Init: ${rolledInit.join(', ')}`;
        updateWithLog(sortedEntries, logText);

        toast({
            title: `Added ${count} ${baseName}${count === 1 ? '' : 's'}`,
            description: `HP: ${rolledHP.join(', ')} | Init: ${rolledInit.join(', ')}`,
        });

        setEnemyCount('');
        setBulkEnemyName('');
        setBulkEnemyHP('');
        setBulkEnemyInitMod('');
        bulkEnemyNameRef.current?.focus();
    };

    return (
        <>
            {!isVisible && (
                <Button
                    variant="outline"
                    size="sm"
                    className="fixed bottom-0 left-0 m-4"
                    onClick={() => setIsVisible(true)}
                >
                    <ChevronRight className="h-4 w-4" />
                </Button>
            )}
            {isVisible && (
                <GlassPanel
                    title="Initiative"
                    edge="bottom-left"
                    storageKey="initiative"
                    defaultWidth={544}
                    defaultHeight={Math.round(
                        typeof window !== 'undefined'
                            ? window.innerHeight * 0.55
                            : 480
                    )}
                    onClose={onClose}
                    headerActions={
                        <>
                            {isAdmin && (
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-7 w-7"
                                    onClick={() => setHistoryDialogOpen(true)}
                                    title="Encounter history"
                                >
                                    <ScrollText className="h-4 w-4" />
                                </Button>
                            )}
                            {isAdmin && (
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-7 w-7"
                                    onClick={() => setAddDialogOpen(true)}
                                    title="Add player or enemy"
                                >
                                    <Plus className="h-4 w-4" />
                                </Button>
                            )}
                            <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7"
                                onClick={moveToPreviousTurn}
                                title="Previous turn"
                            >
                                <ChevronUp className="h-4 w-4" />
                            </Button>
                            <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7"
                                onClick={moveToNextTurn}
                                title="Next turn"
                            >
                                <ChevronDown className="h-4 w-4" />
                            </Button>
                            <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7"
                                onClick={onToggleCurrentPlayer}
                                title={
                                    showCurrentPlayer
                                        ? 'Hide current player indicator'
                                        : 'Show current player indicator'
                                }
                            >
                                {showCurrentPlayer ? (
                                    <EyeOff className="h-4 w-4" />
                                ) : (
                                    <Eye className="h-4 w-4" />
                                )}
                            </Button>
                        </>
                    }
                    footer={
                        isAdmin && entries.some((entry) => entry.isKilled) ? (
                            <Button
                                variant="outline"
                                size="sm"
                                className="w-full"
                                onClick={clearKilledEntries}
                            >
                                <X className="mr-2 h-4 w-4" />
                                Clear Killed Entries
                            </Button>
                        ) : undefined
                    }
                >
                        <DndContext
                            sensors={sensors}
                            collisionDetection={closestCenter}
                            onDragEnd={handleDragEnd}
                        >
                            <SortableContext
                                items={entries.map(entry => entry.id)}
                                strategy={verticalListSortingStrategy}
                            >
                                {entries.map((entry) => (
                                    <div
                                        key={entry.id}
                                        className={cn(
                                            'flex min-h-9 flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-md border-l-2 p-2 transition-colors',
                                            entry.isCurrentTurn
                                                ? 'border-primary bg-accent/20'
                                                : 'border-transparent hover:bg-accent/10',
                                            entry.isPlayer ? 'text-foreground' : 'text-foreground',
                                            entry.isKilled && 'opacity-50',
                                            placingEntryId === entry.id && 'ring-1 ring-primary',
                                            isAdmin &&
                                                !entry.isPlayer &&
                                                selectedEnemyId === entry.id &&
                                                'ring-1 ring-amber-500/70',
                                            isAdmin && 'cursor-context-menu'
                                        )}
                                        onClick={() => {
                                            if (!isAdmin || entry.isPlayer) return;
                                            setSelectedEnemyId(entry.id);
                                        }}
                                        onContextMenu={(e) => {
                                            if (!isAdmin) return;
                                            e.preventDefault();
                                            openEntryContextMenu(entry.id, e.clientX, e.clientY);
                                        }}
                                    >
                                        <div className="flex min-w-0 flex-1 items-center gap-2">
                                            {entry.isCurrentTurn && (
                                                <div className="h-2 w-2 shrink-0 rounded-full bg-emerald-500 animate-pulse" />
                                            )}
                                            <span
                                                className={cn(
                                                    'truncate text-sm font-medium',
                                                    !entry.isPlayer && 'text-red-200'
                                                )}
                                            >
                                                {entry.name}
                                            </span>
                                            {entry.hiddenFromPlayers && (
                                                <span
                                                    className="inline-flex shrink-0 items-center gap-1 rounded border border-border/60 bg-muted/40 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground"
                                                    title="Hidden from players"
                                                >
                                                    <EyeOff className="h-3 w-3" />
                                                    Invis
                                                </span>
                                            )}
                                        </div>
                                        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                                            {!entry.isPlayer && entry.hp !== undefined && (
                                                <div className="flex items-center gap-1.5">
                                                    <span className="rounded-md border border-red-500/50 bg-red-950/70 px-2 py-0.5 text-sm font-semibold tabular-nums text-red-50">
                                                        {entry.isKilled && entry.hp < 0 ? entry.hp : entry.hp}
                                                        <span className="text-red-300/90">/{entry.initialHP}</span>
                                                    </span>
                                                    <Input
                                                        type="text"
                                                        placeholder="±HP"
                                                        className="h-7 w-14 border-red-500/30 bg-red-950/40 text-xs text-red-50 placeholder:text-red-300/50"
                                                        onKeyDown={(e) => {
                                                            if (e.key === 'Enter') {
                                                                adjustHP(entry.id, e.currentTarget.value);
                                                                e.currentTarget.value = '';
                                                            }
                                                        }}
                                                    />
                                                </div>
                                            )}
                                            <span className="font-mono text-xs text-muted-foreground">
                                                {entry.initiative}
                                            </span>
                                            {isAdmin && onStartPlaceEntry && onClearEntryPosition && (
                                                <div className="flex items-center gap-0.5">
                                                    {entry.mapPosition ? (
                                                        <>
                                                            <Button
                                                                variant="ghost"
                                                                size="sm"
                                                                className="h-6 w-6 p-0 text-muted-foreground"
                                                                title="Remove from map"
                                                                onClick={() => onClearEntryPosition(entry.id)}
                                                            >
                                                                <MapPinOff className="h-3.5 w-3.5" />
                                                            </Button>
                                                            {!entry.isKilled && onLocateEntry && (
                                                                <Button
                                                                    variant="ghost"
                                                                    size="sm"
                                                                    className="h-6 w-6 p-0 text-muted-foreground"
                                                                    title="Locate on map"
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        onLocateEntry(entry.id);
                                                                    }}
                                                                >
                                                                    <Crosshair className="h-3.5 w-3.5" />
                                                                </Button>
                                                            )}
                                                        </>
                                                    ) : (
                                                        !entry.isKilled && (
                                                            <Button
                                                                variant="ghost"
                                                                size="sm"
                                                                className="h-6 w-6 p-0"
                                                                title="Place on map"
                                                                onClick={() => onStartPlaceEntry(entry.id)}
                                                            >
                                                                <MapPin className="h-3.5 w-3.5" />
                                                            </Button>
                                                        )
                                                    )}
                                                </div>
                                            )}
                                            {isAdmin && (
                                                <div className="flex gap-1">
                                                    {entry.isKilled ? (
                                                        <Button
                                                            variant="ghost"
                                                            size="sm"
                                                            onClick={() => reviveEntry(entry.id)}
                                                            className="text-emerald-500 hover:text-emerald-400"
                                                        >
                                                            <Plus className="h-4 w-4" />
                                                        </Button>
                                                    ) : (
                                                        <Button
                                                            variant="ghost"
                                                            size="sm"
                                                            onClick={() => killEntry(entry.id)}
                                                            className="text-red-500 hover:text-red-400"
                                                        >
                                                            <Skull className="h-4 w-4" />
                                                        </Button>
                                                    )}
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        onClick={() => removeEntry(entry.id)}
                                                    >
                                                        <Trash2 className="h-4 w-4" />
                                                    </Button>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </SortableContext>
                        </DndContext>
                </GlassPanel>
            )}

            {isVisible && isAdmin && showEnemyStatBlock && focusedEnemy && (
                <GlassPanel
                    title={focusedEnemy.name || 'Enemy'}
                    edge="right"
                    storageKey="enemy-stats"
                    defaultWidth={352}
                    defaultHeight={Math.round(
                        typeof window !== 'undefined'
                            ? window.innerHeight * 0.5
                            : 400
                    )}
                    onClose={onCloseEnemyStatBlock}
                    className="!top-1/2 !-translate-y-1/2"
                >
                    <EnemyCombatPanel
                        entry={focusedEnemy}
                        onUpdateEntry={(patch) => {
                            patchEntry(focusedEnemy.id, patch);
                        }}
                        onLinkMonster={(monsterName) => {
                            void linkMonsterToEntry(focusedEnemy.id, monsterName);
                        }}
                    />
                </GlassPanel>
            )}

            {isAdmin && (
                <Dialog open={addDialogOpen} onOpenChange={setAddDialogOpen}>
                    <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
                        <DialogHeader>
                            <DialogTitle>Add to Initiative</DialogTitle>
                            <DialogDescription>
                                Add a player, single enemy, or multiple enemies with rolled HP and initiative.
                            </DialogDescription>
                        </DialogHeader>

                        <div className="min-w-0 space-y-5">
                            <div className="space-y-2">
                                <Label className="text-xs text-muted-foreground">Player</Label>
                                <div className="flex min-w-0 items-center gap-2">
                                    <Input
                                        ref={playerNameRef}
                                        type="text"
                                        placeholder="Player name"
                                        value={playerName}
                                        onChange={(e) => setPlayerName(e.target.value)}
                                        list="playerNames"
                                        className="w-auto min-w-0 flex-1"
                                    />
                                    <Input
                                        type="number"
                                        placeholder="Init"
                                        value={playerInitiative}
                                        onChange={(e) => setPlayerInitiative(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                                addPlayerEntry();
                                            }
                                        }}
                                        className="w-16 shrink-0"
                                    />
                                    <Button
                                        onClick={addPlayerEntry}
                                        size="icon"
                                        variant="outline"
                                        className="shrink-0"
                                    >
                                        <Plus className="h-4 w-4" />
                                    </Button>
                                </div>
                                <datalist id="playerNames">
                                    {playerNames.map(name => (
                                        <option key={name} value={name} />
                                    ))}
                                </datalist>
                            </div>

                            <div className="h-px bg-border" />

                            <div className="space-y-2">
                                <Label className="text-xs text-muted-foreground">Enemy</Label>
                                <Input
                                    ref={enemyNameRef}
                                    type="text"
                                    placeholder="Enemy name"
                                    value={enemyName}
                                    onChange={(e) => setEnemyName(e.target.value)}
                                />
                                <div className="flex min-w-0 items-center gap-2">
                                    <Input
                                        type="text"
                                        placeholder="HP / 5d6+6"
                                        value={enemyHP}
                                        onChange={(e) => setEnemyHP(e.target.value)}
                                        className="w-auto min-w-0 flex-1"
                                    />
                                    <Input
                                        type="text"
                                        placeholder="Init / +3"
                                        value={enemyInitiative}
                                        onChange={(e) => setEnemyInitiative(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                                addEnemyEntry();
                                            }
                                        }}
                                        className="w-24 shrink-0"
                                    />
                                    <Button
                                        onClick={addEnemyEntry}
                                        size="icon"
                                        variant="outline"
                                        className="shrink-0"
                                    >
                                        <Plus className="h-4 w-4" />
                                    </Button>
                                </div>
                            </div>

                            <div className="h-px bg-border" />

                            <div className="space-y-2">
                                <Label className="text-xs text-muted-foreground">
                                    From monster library
                                </Label>
                                <div className="flex min-w-0 items-center gap-2">
                                    <Input
                                        type="number"
                                        min={1}
                                        placeholder="#"
                                        className="w-14 shrink-0"
                                        value={libraryCount}
                                        onChange={(e) => setLibraryCount(e.target.value)}
                                    />
                                    <Input
                                        type="text"
                                        placeholder="Search library…"
                                        value={libraryQuery}
                                        onChange={(e) => setLibraryQuery(e.target.value)}
                                        className="w-auto min-w-0 flex-1"
                                    />
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                    {(
                                        [
                                            ['all', 'All'],
                                            ['local', 'Local'],
                                            ['aurora', `Aurora (${auroraMonsters.length})`],
                                            [
                                                'fc5',
                                                fc5Available
                                                    ? `FC5 (${fc5TotalCount || '…'})`
                                                    : 'FC5 (off)',
                                            ],
                                        ] as const
                                    ).map(([value, label]) => (
                                        <Button
                                            key={value}
                                            type="button"
                                            size="sm"
                                            variant={
                                                librarySource === value ? 'default' : 'outline'
                                            }
                                            className="h-7 text-xs"
                                            disabled={value === 'fc5' && !fc5Available}
                                            onClick={() => setLibrarySource(value)}
                                        >
                                            {label}
                                        </Button>
                                    ))}
                                    <div className="flex items-center gap-2">
                                        <Checkbox
                                            id="library-roll-hp"
                                            checked={libraryRollHP}
                                            onCheckedChange={(checked) =>
                                                setLibraryRollHP(checked === true)
                                            }
                                        />
                                        <Label htmlFor="library-roll-hp" className="text-xs">
                                            Roll HP from hit dice
                                        </Label>
                                    </div>
                                </div>
                                <ul className="max-h-36 space-y-1 overflow-y-auto rounded border border-border/50 p-2 text-sm">
                                    {libraryLoading && (
                                        <li className="text-xs text-muted-foreground">
                                            Loading library…
                                        </li>
                                    )}
                                    {libraryError && (
                                        <li className="text-xs text-destructive">{libraryError}</li>
                                    )}
                                    {!libraryLoading &&
                                        !libraryError &&
                                        (librarySource === 'all' || librarySource === 'local') &&
                                        libraryMonsters
                                            .filter((m) =>
                                                m.name
                                                    .toLowerCase()
                                                    .includes(libraryQuery.trim().toLowerCase())
                                            )
                                            .map((m) => (
                                                <li
                                                    key={`local-${m.name}`}
                                                    className="flex min-w-0 items-center justify-between gap-2"
                                                >
                                                    <span className="min-w-0 truncate">
                                                        {m.name}{' '}
                                                        <span className="text-xs text-muted-foreground">
                                                            local · AC {m.armor.ac} · HP{' '}
                                                            {m.hp.average}
                                                            {m.spellcasting ? ' · caster' : ''}
                                                        </span>
                                                    </span>
                                                    <Button
                                                        type="button"
                                                        size="sm"
                                                        variant="outline"
                                                        className="h-7 shrink-0"
                                                        onClick={() => addFromLibrary(m)}
                                                    >
                                                        Add
                                                    </Button>
                                                </li>
                                            ))}
                                    {!libraryLoading &&
                                        !libraryError &&
                                        (librarySource === 'all' || librarySource === 'aurora') &&
                                        auroraMonsters
                                            .filter((m) =>
                                                m.name
                                                    .toLowerCase()
                                                    .includes(libraryQuery.trim().toLowerCase())
                                            )
                                            .map((m) => (
                                                <li
                                                    key={`aurora-${m.id}`}
                                                    className="flex min-w-0 items-center justify-between gap-2"
                                                >
                                                    <span className="min-w-0 truncate">
                                                        {m.name}{' '}
                                                        <span className="text-xs text-muted-foreground">
                                                            aurora · AC {m.ac ?? '—'} · HP{' '}
                                                            {m.hp_average ?? '—'}
                                                            {m.source ? ` · ${m.source}` : ''}
                                                        </span>
                                                    </span>
                                                    <Button
                                                        type="button"
                                                        size="sm"
                                                        variant="outline"
                                                        className="h-7 shrink-0"
                                                        onClick={() =>
                                                            void addFromAuroraLibrary(m)
                                                        }
                                                    >
                                                        Add
                                                    </Button>
                                                </li>
                                            ))}
                                    {!libraryLoading &&
                                        !libraryError &&
                                        filteredFc5ForLibrary.map((m) => (
                                            <li
                                                key={`fc5-${m.id}`}
                                                className="flex min-w-0 items-center justify-between gap-2"
                                            >
                                                <span className="min-w-0 truncate">
                                                    {m.name}{' '}
                                                    <span className="text-xs text-muted-foreground">
                                                        fc5 · AC {m.ac ?? '—'} · HP{' '}
                                                        {m.hp_average ?? '—'}
                                                        {m.source ? ` · ${m.source}` : ''}
                                                    </span>
                                                </span>
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="outline"
                                                    className="h-7 shrink-0"
                                                    onClick={() => void addFromFc5Library(m)}
                                                >
                                                    Add
                                                </Button>
                                            </li>
                                        ))}
                                    {!libraryLoading &&
                                        !libraryError &&
                                        librarySource === 'fc5' &&
                                        fc5Monsters.length > 0 &&
                                        filteredFc5ForLibrary.length === 0 && (
                                            <li className="text-xs text-muted-foreground">
                                                No FC5 matches for that search.
                                            </li>
                                        )}
                                    {!libraryLoading &&
                                        !libraryError &&
                                        ((librarySource === 'local' &&
                                            libraryMonsters.length === 0) ||
                                            (librarySource === 'aurora' &&
                                                auroraMonsters.length === 0) ||
                                            (librarySource === 'fc5' &&
                                                fc5Monsters.length === 0) ||
                                            (librarySource === 'all' &&
                                                libraryMonsters.length === 0 &&
                                                auroraMonsters.length === 0)) && (
                                            <li className="text-xs text-muted-foreground">
                                                {librarySource === 'aurora'
                                                    ? 'No Aurora creatures (check AURORA_ELEMENTS_ROOT)'
                                                    : librarySource === 'fc5'
                                                      ? 'No FC5 matches (check FC5_ROOT / data/fc5)'
                                                      : 'No monsters in library'}
                                            </li>
                                        )}
                                </ul>
                            </div>

                            <div className="h-px bg-border" />

                            <div className="space-y-2">
                                <Label className="text-xs text-muted-foreground">
                                    Bulk enemies (rolled HP &amp; initiative)
                                </Label>
                                <div className="flex min-w-0 items-center gap-2">
                                    <Input
                                        type="number"
                                        placeholder="#"
                                        title="Count"
                                        min={1}
                                        value={enemyCount}
                                        onChange={(e) => setEnemyCount(e.target.value)}
                                        className="w-14 shrink-0"
                                    />
                                    <Input
                                        ref={bulkEnemyNameRef}
                                        type="text"
                                        placeholder="Base name (e.g. Goblin)"
                                        value={bulkEnemyName}
                                        onChange={(e) => setBulkEnemyName(e.target.value)}
                                        className="w-auto min-w-0 flex-1"
                                    />
                                </div>
                                <div className="flex min-w-0 items-center gap-2">
                                    <Input
                                        type="text"
                                        placeholder="HP dice (5d6+6)"
                                        value={bulkEnemyHP}
                                        onChange={(e) => setBulkEnemyHP(e.target.value)}
                                        className="w-auto min-w-0 flex-1"
                                    />
                                    <Input
                                        type="text"
                                        placeholder="Init (+3)"
                                        value={bulkEnemyInitMod}
                                        onChange={(e) => setBulkEnemyInitMod(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                                addBulkEnemyEntries();
                                            }
                                        }}
                                        className="w-24 shrink-0"
                                    />
                                    <Button
                                        onClick={addBulkEnemyEntries}
                                        size="icon"
                                        variant="outline"
                                        className="shrink-0"
                                        title="Add multiple enemies with rolled HP and initiative"
                                    >
                                        <Plus className="h-4 w-4" />
                                    </Button>
                                </div>
                            </div>
                        </div>
                    </DialogContent>
                </Dialog>
            )}

            {isAdmin &&
                entryContextMenu &&
                createPortal(
                    <div
                        data-initiative-context-menu
                        role="menu"
                        className="fixed z-[10002] min-w-[10rem] overflow-hidden rounded-md border border-border bg-popover py-1 text-popover-foreground shadow-lg"
                        style={{
                            left: entryContextMenu.x,
                            top: entryContextMenu.y,
                        }}
                        onPointerDown={(e) => e.stopPropagation()}
                        onContextMenu={(e) => e.preventDefault()}
                    >
                        {(() => {
                            const menuEntry = entries.find(
                                (e) => e.id === entryContextMenu.entryId
                            );
                            if (!menuEntry) return null;
                            return (
                                <>
                                    <button
                                        type="button"
                                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent"
                                        onClick={() => {
                                            openEditDialog(entryContextMenu.entryId);
                                            setEntryContextMenu(null);
                                        }}
                                    >
                                        <Pencil className="h-3.5 w-3.5" />
                                        Edit
                                    </button>
                                    {!menuEntry.isPlayer && (
                                        <>
                                            <button
                                                type="button"
                                                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent"
                                                onClick={() => {
                                                    patchEntry(menuEntry.id, {
                                                        hiddenFromPlayers:
                                                            !menuEntry.hiddenFromPlayers,
                                                    });
                                                    setEntryContextMenu(null);
                                                }}
                                            >
                                                {menuEntry.hiddenFromPlayers ? (
                                                    <Eye className="h-3.5 w-3.5" />
                                                ) : (
                                                    <EyeOff className="h-3.5 w-3.5" />
                                                )}
                                                {menuEntry.hiddenFromPlayers
                                                    ? 'Show to players'
                                                    : 'Hide from players'}
                                            </button>
                                            <button
                                                type="button"
                                                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent"
                                                onClick={() => {
                                                    setArtDialogEntryId(menuEntry.id);
                                                    setEntryContextMenu(null);
                                                }}
                                            >
                                                <ImageIcon className="h-3.5 w-3.5" />
                                                Fetch monster art…
                                            </button>
                                        </>
                                    )}
                                    {menuEntry.isPlayer && (
                                        <>
                                            <button
                                                type="button"
                                                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent"
                                                onClick={() => {
                                                    setPortraitDialogEntryId(menuEntry.id);
                                                    setEntryContextMenu(null);
                                                }}
                                            >
                                                <UserRound className="h-3.5 w-3.5" />
                                                Set portrait…
                                            </button>
                                            <button
                                                type="button"
                                                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent"
                                                onClick={() => {
                                                    const entryId = menuEntry.id;
                                                    const name = menuEntry.name;
                                                    setEntryContextMenu(null);
                                                    void (async () => {
                                                        try {
                                                            const match =
                                                                await findPortraitForPlayer(
                                                                    name
                                                                );
                                                            if (!match) {
                                                                toast({
                                                                    title: 'No match',
                                                                    description: `No portrait filename matches “${name}”.`,
                                                                    variant: 'destructive',
                                                                });
                                                                return;
                                                            }
                                                            patchEntry(entryId, {
                                                                imagePath: match.path,
                                                                imageSource: 'map',
                                                            });
                                                            toast({
                                                                title: 'Portrait matched',
                                                                description: `${name} → ${match.name}`,
                                                            });
                                                        } catch (error) {
                                                            toast({
                                                                title: 'Match failed',
                                                                description:
                                                                    error instanceof Error
                                                                        ? error.message
                                                                        : 'Could not match portrait',
                                                                variant: 'destructive',
                                                            });
                                                        }
                                                    })();
                                                }}
                                            >
                                                <ImageIcon className="h-3.5 w-3.5" />
                                                Auto-match portrait
                                            </button>
                                        </>
                                    )}
                                    {menuEntry.imagePath && (
                                        <button
                                            type="button"
                                            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent"
                                            onClick={() => {
                                                patchEntry(menuEntry.id, {
                                                    imagePath: undefined,
                                                    imageSource: undefined,
                                                });
                                                setEntryContextMenu(null);
                                                toast({ title: 'Art cleared' });
                                            }}
                                        >
                                            <X className="h-3.5 w-3.5" />
                                            Clear art
                                        </button>
                                    )}
                                </>
                            );
                        })()}
                    </div>,
                    document.body
                )}

            {isAdmin && (
                <CombatantArtDialog
                    open={artDialogEntryId !== null}
                    onOpenChange={(open) => {
                        if (!open) setArtDialogEntryId(null);
                    }}
                    initialName={
                        entries.find((e) => e.id === artDialogEntryId)?.name || ''
                    }
                    monsterName={
                        entries.find((e) => e.id === artDialogEntryId)?.monsterName
                    }
                    onApplied={(imagePath) => {
                        if (!artDialogEntryId) return;
                        patchEntry(artDialogEntryId, {
                            imagePath,
                            imageSource: 'monster',
                        });
                    }}
                />
            )}

            {isAdmin && (
                <PlayerPortraitDialog
                    open={portraitDialogEntryId !== null}
                    onOpenChange={(open) => {
                        if (!open) setPortraitDialogEntryId(null);
                    }}
                    playerName={
                        entries.find((e) => e.id === portraitDialogEntryId)?.name || ''
                    }
                    onApplied={(imagePath) => {
                        if (!portraitDialogEntryId) return;
                        patchEntry(portraitDialogEntryId, {
                            imagePath,
                            imageSource: 'map',
                        });
                    }}
                />
            )}

            {isAdmin && (
                <Dialog
                    open={editEntryId !== null}
                    onOpenChange={(open) => {
                        if (!open) closeEditDialog();
                    }}
                >
                    <DialogContent className="sm:max-w-md">
                        <DialogHeader>
                            <DialogTitle>Edit entry</DialogTitle>
                            <DialogDescription>
                                Update name, initiative, and HP for this combatant.
                            </DialogDescription>
                        </DialogHeader>

                        <div className="space-y-4">
                            <div className="space-y-2">
                                <Label htmlFor="edit-name">Name</Label>
                                <Input
                                    ref={editNameRef}
                                    id="edit-name"
                                    type="text"
                                    value={editName}
                                    onChange={(e) => setEditName(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') saveEditedEntry();
                                    }}
                                />
                            </div>

                            <div className="space-y-2">
                                <Label htmlFor="edit-initiative">Initiative</Label>
                                <Input
                                    id="edit-initiative"
                                    type="number"
                                    value={editInitiative}
                                    onChange={(e) => setEditInitiative(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') saveEditedEntry();
                                    }}
                                />
                            </div>

                            {editEntryId &&
                                !entries.find((e) => e.id === editEntryId)?.isPlayer && (
                                    <div className="grid grid-cols-2 gap-3">
                                        <div className="space-y-2">
                                            <Label htmlFor="edit-hp">Current HP</Label>
                                            <Input
                                                id="edit-hp"
                                                type="number"
                                                placeholder="Optional"
                                                value={editHP}
                                                onChange={(e) => setEditHP(e.target.value)}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter') saveEditedEntry();
                                                }}
                                            />
                                        </div>
                                        <div className="space-y-2">
                                            <Label htmlFor="edit-max-hp">Max HP</Label>
                                            <Input
                                                id="edit-max-hp"
                                                type="number"
                                                placeholder="Optional"
                                                value={editInitialHP}
                                                onChange={(e) => setEditInitialHP(e.target.value)}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter') saveEditedEntry();
                                                }}
                                            />
                                        </div>
                                    </div>
                                )}
                        </div>

                        <DialogFooter className="gap-2 sm:gap-0">
                            <Button variant="outline" onClick={closeEditDialog}>
                                Cancel
                            </Button>
                            <Button onClick={saveEditedEntry}>Save</Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            )}

            {isAdmin && (
                <Dialog open={historyDialogOpen} onOpenChange={setHistoryDialogOpen}>
                    <DialogContent className="sm:max-w-md">
                        <DialogHeader>
                            <DialogTitle>Encounter history</DialogTitle>
                            <DialogDescription>
                                Actions during this encounter. Saved with the scene.
                            </DialogDescription>
                        </DialogHeader>

                        <div className="max-h-80 overflow-y-auto space-y-2 pr-1">
                            {encounterHistory.length === 0 ? (
                                <p className="text-sm text-muted-foreground py-4 text-center">
                                    No events yet
                                </p>
                            ) : (
                                encounterHistory.map((event) => (
                                    <div
                                        key={event.id}
                                        className="flex gap-3 rounded-md border border-border/50 px-3 py-2 text-sm"
                                    >
                                        <span className="shrink-0 font-mono text-xs text-muted-foreground">
                                            {formatHistoryTime(event.timestamp)}
                                        </span>
                                        <span className="min-w-0">{event.text}</span>
                                    </div>
                                ))
                            )}
                        </div>

                        <DialogFooter className="gap-2 sm:gap-0">
                            <Button
                                variant="outline"
                                onClick={exportHistoryMarkdown}
                                disabled={encounterHistory.length === 0}
                            >
                                Export .md
                            </Button>
                            <Button
                                variant="outline"
                                onClick={clearEncounterHistory}
                                disabled={encounterHistory.length === 0}
                            >
                                Clear log
                            </Button>
                            <Button variant="destructive" onClick={resetEncounter}>
                                Reset encounter
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            )}
        </>
    );
}); 