import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Slider } from './ui/slider';
import { cn } from '@/lib/utils';
import { Music, Volume2, VolumeX, Play, Pause, SkipBack, SkipForward, RefreshCw, ChevronRight, ChevronDown, Folder, X, Square, Star, StarOff, ListMusic, Zap, GripHorizontal } from 'lucide-react';
import {
    audioTracks,
    soundEffects,
    AudioTrack,
    fetchAudioFiles,
    createStreamingAudioElement,
    playStreamingAudio,
    stopStreamingAudio,
    stopAllAudio
} from '@/config/audio';

interface SoundboardProps {
    isOpen: boolean;
    onClose: () => void;
}

const IGNORED_CONSOLE_ERROR_SNIPPETS = [
    'postMessage on disconnected port',
    'Failed to get subsystem status for purpose',
    'Promised response from onMessage listener went out of scope',
];

/** Mutes known browser-extension noise; returns restore function. */
function suppressKnownConsoleNoise(): () => void {
    const original = console.error;
    console.error = (...args: unknown[]) => {
        const text = args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ');
        if (IGNORED_CONSOLE_ERROR_SNIPPETS.some((s) => text.includes(s))) {
            return;
        }
        original.apply(console, args);
    };
    return () => {
        console.error = original;
    };
}

// Interface for folder structure
interface AudioFolder {
    name: string;
    tracks: AudioTrack[];
    subfolders: { [key: string]: AudioFolder };
}

const FAVORITES_STORAGE_KEY = 'spelltable-soundboard-favorites';
const PANEL_SIZE_STORAGE_KEY = 'spelltable-soundboard-size';
const PANEL_MIN_WIDTH = 280;
const PANEL_MAX_WIDTH = 640;
const PANEL_MIN_HEIGHT = 320;

function clampPanelSize(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
}

function EqualizerBars({ playing }: { playing: boolean }) {
    const bars = [
        { height: 'h-2', delay: 0 },
        { height: 'h-3', delay: 200 },
        { height: 'h-1.5', delay: 400 },
    ];
    return (
        <div className="flex h-3 shrink-0 items-end gap-0.5" aria-hidden="true">
            {bars.map((bar) => (
                <span
                    key={bar.delay}
                    className={cn(
                        'w-0.5 rounded-sm bg-amber-400',
                        bar.height,
                        playing && 'animate-pulse'
                    )}
                    style={playing ? { animationDelay: `${bar.delay}ms` } : undefined}
                />
            ))}
        </div>
    );
}

function SectionHeader({ icon, label, count }: { icon: React.ReactNode; label: string; count: number }) {
    return (
        <div className="flex items-center gap-1.5">
            {icon}
            <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                {label}
            </span>
            {count > 0 && (
                <Badge
                    variant="secondary"
                    className="ml-auto h-4 border-transparent bg-muted/60 px-1.5 text-[10px] tabular-nums text-muted-foreground"
                >
                    {count}
                </Badge>
            )}
        </div>
    );
}

function VolumeRow({ icon, label, value, onChange }: {
    icon: React.ReactNode;
    label: string;
    value: number;
    onChange: (value: number) => void;
}) {
    return (
        <div className="flex items-center gap-2">
            <span className="shrink-0 text-muted-foreground">{icon}</span>
            <span className="w-24 shrink-0 truncate text-[11px] text-muted-foreground">{label}</span>
            <Slider
                value={[value]}
                min={0}
                max={100}
                step={1}
                onValueChange={(values) => onChange(values[0] ?? 0)}
                aria-label={label}
                className="[&>span:first-child]:bg-muted-foreground/25 [&>span:first-child>span]:bg-amber-500 [&>span:last-child]:border-amber-400/70 [&>span:last-child]:bg-amber-500"
            />
            <span className="w-8 shrink-0 text-right text-[10px] tabular-nums text-muted-foreground">
                {value}%
            </span>
        </div>
    );
}

