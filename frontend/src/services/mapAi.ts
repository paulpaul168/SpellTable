import { authService } from '@/services/auth';
import { getApiUrl } from '@/utils/api';

function authHeaders(json = true): HeadersInit {
    return {
        ...authService.getAuthHeader(),
        ...(json ? { 'Content-Type': 'application/json' } : {}),
    };
}

export interface ComfyStatus {
    enabled: boolean;
    reachable: boolean;
    base_url: string | null;
}

export interface GenerateMapPayload {
    prompt: string;
    negative?: string | null;
    width?: number;
    height?: number;
    seed?: number | null;
    folder?: string | null;
    filename?: string | null;
    /** Library map to edit (full-map img2img); overwrites filename/source by default. */
    sourceName?: string | null;
    /** Img2img strength for refine (lower keeps more of the original). */
    denoise?: number | null;
}

export interface AiDraftResult {
    draftId: string;
    mapKey: string;
    previewUrl: string;
    region?: {
        cropWidth: number;
        cropHeight: number;
        estimatedSeconds?: number;
    };
}

/** Rough ETA matching backend estimate_inpaint_seconds (Flux ~20 steps). */
export function estimateInpaintSeconds(width: number, height: number): number {
    const mp = Math.max(0.05, (width * height) / (1024 * 1024));
    return Math.round(18 + mp * 42);
}

/** Remaining + finish clock in 24-hour time (e.g. `~42s left · ~18:05:12`). */
export function formatComfyEta(totalSec: number, remainingSec: number): string {
    const finish = new Date(Date.now() + remainingSec * 1000);
    const clock = finish.toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
    });
    if (remainingSec <= 0) {
        return `finishing soon · ~${clock}`;
    }
    return `~${remainingSec}s left · ~${clock}`;
}

/** Padded crop size used for ETA before the request returns. */
export function estimateInpaintCropSize(
    points: Array<{ x: number; y: number }>,
    mapWidth: number,
    mapHeight: number
): { width: number; height: number } {
    if (points.length === 0) {
        return { width: 512, height: 512 };
    }
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const bw = Math.max(1, maxX - minX);
    const bh = Math.max(1, maxY - minY);
    const pad = Math.max(64, Math.min(256, Math.max(bw, bh) * 0.2));
    let width = Math.min(mapWidth, Math.ceil(maxX + pad) - Math.max(0, Math.floor(minX - pad)));
    let height = Math.min(
        mapHeight,
        Math.ceil(maxY + pad) - Math.max(0, Math.floor(minY - pad))
    );
    const maxSide = 1280;
    const side = Math.max(width, height);
    if (side > maxSide) {
        const scale = maxSide / side;
        width = Math.round(width * scale);
        height = Math.round(height * scale);
    }
    return { width: Math.max(8, width), height: Math.max(8, height) };
}

export async function fetchComfyStatus(): Promise<ComfyStatus> {
    const res = await fetch(`${getApiUrl()}/maps/generate/status`, {
        headers: authHeaders(false),
    });
    if (!res.ok) throw new Error('Failed to fetch ComfyUI status');
    return res.json();
}

export async function generateMap(
    payload: GenerateMapPayload,
    signal?: AbortSignal
): Promise<{ filename: string; folder: string }> {
    const res = await fetch(`${getApiUrl()}/maps/generate`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(payload),
        signal,
    });
    if (!res.ok) {
        const text = await res.text();
        throw new Error(text || 'Generate failed');
    }
    return res.json();
}

/** Overwrite a library map with session history bytes and retile. */
export async function replaceMapFile(
    blob: Blob,
    filename: string,
    folder?: string | null,
    signal?: AbortSignal
): Promise<{ filename: string; folder: string }> {
    const form = new FormData();
    form.append('file', blob, filename);
    form.append('filename', filename);
    form.append('folder', folder ?? '');
    const res = await fetch(`${getApiUrl()}/maps/replace-file`, {
        method: 'POST',
        headers: authService.getAuthHeader(),
        body: form,
        signal,
    });
    if (!res.ok) {
        const text = await res.text();
        throw new Error(text || 'Replace failed');
    }
    return res.json();
}

