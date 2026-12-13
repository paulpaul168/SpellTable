import { Campaign } from '@/components/CampaignManagement';
import { TavernBundle } from '@/services/tavern';

export interface TavernSectionProps {
    campaign: Campaign;
    bundle: TavernBundle;
    isAdmin: boolean;
    saving: boolean;
    onSaving: (saving: boolean) => void;
    onBundle: (bundle: TavernBundle) => void;
}