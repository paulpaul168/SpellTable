'use client';

import React, { useState } from 'react';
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
import { monsterImageUrl, monsterService } from '@/services/monster_service';
import { toast } from '@/components/ui/use-toast';
import {
    AURORA_MONSTER_PREFIX,
    FC5_MONSTER_PREFIX,
} from '@/types/monster';

function displayMonsterName(raw: string | undefined, fallback: string): string {
    if (!raw) return fallback;
    if (raw.startsWith(AURORA_MONSTER_PREFIX)) {
        return raw.slice(AURORA_MONSTER_PREFIX.length).replace(/[-_]/g, ' ');
    }
    if (raw.startsWith(FC5_MONSTER_PREFIX)) {
        return raw.slice(FC5_MONSTER_PREFIX.length).replace(/[-_]/g, ' ');
    }
    return raw;
}

interface CombatantArtDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    initialName: string;
    monsterName?: string;
    onApplied: (imagePath: string) => void;
}

export function CombatantArtDialog({
    open,
    onOpenChange,
    initialName,
    monsterName,
    onApplied,
}: CombatantArtDialogProps) {
    const [name, setName] = useState(() =>
        displayMonsterName(monsterName, initialName)
    );
    const [previewPath, setPreviewPath] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const [prevInit, setPrevInit] = useState({
        open,
        initialName,
        monsterName,
    });
    if (
        prevInit.open !== open ||
        prevInit.initialName !== initialName ||
        prevInit.monsterName !== monsterName
    ) {
        setPrevInit({ open, initialName, monsterName });
        if (!open) {
            setPreviewPath(null);
            setBusy(false);
        } else {
            setName(displayMonsterName(monsterName, initialName));
            setPreviewPath(null);
        }
    }

    const handlePreview = async () => {
        const trimmed = name.trim();
        if (!trimmed) {
            toast({
                title: 'Name required',
                description: 'Enter a monster name to search on D&D Beyond.',
                variant: 'destructive',
            });
            return;
        }
        setBusy(true);
        try {
            const result = await monsterService.previewMonsterArt(trimmed);
            setPreviewPath(result.previewPath);
            toast({ title: 'Preview ready', description: trimmed });
        } catch (error) {
            toast({
                title: 'Preview failed',
                description:
                    error instanceof Error ? error.message : 'Could not fetch art',
                variant: 'destructive',
            });
        } finally {
            setBusy(false);
        }
    };

    const handleApply = async () => {
        const trimmed = name.trim();
        if (!trimmed) return;
        setBusy(true);
        try {
            const result = await monsterService.applyMonsterArt(
                trimmed,
                previewPath,
                true
            );
            onApplied(result.image_path);
            onOpenChange(false);
            toast({ title: 'Art applied', description: trimmed });
        } catch (error) {
            toast({
                title: 'Apply failed',
                description:
                    error instanceof Error ? error.message : 'Could not save art',
                variant: 'destructive',
            });
        } finally {
            setBusy(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>Fetch monster art</DialogTitle>
                    <DialogDescription>
                        Search D&D Beyond by name, preview, then apply to this
                        combatant (saved locally).
                    </DialogDescription>
                </DialogHeader>
                <div className="space-y-3">
                    <div className="space-y-1.5">
                        <Label htmlFor="art-monster-name">Monster name</Label>
                        <Input
                            id="art-monster-name"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder="e.g. Goblin"
                            disabled={busy}
                        />
                    </div>
                    <div className="flex min-h-[12rem] items-center justify-center overflow-hidden rounded-md border border-border bg-muted/30">
                        {previewPath ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                                src={monsterImageUrl(previewPath)}
                                alt={name || 'Preview'}
                                className="max-h-64 max-w-full object-contain"
                            />
                        ) : (
                            <p className="px-4 text-center text-sm text-muted-foreground">
                                Preview will appear here
                            </p>
                        )}
                    </div>
                </div>
                <DialogFooter className="gap-2 sm:gap-0">
                    <Button
                        type="button"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => void handlePreview()}
                    >
                        {busy && !previewPath ? 'Fetching…' : 'Preview'}
                    </Button>
                    <Button
                        type="button"
                        disabled={busy || (!previewPath && !name.trim())}
                        onClick={() => void handleApply()}
                    >
                        Apply
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
