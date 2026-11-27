/** Normalize for portrait filename matching (case-insensitive, alphanumeric only). */
export function normalizePortraitKey(value: string): string {
    return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

export function portraitStem(filename: string): string {
    return filename.replace(/\.[^.]+$/, '');
}

/**
 * Score how well a portrait filename matches a player name.
 * 0 = no match; higher is better (exact stem = 100).
 */
export function scorePortraitMatch(playerName: string, filename: string): number {
    const playerKey = normalizePortraitKey(playerName);
    const stemKey = normalizePortraitKey(portraitStem(filename));
    if (!playerKey || !stemKey) return 0;

    if (playerKey === stemKey) return 100;

    const firstWord = normalizePortraitKey(playerName.trim().split(/\s+/)[0] || '');
    if (firstWord && firstWord === stemKey) return 90;

    if (stemKey.length >= 3 && playerKey.startsWith(stemKey)) return 70;
    if (playerKey.length >= 3 && stemKey.startsWith(playerKey)) return 60;

    return 0;
}

export interface PortraitMatchCandidate {
    path: string;
    name: string;
    folder?: string;
}

/** Best matching portrait for a player name, or null. */
export function findBestPortraitMatch<T extends PortraitMatchCandidate>(
    playerName: string,
    portraits: T[]
): T | null {
    let best: T | null = null;
    let bestScore = 0;
    for (const portrait of portraits) {
        const score = scorePortraitMatch(playerName, portrait.name);
        if (score > bestScore) {
            bestScore = score;
            best = portrait;
        }
    }
    return bestScore > 0 ? best : null;
}
