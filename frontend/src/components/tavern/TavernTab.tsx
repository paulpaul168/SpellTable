'use client';

import { useCallback, useEffect, useState } from 'react';
import { useToast } from '@/components/ui/use-toast';
import { Campaign } from '@/components/CampaignManagement';
import { tavernService, TavernBundle } from '@/services/tavern';
import { TavernOverview } from './TavernOverview';
import { TavernArt } from './TavernArt';
import { TavernCatalog } from './TavernCatalog';
import { TavernSettlement } from './TavernSettlement';
import { TavernLedger } from './TavernLedger';

interface TavernTabProps {
    campaign: Campaign;
    isAdmin: boolean;
}

export function TavernTab({ campaign, isAdmin }: TavernTabProps) {
    const { toast } = useToast();
    const [bundle, setBundle] = useState<TavernBundle | null>(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);

    const load = useCallback(async () => {
        try {
            const b = await tavernService.getBundle(campaign.id);
            setBundle(b);
        } catch (e) {
            toast({
                title: 'Error',
                description: e instanceof Error ? e.message : 'Failed to load tavern',
                variant: 'destructive',
            });
        } finally {
            setLoading(false);
        }
    }, [campaign.id, toast]);

    useEffect(() => {
        void (async () => {
            await load();
        })();
    }, [load]);

    if (loading || !bundle) {
        return (
            <div className="text-center py-12 text-zinc-600 dark:text-zinc-400">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-zinc-900 dark:border-zinc-100 mx-auto mb-2" />
                Loading tavern…
            </div>
        );
    }

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <h2 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">Tavern</h2>
                {!isAdmin && (
                    <p className="text-sm text-zinc-500 dark:text-zinc-400">Read-only (DM uses admin account)</p>
                )}
            </div>

            <TavernOverview
                campaign={campaign}
                bundle={bundle}
                isAdmin={isAdmin}
                saving={saving}
                onSaving={setSaving}
                onBundle={setBundle}
            />
            {isAdmin && <TavernArt campaignId={campaign.id} />}
            <TavernCatalog
                campaign={campaign}
                bundle={bundle}
                isAdmin={isAdmin}
                saving={saving}
                onSaving={setSaving}
                onBundle={setBundle}
            />
            <TavernSettlement
                campaign={campaign}
                bundle={bundle}
                isAdmin={isAdmin}
                saving={saving}
                onSaving={setSaving}
                onBundle={setBundle}
            />
            <TavernLedger
                campaign={campaign}
                bundle={bundle}
                isAdmin={isAdmin}
                saving={saving}
                onSaving={setSaving}
                onBundle={setBundle}
            />
        </div>
    );
}