export async function aiEditMap(
    payload: {
        name: string;
        folder?: string | null;
        prompt: string;
        negative?: string | null;
        seed?: number | null;
    },
    signal?: AbortSignal
): Promise<AiDraftResult> {
    const res = await fetch(`${getApiUrl()}/maps/ai/edit`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(payload),
        signal,
    });
    if (!res.ok) {
        const text = await res.text();
        throw new Error(text || 'AI edit failed');
    }
    return res.json();
}

export async function aiInpaintMap(
    payload: {
        name: string;
        folder?: string | null;
        prompt: string;
        negative?: string | null;
        seed?: number | null;
        points: Array<{ x: number; y: number }>;
    },
    signal?: AbortSignal
): Promise<AiDraftResult> {
    const res = await fetch(`${getApiUrl()}/maps/ai/inpaint`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(payload),
        signal,
    });
    if (!res.ok) {
        const text = await res.text();
        throw new Error(text || 'Inpaint failed');
    }
    return res.json();
}

export async function cancelAiJob(): Promise<void> {
    const res = await fetch(`${getApiUrl()}/maps/ai/cancel`, {
        method: 'POST',
        headers: authHeaders(false),
    });
    if (!res.ok) {
        const text = await res.text();
        throw new Error(text || 'Cancel failed');
    }
}

export interface AiLayerRelative {
    x: number;
    y: number;
    scale: number;
    rotation: number;
}

export interface AiAcceptLayerResult {
    message: string;
    name: string;
    folder: string;
    parentMapKey: string;
    rootMapKey: string;
    relative: AiLayerRelative;
}

export interface AiLayersResponse {
    rootName: string | null;
    folder: string;
    layers: Array<{
        name: string;
        parentName: string;
        relative: AiLayerRelative;
    }>;
}

export async function acceptAiDraft(draftId: string): Promise<AiAcceptLayerResult> {
    const res = await fetch(`${getApiUrl()}/maps/ai/accept`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ draftId }),
    });
    if (!res.ok) {
        const text = await res.text();
        throw new Error(text || 'Accept failed');
    }
    return res.json();
}

export async function fetchMapAiLayers(
    folder: string | null | undefined,
    name: string
): Promise<AiLayersResponse> {
    const path = folder
        ? `${folder.replace(/^\/+|\/+$/g, '')}/${name}`
        : name;
    const encoded = path
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');
    const res = await fetch(`${getApiUrl()}/maps/ai/layers/${encoded}`, {
        headers: authHeaders(false),
    });
    if (!res.ok) {
        const text = await res.text();
        throw new Error(text || 'Failed to load AI layers');
    }
    return res.json();
}

export async function patchMapAiLayer(payload: {
    name: string;
    folder?: string | null;
    relative: AiLayerRelative;
}): Promise<void> {
    const res = await fetch(`${getApiUrl()}/maps/ai/layers`, {
        method: 'PATCH',
        headers: authHeaders(),
        body: JSON.stringify(payload),
    });
    if (!res.ok) {
        const text = await res.text();
        throw new Error(text || 'Failed to update AI layer');
    }
}

/** Permanently delete an AI overlay (PNG + tiles + manifest entry). */
export async function deleteAiLayerFile(
    name: string,
    folder?: string | null
): Promise<void> {
    const params = new URLSearchParams();
    if (folder) params.set('folder', folder);
    const qs = params.toString();
    const res = await fetch(
        `${getApiUrl()}/maps/file/${encodeURIComponent(name)}${qs ? `?${qs}` : ''}`,
        { method: 'DELETE', headers: authHeaders(false) }
    );
    if (!res.ok) {
        const text = await res.text();
        throw new Error(text || 'Failed to delete AI layer');
    }
}

export async function discardAiDraft(draftId: string): Promise<void> {
    const res = await fetch(`${getApiUrl()}/maps/ai/discard`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ draftId }),
    });
    if (!res.ok) {
        const text = await res.text();
        throw new Error(text || 'Discard failed');
    }
}

export function draftPreviewUrl(draftId: string): string {
    return `${getApiUrl()}/maps/ai/draft/${encodeURIComponent(draftId)}`;
}
