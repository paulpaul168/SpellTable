'use client';

import { useState } from 'react';
import { BookOpen, Pencil, Plus, ScrollText, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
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
import { tavernService, TavernLedgerEntry } from '@/services/tavern';
import { TavernSectionProps } from './shared';

export function TavernLedger({ campaign, bundle, isAdmin, saving, onSaving, onBundle }: TavernSectionProps) {
    const { toast } = useToast();
    const { ledger, state } = bundle;

    const [ledgerEditOpen, setLedgerEditOpen] = useState(false);
    const [ledgerEditTarget, setLedgerEditTarget] = useState<TavernLedgerEntry | null>(null);
    const [ledgerEditDay, setLedgerEditDay] = useState('');
    const [ledgerEditNet, setLedgerEditNet] = useState('');

    const [ledgerManualOpen, setLedgerManualOpen] = useState(false);
    const [ledgerManualDay, setLedgerManualDay] = useState('');
    const [ledgerManualNet, setLedgerManualNet] = useState('');
    const [ledgerManualNote, setLedgerManualNote] = useState('');

    const openLedgerEdit = (e: TavernLedgerEntry) => {
        setLedgerEditTarget(e);
        setLedgerEditDay(String(e.settled_day));
        setLedgerEditNet(String(e.net_change_gp));
        setLedgerEditOpen(true);
    };

    const saveLedgerEdit = async () => {
        if (!ledgerEditTarget || !isAdmin) return;
        const day = parseInt(ledgerEditDay, 10);
        const net = parseInt(ledgerEditNet, 10);
        if (Number.isNaN(day) || day < 0) {
            toast({ title: 'Invalid day', description: 'Use a non-negative campaign day.', variant: 'destructive' });
            return;
        }
        if (Number.isNaN(net)) {
            toast({ title: 'Invalid amount', description: 'Net change must be a whole number (gp).', variant: 'destructive' });
            return;
        }
        try {
            onSaving(true);
            const b = await tavernService.patchLedgerEntry(campaign.id, ledgerEditTarget.id, {
                settled_day: day,
                net_change_gp: net,
            });
            onBundle(b);
            setLedgerEditOpen(false);
            setLedgerEditTarget(null);
            toast({ title: 'Ledger updated', description: 'Treasury adjusted if net amount changed.' });
        } catch (err) {
            toast({
                title: 'Error',
                description: err instanceof Error ? err.message : 'Failed',
                variant: 'destructive',
            });
        } finally {
            onSaving(false);
        }
    };

    const removeLedgerEntry = async (e: TavernLedgerEntry) => {
        if (!isAdmin) return;
        if (
            !window.confirm(
                `Remove ledger line (day ${e.settled_day}, ${e.net_change_gp >= 0 ? '+' : ''}${e.net_change_gp} gp)? Treasury will be adjusted.`
            )
        ) {
            return;
        }
        try {
            onSaving(true);
            const b = await tavernService.deleteLedgerEntry(campaign.id, e.id);
            onBundle(b);
            toast({ title: 'Removed', description: 'Ledger entry deleted; treasury updated.' });
        } catch (err) {
            toast({
                title: 'Error',
                description: err instanceof Error ? err.message : 'Failed',
                variant: 'destructive',
            });
        } finally {
            onSaving(false);
        }
    };

    const saveManualLedger = async () => {
        if (!isAdmin) return;
        const day = parseInt(ledgerManualDay, 10);
        const net = parseInt(ledgerManualNet, 10);
        if (Number.isNaN(day) || day < 0) {
            toast({ title: 'Invalid day', description: 'Use a non-negative campaign day.', variant: 'destructive' });
            return;
        }
        if (Number.isNaN(net)) {
            toast({ title: 'Invalid amount', description: 'Net change must be a whole number (gp).', variant: 'destructive' });
            return;
        }
        try {
            onSaving(true);
            const b = await tavernService.createLedgerEntry(campaign.id, {
                settled_day: day,
                net_change_gp: net,
                note: ledgerManualNote.trim() || undefined,
            });
            onBundle(b);
            setLedgerManualOpen(false);
            setLedgerManualDay('');
            setLedgerManualNet('');
            setLedgerManualNote('');
            toast({ title: 'Ledger line added', description: 'Treasury updated.' });
        } catch (err) {
            toast({
                title: 'Error',
                description: err instanceof Error ? err.message : 'Failed',
                variant: 'destructive',
            });
        } finally {
            onSaving(false);
        }
    };

    return (
        <>
            <Card className="bg-white dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700">
                <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between space-y-0">
                    <CardTitle className="flex items-center gap-2 text-lg text-zinc-900 dark:text-zinc-100">
                        <BookOpen className="h-4 w-4 text-amber-500" />
                        Ledger
                    </CardTitle>
                    {isAdmin && (
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                                setLedgerManualDay(String(state.current_day));
                                setLedgerManualNet('');
                                setLedgerManualNote('');
                                setLedgerManualOpen(true);
                            }}
                        >
                            <Plus className="h-4 w-4" />
                            Add manual line
                        </Button>
                    )}
                </CardHeader>
                <CardContent>
                    {isAdmin && (
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-3">
                            Edit or delete lines to fix mistakes; treasury changes by the difference in net gp. Delete
                            reverses that line’s effect on treasury.
                        </p>
                    )}
                    {ledger.length === 0 ? (
                        <div className="flex flex-col items-center gap-2 py-8 text-center">
                            <ScrollText className="h-7 w-7 text-zinc-400 dark:text-zinc-500" />
                            <p className="text-sm text-zinc-500 dark:text-zinc-400">
                                No settlements recorded.
                            </p>
                            {isAdmin && (
                                <p className="text-xs text-zinc-400 dark:text-zinc-500">
                                    Apply a tenday settlement or add a manual line to start the ledger.
                                </p>
                            )}
                        </div>
                    ) : (
                        <ul className="space-y-1 text-sm max-h-64 overflow-y-auto border border-zinc-200 dark:border-zinc-600 rounded-md divide-y divide-zinc-200 dark:divide-zinc-700">
                            {ledger.map((e) => (
                                <li
                                    key={e.id}
                                    className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between px-3 py-2"
                                >
                                    <div className="flex items-baseline gap-2 min-w-0 flex-wrap">
                                        <span className="text-zinc-600 dark:text-zinc-400 tabular-nums shrink-0">
                                            Day {e.settled_day}
                                        </span>
                                        <span
                                            className={
                                                e.net_change_gp >= 0
                                                    ? 'text-green-700 dark:text-green-400 font-medium tabular-nums'
                                                    : 'text-red-700 dark:text-red-400 font-medium tabular-nums'
                                            }
                                        >
                                            {e.net_change_gp >= 0 ? '+' : ''}
                                            {e.net_change_gp} gp
                                        </span>
                                        {Boolean(e.payload_json?.purchase) && (
                                            <Badge
                                                variant="outline"
                                                className="border-transparent bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400"
                                            >
                                                purchase
                                            </Badge>
                                        )}
                                        {Boolean(e.payload_json?.tenday_settlement) && (
                                            <Badge
                                                variant="outline"
                                                className="border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300"
                                            >
                                                settlement
                                            </Badge>
                                        )}
                                        {Boolean(e.payload_json?.manual_entry) && (
                                            <Badge
                                                variant="outline"
                                                className="border-transparent bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400"
                                            >
                                                manual
                                            </Badge>
                                        )}
                                    </div>
                                    {isAdmin && (
                                        <div className="flex gap-1.5 shrink-0">
                                            <Button
                                                size="icon"
                                                variant="ghost"
                                                className="h-8 w-8 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                                                title="Edit line"
                                                aria-label={`Edit ledger line from day ${e.settled_day}`}
                                                onClick={() => openLedgerEdit(e)}
                                                disabled={saving}
                                            >
                                                <Pencil className="h-3.5 w-3.5" />
                                            </Button>
                                            <Button
                                                size="icon"
                                                variant="ghost"
                                                className="h-8 w-8 text-red-600 hover:text-red-700 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                                                title="Delete line"
                                                aria-label={`Delete ledger line from day ${e.settled_day}`}
                                                onClick={() => void removeLedgerEntry(e)}
                                                disabled={saving}
                                            >
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </Button>
                                        </div>
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}
                </CardContent>
            </Card>

            <Dialog
                open={ledgerEditOpen}
                onOpenChange={(open) => {
                    setLedgerEditOpen(open);
                    if (!open) setLedgerEditTarget(null);
                }}
            >
                <DialogContent className="max-w-md bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-700">
                    <DialogHeader>
                        <DialogTitle>Edit ledger line</DialogTitle>
                        <DialogDescription>
                            Changing net gp adjusts treasury by the difference. Day is the campaign day recorded for
                            this line.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-3">
                        <div className="space-y-1">
                            <Label>Campaign day</Label>
                            <Input
                                value={ledgerEditDay}
                                onChange={(e) => setLedgerEditDay(e.target.value)}
                                className="border-zinc-200 dark:border-zinc-700"
                            />
                        </div>
                        <div className="space-y-1">
                            <Label>Net change (gp)</Label>
                            <Input
                                value={ledgerEditNet}
                                onChange={(e) => setLedgerEditNet(e.target.value)}
                                className="border-zinc-200 dark:border-zinc-700"
                            />
                        </div>
                        <div className="flex justify-end gap-2 pt-2">
                            <Button variant="outline" onClick={() => setLedgerEditOpen(false)}>
                                Cancel
                            </Button>
                            <Button onClick={() => void saveLedgerEdit()} disabled={saving}>
                                Save
                            </Button>
                        </div>
                    </div>
                </DialogContent>
            </Dialog>

            <Dialog open={ledgerManualOpen} onOpenChange={setLedgerManualOpen}>
                <DialogContent className="max-w-md bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-700">
                    <DialogHeader>
                        <DialogTitle>Add ledger line</DialogTitle>
                        <DialogDescription>
                            One-off adjustment (e.g. correction). Net gp is applied to treasury immediately.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-3">
                        <div className="space-y-1">
                            <Label>Campaign day</Label>
                            <Input
                                value={ledgerManualDay}
                                onChange={(e) => setLedgerManualDay(e.target.value)}
                                className="border-zinc-200 dark:border-zinc-700"
                            />
                        </div>
                        <div className="space-y-1">
                            <Label>Net change (gp)</Label>
                            <Input
                                value={ledgerManualNet}
                                onChange={(e) => setLedgerManualNet(e.target.value)}
                                placeholder="e.g. -50 or 120"
                                className="border-zinc-200 dark:border-zinc-700"
                            />
                        </div>
                        <div className="space-y-1">
                            <Label>Note (optional)</Label>
                            <Input
                                value={ledgerManualNote}
                                onChange={(e) => setLedgerManualNote(e.target.value)}
                                placeholder="Reason / reference"
                                className="border-zinc-200 dark:border-zinc-700"
                            />
                        </div>
                        <div className="flex justify-end gap-2 pt-2">
                            <Button variant="outline" onClick={() => setLedgerManualOpen(false)}>
                                Cancel
                            </Button>
                            <Button onClick={() => void saveManualLedger()} disabled={saving}>
                                Add
                            </Button>
                        </div>
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}