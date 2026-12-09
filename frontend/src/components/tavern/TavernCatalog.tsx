'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
    ChevronDown,
    Coins,
    Download,
    Package,
    Plus,
    Search,
    Store,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Separator } from '@/components/ui/separator';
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
import {
    tavernService,
    TavernBundle,
    TavernCatalogFile,
    TavernEffectJson,
    TavernOptionDefinition,
    TavernOptionInstance,
} from '@/services/tavern';
import { TavernSectionProps } from './shared';

const EFFECT_EXAMPLE = `[
  {"kind":"valuation_bonus","amount":2},
  {"kind":"fixed_income_gp_per_tenday","amount":15}
]`;

function statusBadgeClass(status: string): string {
    if (status === 'active') {
        return 'border-transparent bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300';
    }
    if (status === 'pending_setup') {
        return 'border-transparent bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300';
    }
    return 'border-transparent bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400';
}

export function TavernCatalog({ campaign, bundle, isAdmin, saving, onSaving, onBundle }: TavernSectionProps) {
    const { toast } = useToast();
    const { state } = bundle;

    const [defDialogOpen, setDefDialogOpen] = useState(false);
    const [editingDef, setEditingDef] = useState<TavernOptionDefinition | null>(null);
    const [defName, setDefName] = useState('');
    const [defDesc, setDefDesc] = useState('');
    const [defCost, setDefCost] = useState('0');
    const [defSetup, setDefSetup] = useState('0');
    const [defEffect, setDefEffect] = useState(EFFECT_EXAMPLE);
    const [defSort, setDefSort] = useState('0');
    const [defArchived, setDefArchived] = useState(false);

    const [importText, setImportText] = useState('');
    const importFileRef = useRef<HTMLInputElement>(null);

    const [catalogFilter, setCatalogFilter] = useState('');
    const [purchaseFilter, setPurchaseFilter] = useState('');

    /** Viewer: catalog / purchase row opens detail modal */
    const [viewerOptionDetail, setViewerOptionDetail] = useState<{
        def: TavernOptionDefinition;
        subtitle?: string;
    } | null>(null);

    const defById = useMemo(() => {
        const m = new Map<number, TavernOptionDefinition>();
        bundle.definitions.forEach((d) => m.set(d.id, d));
        return m;
    }, [bundle.definitions]);

    const filteredCatalogDefs = useMemo(() => {
        const q = catalogFilter.trim().toLowerCase();
        return bundle.definitions.filter((d) => {
            if (!q) return true;
            return `${d.name} ${d.description ?? ''}`.toLowerCase().includes(q);
        });
    }, [bundle.definitions, catalogFilter]);

    const filteredInstances = useMemo(() => {
        const q = purchaseFilter.trim().toLowerCase();
        return bundle.instances.filter((i) => {
            if (!q) return true;
            const name = defById.get(i.definition_id)?.name ?? '';
            return `${name} ${i.status} ${i.id}`.toLowerCase().includes(q);
        });
    }, [bundle.instances, purchaseFilter, defById]);

    const openNewDef = () => {
        setEditingDef(null);
        setDefName('');
        setDefDesc('');
        setDefCost('0');
        setDefSetup('0');
        setDefEffect(EFFECT_EXAMPLE);
        setDefSort('0');
        setDefArchived(false);
        setDefDialogOpen(true);
    };

    const openEditDef = (d: TavernOptionDefinition) => {
        setEditingDef(d);
        setDefName(d.name);
        setDefDesc(d.description ?? '');
        setDefCost(String(d.purchase_cost_gp));
        setDefSetup(String(d.setup_days));
        setDefEffect(
            d.effect_json ? JSON.stringify(d.effect_json, null, 2) : EFFECT_EXAMPLE
        );
        setDefSort(String(d.sort_order));
        setDefArchived(d.is_archived);
        setDefDialogOpen(true);
    };

    const submitDefinition = async () => {
        let effect: TavernEffectJson = null;
        const trimmed = defEffect.trim();
        if (trimmed) {
            try {
                const parsed: unknown = JSON.parse(trimmed);
                if (parsed !== null && typeof parsed === 'object') {
                    effect = parsed as TavernEffectJson;
                } else {
                    throw new Error('effect_json must be an object or array');
                }
            } catch {
                toast({
                    title: 'Invalid JSON',
                    description: 'Fix effect_json before saving.',
                    variant: 'destructive',
                });
                return;
            }
        }
        try {
            onSaving(true);
            let b: TavernBundle;
            if (editingDef) {
                b = await tavernService.updateDefinition(campaign.id, editingDef.id, {
                    name: defName.trim(),
                    description: defDesc.trim() || null,
                    purchase_cost_gp: parseInt(defCost, 10) || 0,
                    setup_days: parseInt(defSetup, 10) || 0,
                    effect_json: effect,
                    sort_order: parseInt(defSort, 10) || 0,
                    is_archived: defArchived,
                });
            } else {
                b = await tavernService.createDefinition(campaign.id, {
                    name: defName.trim(),
                    description: defDesc.trim() || null,
                    purchase_cost_gp: parseInt(defCost, 10) || 0,
                    setup_days: parseInt(defSetup, 10) || 0,
                    effect_json: effect,
                    sort_order: parseInt(defSort, 10) || 0,
                });
            }
            onBundle(b);
            setDefDialogOpen(false);
            toast({
                title: editingDef ? 'Updated' : 'Created',
                description: 'Catalog option saved.',
            });
        } catch (e) {
            toast({
                title: 'Error',
                description: e instanceof Error ? e.message : 'Save failed',
                variant: 'destructive',
            });
        } finally {
            onSaving(false);
        }
    };

    const purchase = async (definitionId: number) => {
        const def = defById.get(definitionId);
        const cost = def?.purchase_cost_gp ?? 0;
        const treasury = bundle.state.treasury_gp;
        if (
            !window.confirm(
                `Buy "${def?.name ?? `#${definitionId}`}" for ${cost} gp? Treasury: ${treasury} gp → ${treasury - cost} gp.`
            )
        ) {
            return;
        }
        try {
            onSaving(true);
            const b = await tavernService.createInstance(campaign.id, definitionId);
            onBundle(b);
            toast({ title: 'Recorded', description: 'Purchase / unlock started (setup time applies).' });
        } catch (e) {
            toast({
                title: 'Error',
                description: e instanceof Error ? e.message : 'Failed',
                variant: 'destructive',
            });
        } finally {
            onSaving(false);
        }
    };

    const cancelInstance = async (instanceId: number) => {
        try {
            onSaving(true);
            const b = await tavernService.patchInstance(campaign.id, instanceId, 'cancelled');
            onBundle(b);
            toast({ title: 'Cancelled', description: 'Option instance cancelled.' });
        } catch (e) {
            toast({
                title: 'Error',
                description: e instanceof Error ? e.message : 'Failed',
                variant: 'destructive',
            });
        } finally {
            onSaving(false);
        }
    };

    const downloadCatalogExport = async () => {
        if (!isAdmin) return;
        try {
            onSaving(true);
            const data = await tavernService.exportCatalog(campaign.id, campaign.name);
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `tavern-catalog-${campaign.name.replace(/\s+/g, '-')}.json`;
            a.click();
            URL.revokeObjectURL(a.href);
            toast({ title: 'Exported', description: 'Catalog JSON downloaded.' });
        } catch (e) {
            toast({
                title: 'Export failed',
                description: e instanceof Error ? e.message : 'Error',
                variant: 'destructive',
            });
        } finally {
            onSaving(false);
        }
    };

    const loadPhandalinPreset = async () => {
        try {
            onSaving(true);
            const res = await fetch('/tavern-seeds/phandalin-tresendar-manor.json');
            if (!res.ok) throw new Error('Preset file not found');
            const data = (await res.json()) as TavernCatalogFile;
            setImportText(JSON.stringify(data, null, 2));
            toast({
                title: 'Preset loaded',
                description: data.catalog_name ?? `${data.definitions?.length ?? 0} definitions`,
            });
        } catch (e) {
            toast({
                title: 'Could not load preset',
                description: e instanceof Error ? e.message : 'Error',
                variant: 'destructive',
            });
        } finally {
            onSaving(false);
        }
    };

    const runCatalogImport = async (mode: 'append' | 'replace_all') => {
        if (!isAdmin) return;
        let parsed: TavernCatalogFile;
        try {
            parsed = JSON.parse(importText) as TavernCatalogFile;
        } catch {
            toast({
                title: 'Invalid JSON',
                description: 'Paste valid catalog JSON or load a preset.',
                variant: 'destructive',
            });
            return;
        }
        if (!parsed.definitions || !Array.isArray(parsed.definitions)) {
            toast({
                title: 'Invalid catalog',
                description: 'Root must include a definitions array.',
                variant: 'destructive',
            });
            return;
        }
        if (
            mode === 'replace_all' &&
            !window.confirm(
                'Replace entire catalog? All purchased instances (progress) are removed. Continue?'
            )
        ) {
            return;
        }
        try {
            onSaving(true);
            const result = await tavernService.importCatalog(campaign.id, {
                mode,
                definitions: parsed.definitions,
                catalog_name: parsed.catalog_name,
            });
            onBundle(result.bundle);
            toast({
                title: 'Import complete',
                description: `Added ${result.added} definition(s), skipped ${result.skipped}.`,
            });
        } catch (e) {
            toast({
                title: 'Import failed',
                description: e instanceof Error ? e.message : 'Error',
                variant: 'destructive',
            });
        } finally {
            onSaving(false);
        }
    };

    const onImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
        const f = e.target.files?.[0];
        if (!f) return;
        const reader = new FileReader();
        reader.onload = () => {
            setImportText(String(reader.result ?? ''));
            toast({ title: 'File read', description: f.name });
        };
        reader.readAsText(f);
        e.target.value = '';
    };

    return (
        <>
            {isAdmin && (
                <details className="group rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-4 py-3">
                    <summary className="flex cursor-pointer items-center gap-2 text-sm font-medium text-zinc-800 dark:text-zinc-200 [&::-webkit-details-marker]:hidden">
                        <Download className="h-4 w-4 text-amber-500" />
                        Catalog import / export
                        <ChevronDown className="ml-auto h-4 w-4 text-zinc-400 transition-transform group-open:rotate-180" />
                    </summary>
                    <div className="mt-3 space-y-3">
                        <p className="text-xs text-zinc-500 dark:text-zinc-400">
                            Export current catalog as JSON. Import appends new names or replaces everything
                            (clears purchases). effect_json can be one object or an array of objects.
                        </p>
                        <div className="flex flex-wrap gap-2">
                            <Button type="button" variant="outline" onClick={downloadCatalogExport} disabled={saving}>
                                Export catalog JSON
                            </Button>
                            <Button type="button" variant="outline" onClick={loadPhandalinPreset} disabled={saving}>
                                Load Phandalin / Tresendar preset
                            </Button>
                            <Button
                                type="button"
                                variant="outline"
                                onClick={() => importFileRef.current?.click()}
                                disabled={saving}
                            >
                                Choose JSON file…
                            </Button>
                            <input
                                ref={importFileRef}
                                type="file"
                                accept="application/json,.json"
                                className="hidden"
                                onChange={onImportFile}
                            />
                        </div>
                        <textarea
                            value={importText}
                            onChange={(e) => setImportText(e.target.value)}
                            placeholder='Paste catalog JSON here (must include "definitions" array)…'
                            className="w-full min-h-[120px] p-2 border border-zinc-200 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 font-mono text-xs"
                        />
                        <div className="flex flex-wrap gap-2">
                            <Button type="button" onClick={() => void runCatalogImport('append')} disabled={saving}>
                                Import (append)
                            </Button>
                            <Button
                                type="button"
                                variant="destructive"
                                onClick={() => void runCatalogImport('replace_all')}
                                disabled={saving}
                            >
                                Import (replace all)
                            </Button>
                        </div>
                    </div>
                </details>
            )}

            <Card className="bg-white dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700">
                <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between space-y-0">
                    <CardTitle className="flex items-center gap-2 text-lg text-zinc-900 dark:text-zinc-100">
                        <Store className="h-4 w-4 text-amber-500" />
                        Catalog & purchases
                    </CardTitle>
                    {isAdmin && (
                        <Button size="sm" onClick={openNewDef} className="bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 shrink-0">
                            <Plus className="h-4 w-4" />
                            New option
                        </Button>
                    )}
                </CardHeader>
                <CardContent className="space-y-5">
                    {isAdmin ? (
                        <p className="text-xs text-zinc-500 dark:text-zinc-400">
                            effect_json: use a JSON array to stack effects (e.g. valuation_bonus + fixed_income_gp_per_tenday
                            for something like a brewery). Single-object JSON is also valid. Kinds: fixed_income_gp_per_tenday,
                            recurring_cost_gp_per_tenday, business_roll_bonus, valuation_bonus, flag.
                        </p>
                    ) : (
                        <p className="text-xs text-zinc-500 dark:text-zinc-400">
                            Tap a catalog or purchase row to read the full description.
                        </p>
                    )}

                    <div className="space-y-2">
                        <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:justify-between">
                            <h3 className="text-sm font-medium text-zinc-800 dark:text-zinc-200">Catalog</h3>
                            <div className="relative w-full sm:max-w-xs">
                                <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400 pointer-events-none" />
                                <Input
                                    value={catalogFilter}
                                    onChange={(e) => setCatalogFilter(e.target.value)}
                                    placeholder="Search catalog…"
                                    className="pl-8 border-zinc-200 dark:border-zinc-700 h-9 text-sm"
                                />
                            </div>
                        </div>
                        <div className="rounded-md border border-zinc-200 dark:border-zinc-600 max-h-52 overflow-y-auto">
                            {bundle.definitions.length === 0 ? (
                                <div className="flex flex-col items-center gap-2 py-8 px-3 text-center">
                                    <Package className="h-7 w-7 text-zinc-400 dark:text-zinc-500" />
                                    <p className="text-sm text-zinc-500 dark:text-zinc-400">
                                        No catalog entries yet.
                                    </p>
                                    {isAdmin && (
                                        <Button size="sm" variant="outline" onClick={openNewDef}>
                                            <Plus className="h-4 w-4" />
                                            Create the first option
                                        </Button>
                                    )}
                                </div>
                            ) : filteredCatalogDefs.length === 0 ? (
                                <p className="text-zinc-500 text-sm p-3">No matches.</p>
                            ) : (
                                <ul className="divide-y divide-zinc-200 dark:divide-zinc-700 text-sm">
                                    {filteredCatalogDefs.map((d) => (
                                        <li key={d.id} className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                                            {isAdmin ? (
                                                <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between w-full px-3 py-2 hover:bg-zinc-50 dark:hover:bg-zinc-900/50">
                                                    <div className="min-w-0">
                                                        <div className="flex items-center gap-2 font-medium text-zinc-900 dark:text-zinc-100">
                                                            <span className="truncate">{d.name}</span>
                                                            {d.is_archived && (
                                                                <Badge
                                                                    variant="outline"
                                                                    className="shrink-0 border-amber-300 dark:border-amber-700 text-amber-600 dark:text-amber-400"
                                                                >
                                                                    archived
                                                                </Badge>
                                                            )}
                                                        </div>
                                                        <div className="flex items-center gap-1 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                                                            <Coins className="h-3 w-3 text-amber-600 dark:text-amber-400" />
                                                            {d.purchase_cost_gp} gp · {d.setup_days}d setup
                                                        </div>
                                                    </div>
                                                    <div className="flex shrink-0 gap-1.5">
                                                        <Button size="sm" variant="outline" className="h-8" onClick={() => openEditDef(d)}>
                                                            Edit
                                                        </Button>
                                                        {!d.is_archived && (
                                                            <Button size="sm" className="h-8" onClick={() => purchase(d.id)} disabled={saving}>
                                                                Buy
                                                            </Button>
                                                        )}
                                                    </div>
                                                </div>
                                            ) : (
                                                <button
                                                    type="button"
                                                    onClick={() => setViewerOptionDetail({ def: d })}
                                                    className="w-full text-left flex flex-col gap-1 px-3 py-2.5 hover:bg-zinc-50 dark:hover:bg-zinc-900/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:focus-visible:ring-zinc-600 rounded-sm"
                                                >
                                                    <div className="flex items-center gap-2 font-medium text-zinc-900 dark:text-zinc-100">
                                                        <span className="truncate">{d.name}</span>
                                                        {d.is_archived && (
                                                            <Badge
                                                                variant="outline"
                                                                className="shrink-0 border-amber-300 dark:border-amber-700 text-amber-600 dark:text-amber-400"
                                                            >
                                                                archived
                                                            </Badge>
                                                        )}
                                                    </div>
                                                    <div className="flex items-center gap-1 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                                                        <Coins className="h-3 w-3 text-amber-600 dark:text-amber-400" />
                                                        {d.purchase_cost_gp} gp · {d.setup_days}d setup
                                                    </div>
                                                    {d.description?.trim() && (
                                                        <div className="text-xs text-zinc-500 line-clamp-2 mt-0.5">
                                                            {d.description}
                                                        </div>
                                                    )}
                                                </button>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                        <p className="text-xs text-zinc-400">
                            Showing {filteredCatalogDefs.length} of {bundle.definitions.length}
                        </p>
                    </div>

                    <Separator className="bg-zinc-200 dark:bg-zinc-600" />

                    <div className="space-y-2">
                        <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:justify-between">
                            <h3 className="text-sm font-medium text-zinc-800 dark:text-zinc-200">Purchased / upgrades</h3>
                            <div className="relative w-full sm:max-w-xs">
                                <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400 pointer-events-none" />
                                <Input
                                    value={purchaseFilter}
                                    onChange={(e) => setPurchaseFilter(e.target.value)}
                                    placeholder="Search purchases…"
                                    className="pl-8 border-zinc-200 dark:border-zinc-700 h-9 text-sm"
                                />
                            </div>
                        </div>
                        <div className="rounded-md border border-zinc-200 dark:border-zinc-600 max-h-40 overflow-y-auto">
                            {bundle.instances.length === 0 ? (
                                <div className="flex flex-col items-center gap-2 py-8 px-3 text-center">
                                    <Package className="h-7 w-7 text-zinc-400 dark:text-zinc-500" />
                                    <p className="text-sm text-zinc-500 dark:text-zinc-400">
                                        No purchases yet.
                                    </p>
                                </div>
                            ) : filteredInstances.length === 0 ? (
                                <p className="text-zinc-500 text-sm p-3">No matches.</p>
                            ) : (
                                <ul className="divide-y divide-zinc-200 dark:divide-zinc-700 text-sm">
                                    {filteredInstances.map((i: TavernOptionInstance) => {
                                        const defn = defById.get(i.definition_id);
                                        const dn = defn?.name ?? `#${i.definition_id}`;
                                        const pending =
                                            i.status === 'pending_setup' && state.current_day < i.activates_on_day;
                                        const purchaseSubtitle = [
                                            i.status,
                                            `bought day ${i.purchased_on_day}`,
                                            pending
                                                ? `ready day ${i.activates_on_day} (${i.activates_on_day - state.current_day}d left)`
                                                : null,
                                        ]
                                            .filter(Boolean)
                                            .join(' · ');
                                        return (
                                            <li
                                                key={i.id}
                                                className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between"
                                            >
                                                {isAdmin ? (
                                                    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between w-full px-3 py-2 hover:bg-zinc-50 dark:hover:bg-zinc-900/50">
                                                        <span className="text-zinc-800 dark:text-zinc-200 min-w-0">
                                                            <span className="flex flex-wrap items-center gap-2">
                                                                <span className="font-medium">{dn}</span>
                                                                <Badge
                                                                    variant="outline"
                                                                    className={statusBadgeClass(i.status)}
                                                                >
                                                                    {i.status.replace('_', ' ')}
                                                                </Badge>
                                                            </span>
                                                            {pending && (
                                                                <span className="block text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                                                                    Ready day {i.activates_on_day} (
                                                                    {i.activates_on_day - state.current_day}d left)
                                                                </span>
                                                            )}
                                                        </span>
                                                        {i.status !== 'cancelled' && (
                                                            <Button
                                                                size="sm"
                                                                variant="destructive"
                                                                className="h-8 shrink-0"
                                                                onClick={() => cancelInstance(i.id)}
                                                                disabled={saving}
                                                            >
                                                                Cancel
                                                            </Button>
                                                        )}
                                                    </div>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        disabled={!defn}
                                                        onClick={() => {
                                                            if (defn) {
                                                                setViewerOptionDetail({
                                                                    def: defn,
                                                                    subtitle: purchaseSubtitle,
                                                                });
                                                            }
                                                        }}
                                                        className="w-full text-left flex flex-col gap-1 px-3 py-2.5 hover:bg-zinc-50 dark:hover:bg-zinc-900/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:focus-visible:ring-zinc-600 rounded-sm disabled:opacity-50 disabled:cursor-not-allowed"
                                                    >
                                                        <div className="flex flex-wrap items-center gap-2">
                                                            <span className="font-medium text-zinc-800 dark:text-zinc-200">
                                                                {dn}
                                                            </span>
                                                            <Badge
                                                                variant="outline"
                                                                className={statusBadgeClass(i.status)}
                                                            >
                                                                {i.status.replace('_', ' ')}
                                                            </Badge>
                                                        </div>
                                                        {pending && (
                                                            <span className="text-xs text-zinc-500">
                                                                Ready day {i.activates_on_day} (
                                                                {i.activates_on_day - state.current_day}d left)
                                                            </span>
                                                        )}
                                                        {defn?.description?.trim() && (
                                                            <div className="text-xs text-zinc-500 line-clamp-2">
                                                                {defn.description}
                                                            </div>
                                                        )}
                                                    </button>
                                                )}
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </div>
                        <p className="text-xs text-zinc-400">
                            Showing {filteredInstances.length} of {bundle.instances.length}
                        </p>
                    </div>
                </CardContent>
            </Card>

            <Dialog
                open={viewerOptionDetail !== null}
                onOpenChange={(open) => {
                    if (!open) setViewerOptionDetail(null);
                }}
            >
                <DialogContent className="max-w-lg bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-700 max-h-[85vh] overflow-y-auto">
                    {viewerOptionDetail && (
                        <>
                            <DialogHeader>
                                <DialogTitle className="text-zinc-900 dark:text-zinc-100 pr-8">
                                    {viewerOptionDetail.def.name}
                                    {viewerOptionDetail.def.is_archived && (
                                        <span className="ml-2 text-sm font-normal text-amber-600 dark:text-amber-400">
                                            archived
                                        </span>
                                    )}
                                </DialogTitle>
                                {viewerOptionDetail.subtitle ? (
                                    <DialogDescription className="text-zinc-600 dark:text-zinc-400">
                                        {viewerOptionDetail.subtitle}
                                    </DialogDescription>
                                ) : (
                                    <DialogDescription className="sr-only">
                                        Description of this tavern catalog option.
                                    </DialogDescription>
                                )}
                            </DialogHeader>
                            <div className="space-y-3 text-sm">
                                <div className="text-zinc-600 dark:text-zinc-300 whitespace-pre-wrap leading-relaxed">
                                    {viewerOptionDetail.def.description?.trim()
                                        ? viewerOptionDetail.def.description
                                        : 'No description provided.'}
                                </div>
                                <p className="flex items-center gap-1 text-xs text-zinc-500 dark:text-zinc-400 border-t border-zinc-200 dark:border-zinc-700 pt-3 tabular-nums">
                                    <Coins className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                                    {viewerOptionDetail.def.purchase_cost_gp} gp · {viewerOptionDetail.def.setup_days}d
                                    setup
                                </p>
                            </div>
                        </>
                    )}
                </DialogContent>
            </Dialog>

            <Dialog open={defDialogOpen} onOpenChange={setDefDialogOpen}>
                <DialogContent className="max-w-lg bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-700">
                    <DialogHeader>
                        <DialogTitle>{editingDef ? 'Edit option' : 'New catalog option'}</DialogTitle>
                        <DialogDescription>
                            effect_json: JSON array of effect objects, or a single object — include
                            valuation_bonus, recurring_cost_gp_per_tenday, flags, etc.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-3">
                        <div className="space-y-1">
                            <Label>Name</Label>
                            <Input value={defName} onChange={(e) => setDefName(e.target.value)} />
                        </div>
                        <div className="space-y-1">
                            <Label>Description</Label>
                            <Input value={defDesc} onChange={(e) => setDefDesc(e.target.value)} />
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-1">
                                <Label>Purchase cost (gp)</Label>
                                <Input value={defCost} onChange={(e) => setDefCost(e.target.value)} />
                            </div>
                            <div className="space-y-1">
                                <Label>Setup days</Label>
                                <Input value={defSetup} onChange={(e) => setDefSetup(e.target.value)} />
                            </div>
                        </div>
                        <div className="space-y-1">
                            <Label>Sort order</Label>
                            <Input value={defSort} onChange={(e) => setDefSort(e.target.value)} />
                        </div>
                        {editingDef && (
                            <div className="flex items-center gap-2 text-sm">
                                <Checkbox
                                    id="def-archived"
                                    checked={defArchived}
                                    onCheckedChange={(checked) => setDefArchived(checked === true)}
                                />
                                <label htmlFor="def-archived" className="cursor-pointer">
                                    Archived (hide purchase button)
                                </label>
                            </div>
                        )}
                        <div className="space-y-1">
                            <Label>effect_json</Label>
                            <textarea
                                value={defEffect}
                                onChange={(e) => setDefEffect(e.target.value)}
                                className="w-full h-28 p-2 border border-zinc-200 dark:border-zinc-700 rounded-md bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 font-mono text-xs"
                            />
                        </div>
                        <div className="flex justify-end gap-2 pt-2">
                            <Button variant="outline" onClick={() => setDefDialogOpen(false)}>
                                Cancel
                            </Button>
                            <Button onClick={submitDefinition} disabled={saving || !defName.trim()}>
                                Save
                            </Button>
                        </div>
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}