'use client';

import { useState } from 'react';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Slider } from './ui/slider';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from './ui/dialog';
import { CompassRose, type CompassCorner } from './CompassRose';
import type { CompassSettings } from '@/types/map';

interface CompassSettingsDialogProps {
    open: boolean;
    onClose: () => void;
    compass: CompassSettings | undefined;
    onUpdate: (compass: CompassSettings) => void;
}

const DEFAULT_COMPASS: CompassSettings = {
    visible: true,
    corner: 'top-right',
    rotation: 0,
};

const CORNERS: { value: CompassCorner; label: string }[] = [
    { value: 'top-left', label: 'Top left' },
    { value: 'top-right', label: 'Top right' },
    { value: 'bottom-left', label: 'Bottom left' },
    { value: 'bottom-right', label: 'Bottom right' },
];

export function CompassSettingsDialog({
    open,
    onClose,
    compass,
    onUpdate,
}: CompassSettingsDialogProps) {
    const [prevOpen, setPrevOpen] = useState(open);
    const [draft, setDraft] = useState<CompassSettings>(compass ?? DEFAULT_COMPASS);

    // Reseed the draft whenever the dialog opens (render-phase pattern).
    if (prevOpen !== open) {
        setPrevOpen(open);
        if (open) {
            setDraft(compass ?? DEFAULT_COMPASS);
        }
    }

    const handleApply = () => {
        onUpdate({ ...draft });
        onClose();
    };

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (!next) onClose();
            }}
        >
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle>Compass</DialogTitle>
                    <DialogDescription>
                        Show a compass rose in a corner of the play area so players can call out
                        directions. Visible to the DM, viewers, and the table hub.
                    </DialogDescription>
                </DialogHeader>
                <div className="space-y-4">
                    <div className="flex items-center gap-2">
                        <Checkbox
                            id="compass-visible"
                            checked={draft.visible}
                            onCheckedChange={(checked) =>
                                setDraft((d) => ({ ...d, visible: checked === true }))
                            }
                        />
                        <label htmlFor="compass-visible" className="cursor-pointer text-sm">
                            Show compass on the play area
                        </label>
                    </div>

                    <div className="space-y-1.5">
                        <Label className="text-xs text-muted-foreground">Corner</Label>
                        <div className="grid grid-cols-2 gap-2">
                            {CORNERS.map((c) => (
                                <button
                                    key={c.value}
                                    type="button"
                                    onClick={() => setDraft((d) => ({ ...d, corner: c.value }))}
                                    className={
                                        draft.corner === c.value
                                            ? 'rounded-md border border-amber-400/70 bg-amber-500/10 px-2 py-1.5 text-xs text-amber-300 ring-1 ring-amber-500/30'
                                            : 'rounded-md border border-border/60 px-2 py-1.5 text-xs text-muted-foreground hover:text-foreground'
                                    }
                                >
                                    {c.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                            <Label className="text-xs text-muted-foreground">
                                Rotation (degrees clockwise)
                            </Label>
                            <div className="flex items-center gap-1">
                                <Input
                                    type="number"
                                    min={0}
                                    max={359}
                                    value={draft.rotation}
                                    onChange={(e) => {
                                        const parsed = parseInt(e.target.value, 10);
                                        setDraft((d) => ({
                                            ...d,
                                            rotation: Number.isNaN(parsed)
                                                ? 0
                                                : Math.min(359, Math.max(0, parsed)),
                                        }));
                                    }}
                                    className="h-7 w-16 text-xs"
                                />
                                <span className="text-xs text-muted-foreground">°</span>
                            </div>
                        </div>
                        <Slider
                            value={[draft.rotation]}
                            min={0}
                            max={359}
                            step={1}
                            onValueChange={(values) =>
                                setDraft((d) => ({ ...d, rotation: values[0] ?? 0 }))
                            }
                            aria-label="Compass rotation"
                            className="[&>span:first-child]:bg-muted-foreground/25 [&>span:first-child>span]:bg-amber-500 [&>span:last-child]:border-amber-400/70 [&>span:last-child]:bg-amber-500"
                        />
                    </div>

                    <div className="relative h-32 overflow-hidden rounded-md border border-border/60 bg-muted/30">
                        <CompassRose corner={draft.corner} rotation={draft.rotation} size={44} />
                        <span className="pointer-events-none absolute bottom-1 right-2 text-[10px] text-muted-foreground/70">
                            Preview
                        </span>
                    </div>

                    <div className="flex justify-end gap-2">
                        <Button variant="outline" onClick={onClose}>
                            Cancel
                        </Button>
                        <Button onClick={handleApply}>Apply</Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}