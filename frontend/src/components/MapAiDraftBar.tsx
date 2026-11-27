'use client';

import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import {
    acceptAiDraft,
    discardAiDraft,
    type AiAcceptLayerResult,
} from '@/services/mapAi';
import { useToast } from '@/components/ui/use-toast';
import { Check, X, Eye, EyeOff } from 'lucide-react';

export interface ActiveMapDraft {
    draftId: string;
    mapKey: string;
    previewUrl: string;
    prompt?: string;
}

interface MapAiDraftBarProps {
    draft: ActiveMapDraft;
    showDraft: boolean;
    onToggleShowDraft: () => void;
    onCleared: () => void;
    onAccepted: (layer: AiAcceptLayerResult) => void;
}

export const MapAiDraftBar: React.FC<MapAiDraftBarProps> = ({
    draft,
    showDraft,
    onToggleShowDraft,
    onCleared,
    onAccepted,
}) => {
    const { toast } = useToast();
    const [busy, setBusy] = useState(false);
    const [confirmOpen, setConfirmOpen] = useState(false);

    const confirmAccept = async () => {
        setBusy(true);
        try {
            const layer = await acceptAiDraft(draft.draftId);
            setConfirmOpen(false);
            toast({
                title: 'Layer added',
                description: 'Players see the overlay; remove it anytime from the map list.',
            });
            onAccepted(layer);
        } catch (e) {
            toast({
                title: 'Accept failed',
                description: e instanceof Error ? e.message : 'Unknown error',
                variant: 'destructive',
            });
        } finally {
            setBusy(false);
        }
    };

    const handleDiscard = async () => {
        setBusy(true);
        try {
            await discardAiDraft(draft.draftId);
            toast({ title: 'Draft discarded' });
            onCleared();
        } catch (e) {
            toast({
                title: 'Discard failed',
                description: e instanceof Error ? e.message : 'Unknown error',
                variant: 'destructive',
            });
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <div className="pointer-events-auto fixed bottom-4 left-1/2 z-[2000] flex -translate-x-1/2 flex-wrap items-center gap-2 rounded-lg border border-amber-500/50 bg-zinc-950/95 px-3 py-2 shadow-lg">
                <span className="text-xs text-amber-200 max-w-[220px] truncate" title={draft.prompt}>
                    AI draft (players still see the old map)
                </span>
                <Button
                    size="sm"
                    variant="outline"
                    className="h-8 gap-1"
                    disabled={busy}
                    onClick={onToggleShowDraft}
                >
                    {showDraft ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    {showDraft ? 'Show live' : 'Show draft'}
                </Button>
                <Button
                    size="sm"
                    className="h-8 gap-1"
                    disabled={busy}
                    onClick={() => setConfirmOpen(true)}
                >
                    <Check className="h-3.5 w-3.5" />
                    Accept as layer
                </Button>
                <Button
                    size="sm"
                    variant="destructive"
                    className="h-8 gap-1"
                    disabled={busy}
                    onClick={() => void handleDiscard()}
                >
                    <X className="h-3.5 w-3.5" />
                    Discard
                </Button>
            </div>

            <Dialog open={confirmOpen} onOpenChange={(open) => !busy && setConfirmOpen(open)}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>Accept as layer</DialogTitle>
                        <DialogDescription>
                            Add this AI result as a removable layer on the map? The original map
                            file is kept. Players will see the overlay after you accept.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            disabled={busy}
                            onClick={() => setConfirmOpen(false)}
                        >
                            Cancel
                        </Button>
                        <Button disabled={busy} onClick={() => void confirmAccept()}>
                            {busy ? 'Adding…' : 'Add layer'}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
};
