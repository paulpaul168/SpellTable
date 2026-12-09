'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/components/ui/use-toast';
import { AuthedImage } from '@/components/AuthedImage';
import { authService } from '@/services/auth';
import {
    DEFAULT_TAVERN_PROMPT,
    tavernArtUrl,
    tavernService,
} from '@/services/tavern';

interface TavernArtProps {
    campaignId: number;
}

function formatElapsed(totalSeconds: number): string {
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
}

function generationPhase(progress: number): string {
    if (progress >= 100) return 'Done — saved to maps library';
    if (progress >= 70) return 'Finishing render…';
    if (progress >= 25) return 'Rendering tavern art…';
    return 'Sending prompt to ComfyUI…';
}

export function TavernArt({ campaignId }: TavernArtProps) {
    const { toast } = useToast();
    const [exists, setExists] = useState(false);
    const [checking, setChecking] = useState(true);
    const [revision, setRevision] = useState(0);
    const [dialogOpen, setDialogOpen] = useState(false);
    const [prompt, setPrompt] = useState(DEFAULT_TAVERN_PROMPT);
    const [busy, setBusy] = useState(false);
    const [genProgress, setGenProgress] = useState(0);
    const [elapsedSec, setElapsedSec] = useState(0);
    const progressTimer = useRef<ReturnType<typeof setInterval> | null>(null);
    const artUrl = tavernArtUrl(campaignId, revision);

    const clearTimers = () => {
        if (progressTimer.current !== null) {
            clearInterval(progressTimer.current);
            progressTimer.current = null;
        }
    };

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            setChecking(true);
            try {
                const res = await fetch(artUrl, {
                    method: 'HEAD',
                    headers: { ...authService.getAuthHeader() },
                });
                if (!cancelled) setExists(res.ok);
            } catch {
                if (!cancelled) setExists(false);
            } finally {
                if (!cancelled) setChecking(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [artUrl]);

    useEffect(() => {
        return () => {
            if (progressTimer.current !== null) {
                clearInterval(progressTimer.current);
                progressTimer.current = null;
            }
        };
    }, []);

    const handleGenerate = async () => {
        const started = Date.now();
        setBusy(true);
        setGenProgress(0);
        setElapsedSec(0);
        clearTimers();
        progressTimer.current = setInterval(() => {
            setGenProgress((p) => (p < 90 ? p + 3 : p));
            setElapsedSec(Math.floor((Date.now() - started) / 1000));
        }, 500);
        try {
            await tavernService.generateArt(campaignId, prompt.trim() || null);
            clearTimers();
            setGenProgress(100);
            setExists(true);
            setRevision((r) => r + 1);
            toast({
                title: 'Tavern art generated',
                description: 'Saved in the maps library under Taverns.',
            });
            setTimeout(() => setDialogOpen(false), 700);
        } catch (e) {
            clearTimers();
            setGenProgress(0);
            toast({
                title: 'Generation failed',
                description: e instanceof Error ? e.message : 'ComfyUI error',
                variant: 'destructive',
            });
        } finally {
            setBusy(false);
        }
    };

    const handleDelete = async () => {
        if (
            !window.confirm('Delete the generated tavern art? This cannot be undone.')
        ) {
            return;
        }
        try {
            setBusy(true);
            await tavernService.deleteArt(campaignId);
            setExists(false);
            setRevision((r) => r + 1);
            toast({ title: 'Tavern art deleted', description: 'The generated image was removed.' });
        } catch (e) {
            toast({
                title: 'Delete failed',
                description: e instanceof Error ? e.message : 'Error',
                variant: 'destructive',
            });
        } finally {
            setBusy(false);
        }
    };

    return (
        <Card className="bg-white dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700">
            <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between space-y-0">
                <CardTitle className="text-lg text-zinc-900 dark:text-zinc-100">Tavern art</CardTitle>
                {exists && (
                    <div className="flex gap-2">
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setDialogOpen(true)}
                            disabled={busy}
                        >
                            Regenerate
                        </Button>
                        <Button
                            size="sm"
                            variant="destructive"
                            onClick={() => void handleDelete()}
                            disabled={busy}
                        >
                            Delete
                        </Button>
                    </div>
                )}
            </CardHeader>
            <CardContent className="space-y-3">
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    AI-generated banner via ComfyUI, stored in the maps library under Taverns — place it
                    on the gameboard with the usual map picker.
                </p>
                {checking ? (
                    <div className="text-sm text-zinc-500 dark:text-zinc-400">Checking for art…</div>
                ) : exists ? (
                    <AuthedImage
                        src={artUrl}
                        alt="Tavern banner art"
                        className="w-full max-h-64 object-cover rounded-md border border-zinc-200 dark:border-zinc-700"
                    />
                ) : (
                    <Button
                        onClick={() => setDialogOpen(true)}
                        disabled={busy}
                        className="bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900"
                    >
                        Generate tavern art
                    </Button>
                )}
            </CardContent>

            <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
                <DialogContent className="max-w-lg bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-700">
                    <DialogHeader>
                        <DialogTitle>{exists ? 'Regenerate tavern art' : 'Generate tavern art'}</DialogTitle>
                        <DialogDescription>
                            Rendered with ComfyUI (takes roughly a minute). An empty prompt uses the
                            built-in tavern default.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-3">
                        <div className="space-y-1">
                            <Label>Prompt</Label>
                            <textarea
                                value={prompt}
                                onChange={(e) => setPrompt(e.target.value)}
                                disabled={busy}
                                className="w-full h-28 p-2 border border-zinc-200 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 font-mono text-xs disabled:opacity-60"
                            />
                        </div>
                        {busy && (
                            <div className="space-y-2 rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900/60 p-3">
                                <div className="flex items-center justify-between gap-2 text-xs">
                                    <span className="text-zinc-700 dark:text-zinc-300">
                                        {generationPhase(genProgress)}
                                    </span>
                                    <span className="tabular-nums text-zinc-500 dark:text-zinc-400 shrink-0">
                                        {formatElapsed(elapsedSec)} elapsed
                                    </span>
                                </div>
                                <Progress value={genProgress} className="h-2 [&>div]:bg-amber-500" />
                            </div>
                        )}
                        <div className="flex justify-end gap-2 pt-2">
                            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={busy}>
                                Cancel
                            </Button>
                            <Button
                                onClick={() => void handleGenerate()}
                                disabled={busy || !prompt.trim()}
                            >
                                {busy ? `Generating… ${formatElapsed(elapsedSec)}` : 'Generate'}
                            </Button>
                        </div>
                    </div>
                </DialogContent>
            </Dialog>
        </Card>
    );
}