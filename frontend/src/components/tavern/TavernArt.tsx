'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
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

export function TavernArt({ campaignId }: TavernArtProps) {
    const { toast } = useToast();
    const [exists, setExists] = useState(false);
    const [checking, setChecking] = useState(true);
    const [revision, setRevision] = useState(0);
    const [dialogOpen, setDialogOpen] = useState(false);
    const [prompt, setPrompt] = useState(DEFAULT_TAVERN_PROMPT);
    const [busy, setBusy] = useState(false);
    const artUrl = tavernArtUrl(campaignId, revision);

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

    const handleGenerate = async () => {
        try {
            setBusy(true);
            await tavernService.generateArt(campaignId, prompt.trim() || null);
            setExists(true);
            setRevision((r) => r + 1);
            setDialogOpen(false);
            toast({
                title: 'Tavern art generated',
                description: 'Saved in the maps library under Taverns.',
            });
        } catch (e) {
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
                                className="w-full h-28 p-2 border border-zinc-200 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 font-mono text-xs"
                            />
                        </div>
                        <div className="flex justify-end gap-2 pt-2">
                            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={busy}>
                                Cancel
                            </Button>
                            <Button
                                onClick={() => void handleGenerate()}
                                disabled={busy || !prompt.trim()}
                            >
                                {busy ? 'Generating…' : 'Generate'}
                            </Button>
                        </div>
                    </div>
                </DialogContent>
            </Dialog>
        </Card>
    );
}