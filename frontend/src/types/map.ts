export interface MapData {
    name: string;
    folder?: string | null;
    /**
     * When set, position/scale/rotation are relative to this parent map
     * (parent-local pixel space). Multi-level parenting is supported.
     */
    parentMapKey?: string | null;
    data: {
        position: {
            x: number;
            y: number;
        };
        useGridCoordinates?: boolean;
        useGridScaling?: boolean;
        scale: number;
        rotation: number;
        isHidden: boolean;
    };
}

export interface MapPosition {
    x: number;
    y: number;
    useGridCoordinates?: boolean;
}

export interface InitiativeEntry {
    id: string;
    name: string;
    initiative: number;
    isPlayer: boolean;
    isCurrentTurn: boolean;
    hp?: number;
    initialHP?: number;
    isKilled: boolean;
    /** When true, viewers/table hide token, health, and identifiable name/art; DM still sees full data. */
    hiddenFromPlayers?: boolean;
    mapPosition?: MapPosition;
    /** Grid footprint (cells per side): 1 = Medium 5ft, 2 = Large 10ft, 3 = Huge 15ft. */
    tokenFootprint?: 1 | 2 | 3;
    /** @deprecated Legacy pixel diameter — use tokenFootprint; values 1–3 treated as footprint. */
    tokenSize?: number;
    /** Grid cell-center stops accumulated during this combatant's current turn. */
    turnMovementPath?: MapPosition[];
    /** Library monster template name when added from monster management. */
    monsterName?: string;
    /** Expended spell slots by tier: index 0 = 1st … 8 = 9th. */
    spellSlotsExpended?: number[];
    /** Snapshot of slot maxima when the combatant was added. */
    spellSlotMaximum?: number[];
    /** Per-day / limited innate spell uses expended, keyed by spell name. */
    innateUsesExpended?: Record<string, number>;
    /**
     * Art file path: under storage/monsters/images/ when imageSource is 'monster'
     * (default), or relative under storage/maps/ when imageSource is 'map'
     * (e.g. CoS/portraits/Thoradin.png).
     */
    imagePath?: string;
    /** Where imagePath lives. Default 'monster' for existing entries. */
    imageSource?: 'monster' | 'map';
}

export interface TableHandout {
    kind: 'scene';
    path: string;
    name?: string;
}

export interface TableDisplay {
    handout?: TableHandout | null;
    /** When true, hub shows current-turn monster art if no handout is active. */
    autoShowMonsterArt?: boolean;
}

export interface EncounterHistoryEntry {
    id: string;
    timestamp: number;
    text: string;
}

export interface SceneImage {
    id: string;
    name: string;
    path: string;
}

import type { AoEEffectTheme } from './aoeEffect';

export type AoEShape = 'circle' | 'cone' | 'line' | 'square' | 'cube' | 'cylinder';

export interface AoEMarker {
    id: string;
    shape: AoEShape;
    sizeInFeet: number;
    color: string;
    position: {
        x: number;
        y: number;
    };
    useGridCoordinates?: boolean;
    rotation: number;
    opacity: number;
    label?: string;
    /** Key under /aoe-effects/{id}/ for animated sprite sheet */
    effectId?: string;
    /** When aoeStagedReveal is on: false hides from viewers until triggered. Undefined = already revealed. */
    revealed?: boolean;
}

export interface FogOfWar {
    id: string;
    points: Array<{
        x: number;
        y: number;
    }>;
    useGridCoordinates?: boolean;
    color: string;
    opacity: number;
}

export interface CompassSettings {
    /** Whether the rose is shown on the play area. Default true. */
    visible: boolean;
    corner: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
    /** Degrees the rose is rotated clockwise; 0 = north up. */
    rotation: number;
}

export interface Scene {
    id: string;
    name: string;
    folder?: string;
    /** Order within folder (or root); lower first. */
    sortOrder?: number;
    maps: MapData[];
    activeMapId: string | null;
    images?: SceneImage[];
    gridSettings: {
        showGrid: boolean;
        gridSize: number;
        gridColor?: string;
        gridOpacity?: number;
        useFixedGrid?: boolean;
        gridCellsX?: number;
        gridCellsY?: number;
        /** When false, AoE markers use pixel coordinates and move freely (no cell snapping). Default true. */
        aoeSnapToGrid?: boolean;
        /** When false, combatant tokens use free placement (no cell snapping). Default true. */
        tokenSnapToGrid?: boolean;
        /** Visual style for spell AoE animations (synced to viewers). Default pixel. */
        aoeEffectTheme?: AoEEffectTheme;
        /** When true, new AoE markers stay hidden from viewers until admin triggers them. Default false. */
        aoeStagedReveal?: boolean;
        /** When true, stroke the AoE geometry outline on top of VFX. Default false. */
        aoeShowShapeOutline?: boolean;
        /** When true, maps cannot be moved, scaled, or rotated on the play area. Default false. */
        mapsLocked?: boolean;
        /** Max map.data.scale for wheel zoom. Default 5. */
        mapMaxScale?: number;
        /** When true, wheel zoom/rotate uses finer steps. Default false. */
        mapZoomFine?: boolean;
        /** Default token grid footprint when entry.tokenFootprint is unset. */
        defaultTokenFootprint?: 1 | 2 | 3;
        /** @deprecated Use defaultTokenFootprint */
        defaultTokenSize?: number;
        /** Distance calculation for measure tool and movement trails. Default dnd. */
        distanceMode?: 'dnd' | 'euclidean';
        /** Diagonal cost rule when distanceMode is dnd. Default tenFeet. */
        dndDiagonalRule?: 'tenFeet' | 'alternating';
        /** When false, movement trail is hidden on viewer screens. Default true. */
        showMovementTrailToPlayers?: boolean;
    };
    initiativeOrder: InitiativeEntry[];
    encounterHistory?: EncounterHistoryEntry[];
    showCurrentPlayer: boolean;
    aoeMarkers?: AoEMarker[];
    fogOfWar?: FogOfWar[];
    /** Player table hub state (handouts / auto art). Ignored by /viewer map. */
    tableDisplay?: TableDisplay;
    /** Compass rose overlay config (DM-set). Absent = no compass shown. */
    compass?: CompassSettings;
} 