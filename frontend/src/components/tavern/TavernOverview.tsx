'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import { tavernService } from '@/services/tavern';
import { TavernSectionProps } from './shared';

const CONDITIONS = [
    { value: 'squalid', label: 'Squalid (profit ×1, loss ×3)' },
    { value: 'poor', label: 'Poor (×3 / ×4)' },
    { value: 'modest', label: 'Modest (×5 / ×5)' },
    { value: 'comfortable', label: 'Comfortable (×7 / ×6)' },
    { value: 'wealthy', label: 'Wealthy (×9 / ×8)' },
    { value: 'aristocratic', label: 'Aristocratic (×12 / ×10)' },
] as const;

export function TavernOverview({ campaign, bundle, isAdmin, saving, onSaving, onBundle }: TavernSectionProps) {
    const { toast } = useToast();
    const { state, active_effects, multipliers } = bundle;

    const [prevBundle, setPrevBundle] = useState(bundle);
    const [editCurrentDay, setEditCurrentDay] = useState(() => String(state.current_day));
    const [editValuation, setEditValuation] = useState(() => String(state.valuation));
    const [editCondition, setEditCondition] = useState(() => state.condition);
    const [editSituational, setEditSituational] = useState(() => String(state.situational_business_bonus));
    const [editTreasury, setEditTreasury] = useState(() => String(state.treasury_gp));
    const [editDaysPerTenday, setEditDaysPerTenday] = useState(() => String(state.days_per_tenday));
    const [advanceBy, setAdvanceBy] = useState('1');

    if (prevBundle !== bundle) {
        setPrevBundle(bundle);
        setEditCurrentDay(String(bundle.state.current_day));
        setEditValuation(String(bundle.state.valuation));
        setEditCondition(bundle.state.condition);
        setEditSituational(String(bundle.state.situational_business_bonus));
        setEditTreasury(String(bundle.state.treasury_gp));
        setEditDaysPerTenday(String(bundle.state.days_per_tenday));
    }

    const vBonus = active_effects.valuation_bonus ?? 0;
    const dpt = Math.max(1, state.days_per_tenday);
    const dayInTenday = (state.current_day % dpt) + 1;
    const tendayIndex = Math.floor(state.current_day / dpt) + 1;
    const staticCheckBonus =
        state.valuation +
        vBonus +
        state.situational_business_bonus +
        active_effects.business_roll_bonus;

    const handleSaveState = async () => {
        if (!isAdmin) return;
        try {
            onSaving(true);
            const b = await tavernService.updateState(campaign.id, {
                current_day: Math.max(0, parseInt(editCurrentDay, 10) || 0),
                valuation: parseInt(editValuation, 10) || 0,
                condition: editCondition,
                situational_business_bonus: parseInt(editSituational, 10) || 0,
                treasury_gp: parseInt(editTreasury, 10) || 0,
                days_per_tenday: Math.max(1, parseInt(editDaysPerTenday, 10) || 10),
            });
            onBundle(b);
            toast({ title: 'Saved', description: 'Tavern state updated.' });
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

    const handleResetSimulation = async () => {
        if (!isAdmin) return;
        if (
            !window.confirm(
                'Reset tavern simulation? This sets day, valuation, treasury, and condition to defaults, removes all purchases, and clears the ledger. The catalog is not changed.'
            )
        ) {
            return;
        }
        try {
            onSaving(true);
            const b = await tavernService.resetSimulation(campaign.id);
            onBundle(b);
            toast({ title: 'Tavern reset', description: 'Simulation cleared; catalog kept.' });
        } catch (e) {
            toast({
                title: 'Error',
                description: e instanceof Error ? e.message : 'Reset failed',
                variant: 'destructive',
            });
        } finally {
            onSaving(false);
        }
    };

    const handleAdvance = async (daysOverride?: number) => {
        if (!isAdmin) return;
        const n =
            daysOverride ?? Math.max(1, parseInt(advanceBy, 10) || 1);
        try {
            onSaving(true);
            const b = await tavernService.advanceDays(campaign.id, n);
            onBundle(b);
            toast({ title: 'Time advanced', description: `+${n} day(s).` });
        } catch (e) {
            toast({
                title: 'Error',
                description: e instanceof Error ? e.message : 'Advance failed',
                variant: 'destructive',
            });
        } finally {
            onSaving(false);
        }
    };

    return (
        <div className="grid gap-4 md:grid-cols-2">
            <Card className="bg-white dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700">
                <CardHeader>
                    <CardTitle className="text-lg text-zinc-900 dark:text-zinc-100">Overview</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-sm text-zinc-700 dark:text-zinc-300">
                    <p>
                        <span className="text-zinc-500 dark:text-zinc-400">Campaign day:</span>{' '}
                        <strong>{state.current_day}</strong>
                    </p>
                    <p>
                        <span className="text-zinc-500 dark:text-zinc-400">Tenday:</span> #{tendayIndex},{' '}
                        day {dayInTenday} of {dpt}
                    </p>
                    <p>
                        <span className="text-zinc-500 dark:text-zinc-400">Valuation (base):</span>{' '}
                        {state.valuation}
                        {vBonus !== 0 && (
                            <span className="text-zinc-500">
                                {' '}
                                + active upgrades: +{vBonus} → effective{' '}
                                <strong>{state.valuation + vBonus}</strong>
                            </span>
                        )}
                    </p>
                    <p>
                        <span className="text-zinc-500 dark:text-zinc-400">Condition:</span>{' '}
                        {state.condition} — profit ×{multipliers.profit}, loss ×{multipliers.loss}
                    </p>
                    <p>
                        <span className="text-zinc-500 dark:text-zinc-400">Situational bonus:</span>{' '}
                        +{state.situational_business_bonus} (e.g. Cobbled Street)
                    </p>
                    <p>
                        <span className="text-zinc-500 dark:text-zinc-400">Treasury:</span>{' '}
                        <strong>{state.treasury_gp} gp</strong>
                    </p>
                    <p>
                        <span className="text-zinc-500 dark:text-zinc-400">Active effects:</span> fixed +
                        {active_effects.fixed_income_gp_per_tenday} gp/tenday, recurring −
                        {active_effects.recurring_cost_gp_per_tenday} gp/tenday, valuation +
                        {vBonus}, roll +{active_effects.business_roll_bonus}
                    </p>
                    {active_effects.flags.length > 0 && (
                        <p>
                            <span className="text-zinc-500 dark:text-zinc-400">Flags:</span>{' '}
                            {active_effects.flags.join(', ')}
                        </p>
                    )}
                    <p className="text-xs text-zinc-500 dark:text-zinc-500 pt-2 border-t border-zinc-200 dark:border-zinc-600">
                        Business check (if you roll d100): d100 + valuation ({state.valuation}
                        {vBonus ? ` + ${vBonus} from upgrades` : ''}) + situational (
                        {state.situational_business_bonus}) + roll bonuses (
                        {active_effects.business_roll_bonus}) = d100 + {staticCheckBonus}
                    </p>
                </CardContent>
            </Card>

            {isAdmin && (
                <Card className="bg-white dark:bg-zinc-800 border-zinc-200 dark:border-zinc-700">
                    <CardHeader>
                        <CardTitle className="text-lg text-zinc-900 dark:text-zinc-100">DM controls</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-4">
                        <div className="grid grid-cols-2 gap-3">
                            <div className="space-y-1">
                                <Label>Campaign day</Label>
                                <Input
                                    value={editCurrentDay}
                                    onChange={(e) => setEditCurrentDay(e.target.value)}
                                    className="border-zinc-200 dark:border-zinc-700"
                                />
                            </div>
                            <div className="space-y-1">
                                <Label>Valuation</Label>
                                <Input
                                    value={editValuation}
                                    onChange={(e) => setEditValuation(e.target.value)}
                                    className="border-zinc-200 dark:border-zinc-700"
                                />
                            </div>
                            <div className="space-y-1">
                                <Label>Treasury (gp)</Label>
                                <Input
                                    value={editTreasury}
                                    onChange={(e) => setEditTreasury(e.target.value)}
                                    className="border-zinc-200 dark:border-zinc-700"
                                />
                            </div>
                            <div className="space-y-1">
                                <Label>Situational bonus</Label>
                                <Input
                                    value={editSituational}
                                    onChange={(e) => setEditSituational(e.target.value)}
                                    className="border-zinc-200 dark:border-zinc-700"
                                />
                            </div>
                            <div className="space-y-1">
                                <Label>Days per tenday</Label>
                                <Input
                                    value={editDaysPerTenday}
                                    onChange={(e) => setEditDaysPerTenday(e.target.value)}
                                    className="border-zinc-200 dark:border-zinc-700"
                                />
                            </div>
                        </div>
                        <div className="space-y-1">
                            <Label>Condition</Label>
                            <Select value={editCondition} onValueChange={setEditCondition}>
                                <SelectTrigger className="border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {CONDITIONS.map((c) => (
                                        <SelectItem key={c.value} value={c.value}>
                                            {c.label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="flex flex-wrap gap-2">
                            <Button
                                onClick={handleSaveState}
                                disabled={saving}
                                className="bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-zinc-200 dark:text-zinc-900"
                            >
                                Save state
                            </Button>
                            <Button
                                type="button"
                                variant="destructive"
                                onClick={() => void handleResetSimulation()}
                                disabled={saving}
                            >
                                Reset simulation
                            </Button>
                        </div>
                        <div className="flex flex-wrap items-end gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-600">
                            <div className="space-y-1">
                                <Label>Advance days</Label>
                                <Input
                                    value={advanceBy}
                                    onChange={(e) => setAdvanceBy(e.target.value)}
                                    className="w-24 border-zinc-200 dark:border-zinc-700"
                                />
                            </div>
                            <Button variant="outline" onClick={() => void handleAdvance()} disabled={saving}>
                                Advance
                            </Button>
                            <Button variant="outline" onClick={() => void handleAdvance(1)} disabled={saving}>
                                +1 day
                            </Button>
                        </div>
                    </CardContent>
                </Card>
            )}
        </div>
    );
}