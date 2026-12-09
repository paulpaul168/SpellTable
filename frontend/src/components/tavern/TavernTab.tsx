'use client';

import { useCallback, useEffect, useState } from 'react';
import { Beer } from 'lucide-react';
import { useToast } from '@/components/ui/use-toast';
import { Campaign } from '@/components/CampaignManagement';
import { AuthedImage } from '@/components/AuthedImage';
import { tavernService, TavernBundle } from '@/services/tavern';
import { useTavernArt } from './useTavernArt';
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
    const art = useTavernArt(campaign.id);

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
            {!art.checking && art.exists ? (
                <div className="relative overflow-hidden rounded-xl border border-zinc-200 dark:border-zinc-700 shadow-sm">
                    <AuthedImage
                        src={art.artUrl}
                        alt="Tavern banner"
                        className="h-32 w-full object-cover sm:h-40"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-transparent" />
                    <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 p-4">
                        <div className="flex items-center gap-2">
                            <Beer className="h-6 w-6 text-amber-300 drop-shadow" />
                            <h2 className="text-2xl font-bold text-white drop-shadow">Tavern</h2>
                        </div>
                        {!isAdmin && (
                            <span className="rounded-md bg-black/50 px-2 py-1 text-xs text-zinc-200">
                                Read-only (DM uses admin account)
                            </span>
                        )}
                    </div>
                </div>
            ) : (
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <div className="flex items-center gap-2">
                        <Beer className="h-6 w-6 text-amber-600 dark:text-amber-400" />
                        <h2 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">Tavern</h2>
                    </div>
                    {!isAdmin && (
                        <p className="text-sm text-zinc-500 dark:text-zinc-400">
                            Read-only (DM uses admin account)
                        </p>
                    )}
                </div>
            )}

            <TavernOverview
                campaign={campaign}
                bundle={bundle}
                isAdmin={isAdmin}
                saving={saving}
                onSaving={setSaving}
                onBundle={setBundle}
            />
            {isAdmin && <TavernArt campaignId={campaign.id} art={art} />}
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