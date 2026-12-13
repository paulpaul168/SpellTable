'use client';

import React, { useState } from 'react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AuthedImage } from '@/components/AuthedImage';
import type { SceneImage } from '@/types/map';
import { getApiUrl } from '@/utils/api';
import { authService } from '@/services/auth';
import { toast } from '@/components/ui/use-toast';
import { cn } from '@/lib/utils';

function sceneImageUrl(path: string): string {
    return `${getApiUrl()}/scenes/image/${encodeURI(path)}`;
}

interface TableHandoutDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    sceneImages: SceneImage[];
    onPush: (handout: { kind: 'scene'; path: string; name?: string }) => void;
}

export function TableHandoutDialog({
    open,
    onOpenChange,
    sceneImages,
    onPush,
}: TableHandoutDialogProps) {
    const [uploading, setUploading] = useState(false);
    const [title, setTitle] = useState('');
    const [selectedImageId, setSelectedImageId] = useState<string | null>(null);

    const [prevOpen, setPrevOpen] = useState(open);
    if (prevOpen !== open) {
        setPrevOpen(open);
        if (!open) {
            setUploading(false);
            setTitle('');
            setSelectedImageId(null);
        }
    }

    const displayTitle = title.trim();

    const pushHandout = (path: string) => {
        onPush({
            kind: 'scene',
            path,
            name: displayTitle || undefined,
        });
        onOpenChange(false);
        toast({
            title: 'Handout sent',
            description: displayTitle || 'Shown on the table hub',
        });
    };

    const handleUpload = async (file: File | null) => {
        if (!file) return;
        setUploading(true);
        try {
            const form = new FormData();
            form.append('file', file);
            const response = await fetch(`${getApiUrl()}/scenes/table-handout`, {
                method: 'POST',
                headers: { ...authService.getAuthHeader() },
                body: form,
            });
            if (!response.ok) {
                const err = await response.json().catch(() => ({}));
                throw new Error(err.detail || 'Upload failed');
            }
            const data = (await response.json()) as { path: string; name: string };
            pushHandout(data.path);
        } catch (error) {
            toast({
                title: 'Upload failed',
                description:
                    error instanceof Error ? error.message : 'Could not upload handout',
                variant: 'destructive',
            });
        } finally {
            setUploading(false);
        }
    };

    const handlePushSelected = () => {
        const img = sceneImages.find((i) => i.id === selectedImageId);
        if (!img) {
            toast({
                title: 'Pick an image',
                description: 'Select a scene image or upload a new file.',
                variant: 'destructive',
            });
            return;
        }
        pushHandout(img.path);
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>Push handout to table</DialogTitle>
                    <DialogDescription>
                        Shown on the player /table hub only — the map viewer is unchanged.
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-4">
                    <div className="space-y-1.5">
                        <Label htmlFor="handout-title">Title for players</Label>
                        <Input
                            id="handout-title"
                            value={title}
                            onChange={(e) => setTitle(e.target.value)}
                            placeholder="e.g. Letter from Strahd"
                            autoFocus
                        />
                        <p className="text-xs text-muted-foreground">
                            Players see this label — not the file name.
                        </p>
                    </div>

                    <div className="flex flex-wrap gap-2">
                        <Button type="button" variant="default" disabled={uploading} asChild>
                            <label className="cursor-pointer">
                                {uploading ? 'Uploading…' : 'Upload & push'}
                                <input
                                    type="file"
                                    accept="image/*"
                                    className="hidden"
                                    disabled={uploading}
                                    onChange={(e) => {
                                        const file = e.target.files?.[0] ?? null;
                                        void handleUpload(file);
                                        e.target.value = '';
                                    }}
                                />
                            </label>
                        </Button>
                        {sceneImages.length > 0 && (
                            <Button
                                type="button"
                                variant="secondary"
                                disabled={!selectedImageId || uploading}
                                onClick={handlePushSelected}
                            >
                                Push selected
                            </Button>
                        )}
                    </div>

                    {sceneImages.length > 0 ? (
                        <div className="space-y-2">
                            <p className="text-sm text-muted-foreground">
                                Or pick a scene image
                            </p>
                            <div className="grid max-h-64 grid-cols-2 gap-2 overflow-y-auto">
                                {sceneImages.map((img) => (
                                    <button
                                        key={img.id}
                                        type="button"
                                        className={cn(
                                            'overflow-hidden rounded-md border text-left transition',
                                            selectedImageId === img.id
                                                ? 'border-primary ring-2 ring-primary/40'
                                                : 'border-border hover:border-primary/60'
                                        )}
                                        onClick={() => setSelectedImageId(img.id)}
                                    >
                                        <AuthedImage
                                            src={sceneImageUrl(img.path)}
                                            alt="Scene image"
                                            className="h-24 w-full object-cover"
                                        />
                                    </button>
                                ))}
                            </div>
                        </div>
                    ) : (
                        <p className="text-sm text-muted-foreground">
                            No scene images yet. Upload a letter or prop above.
                        </p>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}
