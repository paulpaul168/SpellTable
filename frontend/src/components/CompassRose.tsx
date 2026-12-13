'use client';

import { cn } from '@/lib/utils';

export type CompassCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

interface CompassRoseProps {
    corner: CompassCorner;
    /** Degrees clockwise; 0 = north up. Clamped to 0-359 at render. */
    rotation: number;
    /** Disc diameter in pixels. */
    size?: number;
    zIndex?: number;
    className?: string;
}

const CORNER_POSITION: Record<CompassCorner, string> = {
    'top-left': 'top-3 left-3',
    'top-right': 'top-3 right-3',
    'bottom-left': 'bottom-3 left-3',
    'bottom-right': 'bottom-3 right-3',
};

function clampRotation(degrees: number): number {
    if (!Number.isFinite(degrees)) return 0;
    return ((Math.round(degrees) % 360) + 360) % 360;
}

/** Decorative compass rose; the amber north needle points at configured north. */
export function CompassRose({
    corner,
    rotation,
    size = 64,
    zIndex,
    className,
}: CompassRoseProps) {
    return (
        <div
            className={cn(
                'pointer-events-none absolute rounded-full border border-amber-500/40 bg-zinc-950/60 shadow-lg backdrop-blur-sm',
                CORNER_POSITION[corner],
                className
            )}
            style={{ width: size, height: size, zIndex }}
            aria-hidden="true"
        >
            <svg
                viewBox="0 0 100 100"
                className="h-full w-full transition-transform duration-200"
                style={{ transform: `rotate(${clampRotation(rotation)}deg)` }}
            >
                {/* Cardinal letters around the rose; N highlighted amber */}
                <text
                    x="50"
                    y="15"
                    textAnchor="middle"
                    fontSize="13"
                    fontWeight="700"
                    fill="#fbbf24"
                >
                    N
                </text>
                <text
                    x="87"
                    y="54.5"
                    textAnchor="middle"
                    fontSize="12"
                    fontWeight="600"
                    fill="rgba(228, 228, 231, 0.85)"
                >
                    E
                </text>
                <text
                    x="50"
                    y="95"
                    textAnchor="middle"
                    fontSize="12"
                    fontWeight="600"
                    fill="rgba(228, 228, 231, 0.85)"
                >
                    S
                </text>
                <text
                    x="13"
                    y="54.5"
                    textAnchor="middle"
                    fontSize="12"
                    fontWeight="600"
                    fill="rgba(228, 228, 231, 0.85)"
                >
                    W
                </text>
                <polygon
                    points="50,22 58,42 78,50 58,58 50,78 42,58 22,50 42,42"
                    fill="rgba(212, 212, 216, 0.75)"
                />
                <polygon points="50,22 58,42 50,50 42,42" fill="#fbbf24" />
                <circle
                    cx="50"
                    cy="50"
                    r="3.5"
                    fill="#18181b"
                    stroke="#fbbf24"
                    strokeWidth="1.5"
                />
            </svg>
        </div>
    );
}