export const Soundboard: React.FC<SoundboardProps> = ({ isOpen, onClose }) => {
    const [isPlaying, setIsPlaying] = useState(false);
    const [isMuted, setIsMuted] = useState(false);
    const [volume, setVolume] = useState(50);
    const [backgroundVolume, setBackgroundVolume] = useState(50);
    const [effectsVolume, setEffectsVolume] = useState(50);
    const [currentTrack, setCurrentTrack] = useState<AudioTrack | null>(null);
    const [playlist, setPlaylist] = useState<AudioTrack[]>([]);
    const [currentIndex, setCurrentIndex] = useState(0);
    const [soundEffectsList, setSoundEffectsList] = useState<AudioTrack[]>([]);
    const [loading, setLoading] = useState(true);
    const [currentTime, setCurrentTime] = useState(0);
    const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
    const [volumeControlsVisible, setVolumeControlsVisible] = useState(false);
    const [folderStructure, setFolderStructure] = useState<{
        music: AudioFolder;
        effects: AudioFolder;
    }>({
        music: { name: 'Music', tracks: [], subfolders: {} },
        effects: { name: 'Effects', tracks: [], subfolders: {} }
    });

    const audioRef = useRef<HTMLAudioElement | null>(null);
    const audioContextRef = useRef<AudioContext | null>(null);
    const gainNodeRef = useRef<GainNode | null>(null);
    const activeEffects = useRef<Set<{ audio: HTMLAudioElement, context: AudioContext, gain: GainNode }>>(new Set());
    const [isDragging, setIsDragging] = useState(false);
    const seekBarRef = useRef<HTMLDivElement>(null);
    const currentTrackRef = useRef(currentTrack);
    const audioLoadedRef = useRef(false);
    const [favorites, setFavorites] = useState<string[]>([]);
    const [panelWidth, setPanelWidth] = useState<number | null>(null);
    const [panelHeight, setPanelHeight] = useState<number | null>(null);
    const panelRef = useRef<HTMLDivElement | null>(null);
    const prefsLoadedRef = useRef(false);
    const resizeDrag = useRef<{
        edge: 'left' | 'top';
        startX: number;
        startY: number;
        startWidth: number;
        startHeight: number;
    } | null>(null);

    useEffect(() => {
        currentTrackRef.current = currentTrack;
    }, [currentTrack]);

    // Set up interval to update current time
    useEffect(() => {
        let timeUpdateInterval: NodeJS.Timeout | null = null;

        if (isOpen && isPlaying && currentTrack && currentTrack.audioElement) {
            // Update time immediately
            // eslint-disable-next-line react-hooks/set-state-in-effect -- sync the seekbar with the media element clock when playback starts
            setCurrentTime(currentTrack.audioElement.currentTime || 0);

            // Then set up interval for regular updates - use a longer interval to reduce updates
            timeUpdateInterval = setInterval(() => {
                if (currentTrack.audioElement) {
                    try {
                        const time = currentTrack.audioElement.currentTime || 0;
                        const duration = currentTrack.audioElement.duration || 0;

                        // Update current time
                        setCurrentTime(time);

                        // Update track duration if it has changed
                        if (duration > 0 && duration !== currentTrack.duration) {
                            currentTrack.duration = duration;
                        }
                    } catch (e) {
                        // Ignore errors during time updates
                        console.warn('Error updating time:', e);
                    }
                }
            }, 500); // Update 2 times per second instead of 4 to reduce processing
        }

        return () => {
            if (timeUpdateInterval) {
                clearInterval(timeUpdateInterval);
            }
        };
    }, [isOpen, isPlaying, currentTrack]);

    // Build folder structure from tracks
    const buildFolderStructure = useCallback(() => {
        const musicRoot: AudioFolder = { name: 'Music', tracks: [], subfolders: {} };
        const effectsRoot: AudioFolder = { name: 'Effects', tracks: [], subfolders: {} };

        // Process music tracks
        audioTracks.forEach(track => {
            if (!track.path) {
                musicRoot.tracks.push(track);
                return;
            }

            const pathParts = track.path.split('/').filter(Boolean);
            let currentFolder = musicRoot;

            // Navigate through the path and create subfolders as needed
            for (let i = 0; i < pathParts.length - 1; i++) {
                const folderName = pathParts[i];
                if (!currentFolder.subfolders[folderName]) {
                    currentFolder.subfolders[folderName] = {
                        name: folderName,
                        tracks: [],
                        subfolders: {}
                    };
                }
                currentFolder = currentFolder.subfolders[folderName];
            }

            // Add track to the final folder
            currentFolder.tracks.push(track);
        });

        // Process sound effects
        soundEffects.forEach(effect => {
            if (!effect.path) {
                effectsRoot.tracks.push(effect);
                return;
            }

            const pathParts = effect.path.split('/').filter(Boolean);
            let currentFolder = effectsRoot;

            // Navigate through the path and create subfolders as needed
            for (let i = 0; i < pathParts.length - 1; i++) {
                const folderName = pathParts[i];
                if (!currentFolder.subfolders[folderName]) {
                    currentFolder.subfolders[folderName] = {
                        name: folderName,
                        tracks: [],
                        subfolders: {}
                    };
                }
                currentFolder = currentFolder.subfolders[folderName];
            }

            // Add effect to the final folder
            currentFolder.tracks.push(effect);
        });

        setFolderStructure({
            music: musicRoot,
            effects: effectsRoot
        });
    }, []);

    // Function to load audio files from backend
    const loadAudioFiles = async () => {
        try {
            const success = await fetchAudioFiles();

            if (success) {
                setPlaylist([...audioTracks]);
                setSoundEffectsList([...soundEffects]);
                if (audioTracks.length > 0 && !currentTrack) {
                    setCurrentTrack(audioTracks[0]);
                }

                // Build folder structure
                buildFolderStructure();
            }
        } catch (error) {
            console.error("Error loading audio files:", error);
        } finally {
            setLoading(false);
        }
    };

    // Load the audio library on first open; the panel stays mounted (hidden) while closed.
    useEffect(() => {
        if (!isOpen || audioLoadedRef.current) return;
        audioLoadedRef.current = true;
        void (async () => {
            await loadAudioFiles();
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps -- load the audio library once on first open
    }, [isOpen]);

    // Filter extension noise without stacking multiple console.error patches.
    useEffect(() => {
        const restoreConsoleError = suppressKnownConsoleNoise();
        return () => {
            restoreConsoleError();
            stopAllAudio();
        };
    }, []);

    // Restore favorites + panel size once (localStorage is client-only).
    useEffect(() => {
        if (!isOpen || prefsLoadedRef.current) return;
        prefsLoadedRef.current = true;
        void (async () => {
            try {
                const rawFavorites = window.localStorage.getItem(FAVORITES_STORAGE_KEY);
                if (rawFavorites) {
                    const parsed: unknown = JSON.parse(rawFavorites);
                    if (Array.isArray(parsed)) {
                        setFavorites(parsed.filter((v): v is string => typeof v === 'string'));
                    }
                }
                const rawSize = window.localStorage.getItem(PANEL_SIZE_STORAGE_KEY);
                if (rawSize) {
                    const parsedSize = JSON.parse(rawSize) as { width?: unknown; height?: unknown };
                    if (typeof parsedSize.width === 'number') {
                        setPanelWidth(clampPanelSize(parsedSize.width, PANEL_MIN_WIDTH, PANEL_MAX_WIDTH));
                    }
                    if (typeof parsedSize.height === 'number') {
                        setPanelHeight(Math.max(parsedSize.height, PANEL_MIN_HEIGHT));
                    }
                }
            } catch {
                // Corrupt or unavailable storage: fall back to defaults.
            }
        })();
    }, [isOpen]);

    useEffect(() => {
        if (!prefsLoadedRef.current) return;
        try {
            window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(favorites));
        } catch {
            // Storage unavailable; favorites stay session-only.
        }
    }, [favorites]);

    useEffect(() => {
        if (!prefsLoadedRef.current || (panelWidth === null && panelHeight === null)) return;
        try {
            window.localStorage.setItem(
                PANEL_SIZE_STORAGE_KEY,
                JSON.stringify({ width: panelWidth, height: panelHeight })
            );
        } catch {
            // Storage unavailable; size resets on reload.
        }
    }, [panelWidth, panelHeight]);

    const handlePanelResizeMove = useCallback((e: PointerEvent) => {
        const drag = resizeDrag.current;
        if (!drag) return;
        const maxHeight = Math.max(PANEL_MIN_HEIGHT, window.innerHeight - 120);
        if (drag.edge === 'left') {
            setPanelWidth(clampPanelSize(drag.startWidth + (drag.startX - e.clientX), PANEL_MIN_WIDTH, PANEL_MAX_WIDTH));
        } else {
            setPanelHeight(clampPanelSize(drag.startHeight + (drag.startY - e.clientY), PANEL_MIN_HEIGHT, maxHeight));
        }
    }, []);

    const endPanelResize = useCallback(() => {
        resizeDrag.current = null;
        window.removeEventListener('pointermove', handlePanelResizeMove);
    }, [handlePanelResizeMove]);

    const startPanelResize = useCallback(
        (edge: 'left' | 'top') =>
            (e: React.PointerEvent) => {
                e.preventDefault();
                const panel = panelRef.current;
                if (!panel) return;
                const rect = panel.getBoundingClientRect();
                resizeDrag.current = {
                    edge,
                    startX: e.clientX,
                    startY: e.clientY,
                    startWidth: rect.width,
                    startHeight: rect.height,
                };
                window.addEventListener('pointermove', handlePanelResizeMove);
                window.addEventListener('pointerup', endPanelResize, { once: true });
            },
        [handlePanelResizeMove, endPanelResize]
    );

    useEffect(() => {
        return () => {
            window.removeEventListener('pointermove', handlePanelResizeMove);
            window.removeEventListener('pointerup', endPanelResize);
        };
    }, [handlePanelResizeMove, endPanelResize]);

    const toggleFavorite = (trackId: string) => {
        setFavorites((prev) =>
            prev.includes(trackId)
                ? prev.filter((id) => id !== trackId)
                : [...prev, trackId]
        );
    };

    const realMusicTracks = playlist.filter((t) => t.id !== 'no-audio');
    const hasLibrary = realMusicTracks.length > 0 || soundEffectsList.length > 0;
    const favoriteTracks = useMemo(() => {
        if (favorites.length === 0) return [];
        const byId = new Map(playlist.map((t) => [t.id, t]));
        return favorites
            .map((id) => byId.get(id))
            .filter((t): t is AudioTrack => Boolean(t));
    }, [favorites, playlist]);

    // Toggle folder expansion
    const toggleFolder = (folderPath: string) => {
        setExpandedFolders(prev => ({
            ...prev,
            [folderPath]: !prev[folderPath]
        }));
    };

    // Function to seek to a specific position in the current track
    const seekTo = useCallback((position: number) => {
        if (!currentTrack?.audioElement) return;

        try {
            // Ensure position is valid
            if (Number.isFinite(position) && position >= 0) {
                const maxDuration = currentTrack.duration || 0;
                const safePosition = Math.min(position, maxDuration);

                // Only set if we have a valid number
                if (Number.isFinite(safePosition)) {
                    // Update the UI immediately for better responsiveness
                    setCurrentTime(safePosition);

                    // Set the actual audio position
                    // eslint-disable-next-line react-hooks/immutability -- audioElement is a DOM node stored in state; assigning currentTime is a media operation, not a React state mutation
                    currentTrack.audioElement.currentTime = safePosition;

                    // If paused, we might want to temporarily play a bit to load the audio at that position
                    if (!isPlaying && currentTrack.audioElement.paused) {
                        const tempPlay = async () => {
                            try {
                                // Play briefly to ensure the position is loaded
                                await currentTrack.audioElement!.play();
                                // Then immediately pause
                                setTimeout(() => {
                                    if (currentTrack.audioElement && !isPlaying) {
                                        currentTrack.audioElement.pause();
                                    }
                                }, 100);
                            } catch (e) {
                                console.warn('Could not briefly play audio to set position:', e);
                            }
                        };

                        // Try to play/pause to ensure the position is loaded
                        tempPlay().catch(e => console.warn(e));
                    }
                }
            }
        } catch (error) {
            console.error('Error seeking in audio:', error);
        }
    }, [currentTrack, isPlaying]);

    // Recursive component to render folder structure
    const renderTrackRow = (track: AudioTrack, type: 'music' | 'effect') => {
        const isCurrent = currentTrack?.id === track.id;
        const isFavorite = favorites.includes(track.id);
        const playable = Boolean(track.url);
        return (
            <div
                key={track.id}
                className={cn(
                    'group flex items-center gap-1 rounded-md px-2 py-1.5 text-xs transition-colors',
                    isCurrent
                        ? 'bg-amber-500/10 ring-1 ring-amber-500/25'
                        : 'hover:bg-muted/50',
                    !playable && 'opacity-40'
                )}
            >
                <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    onClick={() => (type === 'music' ? playTrack(track) : playSoundEffect(track))}
                    disabled={!playable}
                >
                    {isCurrent && isPlaying ? (
                        <EqualizerBars playing />
                    ) : isCurrent ? (
                        <Pause className="h-3 w-3 shrink-0 text-amber-400" />
                    ) : (
                        <Play className="h-3 w-3 shrink-0 text-muted-foreground transition-colors group-hover:text-amber-400" />
                    )}
                    <span className={cn('flex-1 truncate', isCurrent ? 'font-medium text-amber-300' : 'text-foreground/90')}>
                        {track.name}
                    </span>
                    {track.duration ? (
                        <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                            {formatDuration(track.duration)}
                        </span>
                    ) : null}
                </button>
                {type === 'music' && playable && (
                    <button
                        type="button"
                        className={cn(
                            'shrink-0 rounded p-0.5 transition-opacity',
                            isFavorite
                                ? 'text-amber-400'
                                : 'text-muted-foreground opacity-0 hover:text-amber-300 group-hover:opacity-100'
                        )}
                        onClick={() => toggleFavorite(track.id)}
                        title={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
                        aria-label={isFavorite ? `Remove ${track.name} from favorites` : `Add ${track.name} to favorites`}
                        aria-pressed={isFavorite}
                    >
                        {isFavorite ? (
                            <Star className="h-3.5 w-3.5 fill-amber-400" />
                        ) : (
                            <StarOff className="h-3.5 w-3.5" />
                        )}
                    </button>
                )}
            </div>
        );
    };

    const renderFolder = (folder: AudioFolder, path: string, type: 'music' | 'effect') => {
        const folderPath = path ? `${path}/${folder.name}` : folder.name;
        // Keep Music and Effects categories expanded, but collapse others by default
        const isExpanded = folder.name === 'Music' || folder.name === 'Effects' || expandedFolders[folderPath] === true;
        const tracks = folder.tracks.filter((t) => t.id !== 'no-audio');

        return (
            <div key={folderPath} className="ml-1">
                {/* Folder name with expand/collapse toggle */}
                {folder.name !== 'Music' && folder.name !== 'Effects' && (
                    <div
                        className="mt-1 flex cursor-pointer items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                        onClick={() => toggleFolder(folderPath)}
                    >
                        {isExpanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                        <Folder className="mr-1 h-3 w-3 text-amber-500/70" />
                        {folder.name}
                    </div>
                )}

                {/* Folder contents (if expanded) */}
                {isExpanded && (
                    <div className={cn('space-y-0.5', path ? 'ml-3 border-l border-border/40 pl-1.5' : '')}>
                        {tracks.map((track) => renderTrackRow(track, type))}
                        {Object.values(folder.subfolders).map(subfolder =>
                            renderFolder(subfolder, folderPath, type)
                        )}
                    </div>
                )}
            </div>
        );
    };

    useEffect(() => {
        // Initialize audio context and elements
        if (!audioContextRef.current) {
            audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
            gainNodeRef.current = audioContextRef.current.createGain();
            gainNodeRef.current.connect(audioContextRef.current.destination);
        }

        // We no longer need to create our own Audio element as it's handled by the streaming functions
        const effects = activeEffects.current;

        return () => {
            // Clean up tracks and effects when component unmounts
            if (currentTrackRef.current) {
                stopStreamingAudio(currentTrackRef.current);
            }

            // Clean up any active sound effects
            effects.forEach(({ audio, context }) => {
                audio.pause();
                context.close();
            });
            effects.clear();
        };
    }, []);

    useEffect(() => {
        if (gainNodeRef.current) {
            gainNodeRef.current.gain.value = isMuted ? 0 : (volume / 100) * (backgroundVolume / 100);
        }
        // Update volume for all active sound effects
        activeEffects.current.forEach(({ gain }) => {
            gain.gain.value = isMuted ? 0 : (volume / 100) * (effectsVolume / 100);
        });
    }, [volume, isMuted, backgroundVolume, effectsVolume]);

    const fadeIn = useCallback((gainNode: GainNode, duration: number = 2.5) => {
        gainNode.gain.setValueAtTime(0, audioContextRef.current!.currentTime);
        gainNode.gain.linearRampToValueAtTime(
            isMuted ? 0 : (gainNode === gainNodeRef.current ? (volume / 100) * (backgroundVolume / 100) : (volume / 100) * (effectsVolume / 100)),
            audioContextRef.current!.currentTime + duration
        );
    }, [isMuted, volume, backgroundVolume, effectsVolume]);

    const fadeOut = (gainNode: GainNode, duration: number = 3) => {
        gainNode.gain.setValueAtTime(gainNode.gain.value, audioContextRef.current!.currentTime);
        gainNode.gain.linearRampToValueAtTime(0, audioContextRef.current!.currentTime + duration);
    };

    const playTrack = (track: AudioTrack) => {
        if (!track.url) {
            console.error('Track has no URL:', track);
            return;
        }

        // First stop current track if playing
        if (currentTrack && isPlaying) {
            if (gainNodeRef.current) {
                // Fade out current track
                fadeOut(gainNodeRef.current);
            }

            setTimeout(() => {
                if (currentTrack) {
                    stopStreamingAudio(currentTrack);
                }

                startNewTrack(track);
            }, 3000); // Wait for fade out
        } else {
            // No current track, just play the new one
            startNewTrack(track);
        }
    };

    // Create a memoized version of the startNewTrack function
    const startNewTrack = useCallback((track: AudioTrack) => {
        try {
            // Create and set up new audio element for streaming
            const audio = createStreamingAudioElement(track);

            if (audioContextRef.current && gainNodeRef.current) {
                // Resume the audio context if it's suspended
                if (audioContextRef.current.state === 'suspended') {
                    audioContextRef.current.resume()
                        .catch(err => console.error('Error resuming audio context:', err));
                }

                // Connect to gain node if not already connected
                if (!track.audioElement?.mediaConnected && audio) {
                    try {
                        const source = audioContextRef.current.createMediaElementSource(audio);
                        source.connect(gainNodeRef.current);

                        // Mark as connected to prevent reconnection attempts
                        if (track.audioElement) {
                            track.audioElement.mediaConnected = true;
                        }
                    } catch (err: any) {
                        // Check if error is about already being connected
                        if (!err.toString().includes('already been connected')) {
                            console.error('Error connecting audio to context:', err);
                        }
                    }
                }

                // Play the track using our streaming function
                playStreamingAudio(track)
                    .then(() => {
                        fadeIn(gainNodeRef.current!);
                        setIsPlaying(true);
                        setCurrentTrack(track);

                        // Find index in playlist and update
                        const index = playlist.findIndex(t => t.id === track.id);
                        if (index >= 0) {
                            setCurrentIndex(index);
                        }
                    })
                    .catch(error => {
                        // Ignore specific errors to prevent console spam
                        if (!error.toString().includes('user agent') &&
                            !error.toString().includes('user aborted')) {
                            console.error('Error playing track:', error);
                        }
                    });
            }
        } catch (error) {
            console.error('Error in startNewTrack:', error);
        }
    }, [playlist, fadeIn, gainNodeRef, audioContextRef, setIsPlaying, setCurrentTrack, setCurrentIndex]);

    const togglePlay = () => {
        if (!currentTrack) return;

        if (gainNodeRef.current) {
            if (isPlaying) {
                fadeOut(gainNodeRef.current);
                setTimeout(() => {
                    if (currentTrack && currentTrack.audioElement) {
                        currentTrack.audioElement.pause();
                    }
                }, 500);
            } else {
                if (currentTrack && currentTrack.audioElement) {
                    currentTrack.audioElement.play()
                        .then(() => {
                            fadeIn(gainNodeRef.current!);
                        })
                        .catch(error => {
                            console.error('Error playing track:', error);
                        });
                }
            }
            setIsPlaying(!isPlaying);
        }
    };

    const playNext = () => {
        if (playlist.length === 0) return;
        const nextIndex = (currentIndex + 1) % playlist.length;
        setCurrentIndex(nextIndex);
        playTrack(playlist[nextIndex]);
    };

    const playPrevious = () => {
        if (playlist.length === 0) return;
        const prevIndex = (currentIndex - 1 + playlist.length) % playlist.length;
        setCurrentIndex(prevIndex);
        playTrack(playlist[prevIndex]);
    };

    const playSoundEffect = (effect: AudioTrack) => {
        if (!effect.url) {
            console.error('Sound effect has no URL:', effect);
            return;
        }

        // Check if already loading
        if (effect.isLoading) {
            console.log(`Already loading effect ${effect.name}, skipping request`);
            return;
        }

        try {
            // Mark as loading
            effect.isLoading = true;

            // Create streaming audio element
            const audio = createStreamingAudioElement(effect);

            // Ensure audio is set to preload everything
            audio.preload = "auto";

            // Create a separate audio context for this effect
            const context = new (window.AudioContext || (window as any).webkitAudioContext)();

            // Resume context if needed
            if (context.state === 'suspended') {
                context.resume().catch(err => console.error('Error resuming audio context:', err));
            }

            try {
                const source = context.createMediaElementSource(audio);
                const gain = context.createGain();

                source.connect(gain);
                gain.connect(context.destination);

                // Set the initial gain value
                gain.gain.value = isMuted ? 0 : (volume / 100) * (effectsVolume / 100);

                // Track this effect for volume control and cleanup
                const effectObj = { audio, context, gain };
                activeEffects.current.add(effectObj);

                // Fade in the effect
                fadeIn(gain);

                // Set a timeout to prevent indefinite loading
                const timeoutId = setTimeout(() => {
                    console.warn(`Timeout loading sound effect: ${effect.name}`);
                    effect.isLoading = false;
                    cleanupEffect();
                }, 8000); // 8 second timeout

                const cleanupEffect = () => {
                    clearTimeout(timeoutId);
                    try {
                        gain.disconnect();
                        context.close();
                        activeEffects.current.delete(effectObj);
                        effect.isLoading = false;
                    } catch (err) {
                        console.error('Error cleaning up sound effect:', err);
                    }
                };

                // Use canplaythrough instead of canplay for better buffering
                audio.addEventListener('canplaythrough', () => {
                    audio.play()
                        .then(() => {
                            console.log('Sound effect playing:', effect.name);
                        })
                        .catch(error => {
                            console.error('Error playing sound effect:', error);
                            cleanupEffect();
                        });
                }, { once: true });

                // Load the audio
                audio.load();

                // Remove from active effects when it finishes
                audio.onended = () => {
                    cleanupEffect();
                };

                // Also handle errors
                audio.onerror = () => {
                    console.error(`Error loading sound effect: ${effect.name}`);
                    cleanupEffect();
                };
            } catch (err) {
                console.error('Error setting up audio graph for sound effect:', err);
                effect.isLoading = false;
                context.close();
            }
        } catch (err) {
            console.error('Error creating sound effect:', err);
            effect.isLoading = false;
        }
    };

    const stopAllEffects = () => {
        // Use our global stop function to halt all audio
        stopAllAudio();
        setIsPlaying(false);
        setCurrentTime(0);

        // For UI consistency
        activeEffects.current.forEach(({ audio, context, gain }) => {
            try {
                fadeOut(gain, 1);
                setTimeout(() => {
                    audio.pause();
                    audio.currentTime = 0;
                    context.close();
                }, 1000);
            } catch (err) {
                // Ignore errors during cleanup
            }
        });
        activeEffects.current.clear();
    };

    // Format duration in minutes:seconds
    const formatDuration = (seconds: number | undefined) => {
        if (!seconds) return '';
        const minutes = Math.floor(seconds / 60);
        const remainingSeconds = Math.floor(seconds % 60);
        return `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`;
    };

    // Function to handle seeking with keyboard arrows
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            // Only if we have a current track and we're in the soundboard
            if (!currentTrack || !isOpen) return;

            // Skip by 5 seconds with arrow keys
            const skipAmount = 5;
            if (e.key === 'ArrowRight' && currentTrack.audioElement) {
                const newPosition = Math.min(
                    (currentTrack.audioElement.currentTime || 0) + skipAmount,
                    currentTrack.duration || 0
                );
                seekTo(newPosition);
                e.preventDefault();
            } else if (e.key === 'ArrowLeft' && currentTrack.audioElement) {
                const newPosition = Math.max(
                    (currentTrack.audioElement.currentTime || 0) - skipAmount,
                    0
                );
                seekTo(newPosition);
                e.preventDefault();
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [currentTrack, isOpen, seekTo]);

    // Handle drag functionality for the seekbar
    // eslint-disable-next-line react-hooks/immutability -- drag handlers delegate to seekTo, which assigns the media element's currentTime (a DOM operation on a node stored in state)
    useEffect(() => {
        if (!seekBarRef.current) return;

        const handleMouseMove = (e: MouseEvent) => {
            if (isDragging && currentTrack?.duration && seekBarRef.current) {
                const rect = seekBarRef.current.getBoundingClientRect();
                const pos = (e.clientX - rect.left) / rect.width;
                const normalizedPos = Math.max(0, Math.min(1, pos));

                // Just update the visual position during drag
                setCurrentTime(normalizedPos * currentTrack.duration);
            }
        };

        const handleMouseUp = (e: MouseEvent) => {
            if (isDragging && currentTrack?.duration && seekBarRef.current) {
                const rect = seekBarRef.current.getBoundingClientRect();
                const pos = (e.clientX - rect.left) / rect.width;
                const normalizedPos = Math.max(0, Math.min(1, pos));

                // Actually seek when mouse is released
                seekTo(normalizedPos * currentTrack.duration);
                setIsDragging(false);
            }
        };

        if (isDragging) {
            window.addEventListener('mousemove', handleMouseMove);
            window.addEventListener('mouseup', handleMouseUp);
        }

        return () => {
            window.removeEventListener('mousemove', handleMouseMove);
            window.removeEventListener('mouseup', handleMouseUp);
        };
    }, [isDragging, currentTrack, seekTo]);

    if (!isOpen) return null;

    return (
        <div className="fixed bottom-20 right-4 z-[1000]">
            <div
                ref={panelRef}
                className="glass-panel relative flex flex-col overflow-hidden rounded-xl shadow-lg"
                style={{
                    width: panelWidth ?? 320,
                    height: panelHeight ?? undefined,
                    maxHeight: panelHeight === null ? '70vh' : undefined,
                }}
            >
                {/* Resize handles (panel is anchored bottom-right) */}
                <div
                    className="absolute inset-x-0 top-0 z-10 h-1.5 cursor-row-resize touch-none transition-colors hover:bg-amber-400/40"
                    onPointerDown={startPanelResize('top')}
                    title="Drag to resize height"
                />
                <div
                    className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize touch-none transition-colors hover:bg-amber-400/40"
                    onPointerDown={startPanelResize('left')}
                    title="Drag to resize width"
                />
                <GripHorizontal className="pointer-events-none absolute left-1 top-1 z-10 h-3 w-3 text-muted-foreground/40" />

                {/* Header */}
                <div className="flex shrink-0 items-center gap-2 border-b border-border/50 px-4 py-3">
                    <div className="rounded-md bg-amber-500/15 p-1.5">
                        <Music className="h-4 w-4 text-amber-400" />
                    </div>
                    <span className="text-sm font-semibold text-foreground">Soundboard</span>
                    <div className="ml-auto flex items-center gap-1">
                        <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                            onClick={loadAudioFiles}
                            title="Refresh audio files"
                            aria-label="Refresh audio files"
                        >
                            <RefreshCw className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                            onClick={stopAllEffects}
                            title="Stop all sounds"
                            aria-label="Stop all sounds"
                        >
                            <Square className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                            onClick={onClose}
                            title="Close soundboard"
                            aria-label="Close soundboard"
                        >
                            <X className="h-3.5 w-3.5" />
                        </Button>
                    </div>
                </div>

                {/* Scrollable content */}
                <div className="glass-panel-scroll flex-1 space-y-4 overflow-y-auto px-4 py-3">

                    {loading && (
                        <div className="flex items-center justify-center gap-2 py-3 text-xs text-muted-foreground">
                            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                            Loading audio files…
                        </div>
                    )}

                    {/* Player card: now playing + seek + transport */}
                    {currentTrack && (
                        <div className="space-y-2.5 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2.5">
                            <div className="flex min-w-0 items-center gap-2">
                                <EqualizerBars playing={isPlaying} />
                                <span className="flex-1 truncate text-xs font-medium text-foreground">
                                    {currentTrack.name}
                                </span>
                            </div>
                            <div className="flex items-center gap-2 text-[10px] tabular-nums text-muted-foreground">
                                <span className="w-8 shrink-0 text-right">{formatDuration(currentTime)}</span>
                                <div
                                    ref={seekBarRef}
                                    className="group relative flex h-3 flex-1 cursor-pointer items-center"
                                    onMouseDown={() => setIsDragging(true)}
                                >
                                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted-foreground/25">
                                        {currentTrack.duration ? (
                                            <div
                                                className="h-full rounded-full bg-amber-500"
                                                style={{ width: `${(currentTime / currentTrack.duration) * 100}%` }}
                                            />
                                        ) : null}
                                    </div>
                                    {currentTrack.duration ? (
                                        <div
                                            className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 rounded-full border border-amber-200/60 bg-amber-400 opacity-0 shadow transition-opacity group-hover:opacity-100"
                                            style={{ left: `${(currentTime / currentTrack.duration) * 100}%` }}
                                        />
                                    ) : null}
                                    <div
                                        className="absolute inset-0"
                                        onClick={(e) => {
                                            if (currentTrack.duration && currentTrack.duration > 0) {
                                                const rect = e.currentTarget.getBoundingClientRect();
                                                const pos = (e.clientX - rect.left) / rect.width;
                                                // Ensure pos is between 0 and 1
                                                const normalizedPos = Math.max(0, Math.min(1, pos));
                                                seekTo(normalizedPos * currentTrack.duration);
                                            }
                                        }}
                                    />
                                </div>
                                <span className="w-8 shrink-0">{formatDuration(currentTrack.duration)}</span>
                            </div>
                            <div className="flex items-center justify-center gap-3">
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-8 w-8 rounded-full p-0 text-muted-foreground hover:text-foreground"
                                    onClick={playPrevious}
                                    disabled={playlist.length === 0}
                                >
                                    <SkipBack className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                    size="sm"
                                    className="h-9 w-9 rounded-full bg-amber-500 p-0 text-zinc-950 shadow-md hover:bg-amber-400"
                                    onClick={togglePlay}
                                    disabled={!currentTrack.url}
                                >
                                    {isPlaying ? (
                                        <Pause className="h-4 w-4" />
                                    ) : (
                                        <Play className="h-4 w-4" />
                                    )}
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-8 w-8 rounded-full p-0 text-muted-foreground hover:text-foreground"
                                    onClick={playNext}
                                    disabled={playlist.length === 0}
                                >
                                    <SkipForward className="h-3.5 w-3.5" />
                                </Button>
                            </div>
                        </div>
                    )}

                    {!loading && !hasLibrary && (
                        <div className="flex flex-col items-center gap-2 py-8 text-center">
                            <Music className="h-7 w-7 text-muted-foreground/50" />
                            <p className="text-xs text-muted-foreground">No audio files yet.</p>
                            <p className="max-w-52 text-[11px] text-muted-foreground/70">
                                Add files to the server sound library, then hit refresh.
                            </p>
                        </div>
                    )}

                    {hasLibrary && favoriteTracks.length > 0 && (
                        <div className="space-y-1.5">
                            <SectionHeader
                                icon={<Star className="h-3.5 w-3.5 text-amber-400" />}
                                label="Favorites"
                                count={favoriteTracks.length}
                            />
                            <div className="space-y-0.5">
                                {favoriteTracks.map((track) => renderTrackRow(track, 'music'))}
                            </div>
                        </div>
                    )}

                    {hasLibrary && (
                        <div className="space-y-1.5">
                            <SectionHeader
                                icon={<ListMusic className="h-3.5 w-3.5 text-amber-400/80" />}
                                label="Background Music"
                                count={realMusicTracks.length}
                            />
                            {realMusicTracks.length === 0 ? (
                                <p className="px-2 py-1 text-[11px] text-muted-foreground/70">No tracks yet.</p>
                            ) : (
                                renderFolder(folderStructure.music, '', 'music')
                            )}
                        </div>
                    )}

                    {hasLibrary && (
                        <div className="space-y-1.5">
                            <SectionHeader
                                icon={<Zap className="h-3.5 w-3.5 text-amber-400/80" />}
                                label="Sound Effects"
                                count={soundEffectsList.length}
                            />
                            {soundEffectsList.length === 0 ? (
                                <p className="px-2 py-1 text-[11px] text-muted-foreground/70">No effects yet.</p>
                            ) : (
                                renderFolder(folderStructure.effects, '', 'effect')
                            )}
                        </div>
                    )}

                </div>

                {/* Volume footer (pinned) */}
                <div className="shrink-0 border-t border-border/50">
                    <div className="flex items-center gap-1 px-3 py-2">
                        <button
                            type="button"
                            className="flex flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                            onClick={() => setVolumeControlsVisible(!volumeControlsVisible)}
                            aria-expanded={volumeControlsVisible}
                        >
                            {volumeControlsVisible ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                            )}
                            <Volume2 className={cn('h-3.5 w-3.5', isMuted ? 'text-muted-foreground/60' : 'text-amber-400')} />
                            <span className="font-medium">Volume</span>
                            {!volumeControlsVisible && (
                                <span className="ml-auto text-[10px] tabular-nums">
                                    {isMuted ? 'muted' : `${volume}%`}
                                </span>
                            )}
                        </button>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 w-7 shrink-0 p-0"
                            onClick={() => setIsMuted(!isMuted)}
                            title={isMuted ? 'Unmute' : 'Mute'}
                            aria-label={isMuted ? 'Unmute' : 'Mute'}
                        >
                            {isMuted ? (
                                <VolumeX className="h-3.5 w-3.5 text-red-400/80" />
                            ) : (
                                <Volume2 className="h-3.5 w-3.5 text-muted-foreground" />
                            )}
                        </Button>
                    </div>
                    {volumeControlsVisible && (
                        <div className="space-y-2.5 px-4 pb-3 pt-1">
                            <VolumeRow
                                icon={<Music className="h-3 w-3" />}
                                label="Master"
                                value={volume}
                                onChange={setVolume}
                            />
                            <VolumeRow
                                icon={<ListMusic className="h-3 w-3" />}
                                label="Background Music"
                                value={backgroundVolume}
                                onChange={setBackgroundVolume}
                            />
                            <VolumeRow
                                icon={<Volume2 className="h-3 w-3" />}
                                label="Sound Effects"
                                value={effectsVolume}
                                onChange={setEffectsVolume}
                            />
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}; 