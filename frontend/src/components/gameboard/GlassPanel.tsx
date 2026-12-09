'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { getJsonCookie, setJsonCookie } from '@/lib/cookies';

export type GlassPanelEdge = 'left' | 'right' | 'bottom-left' | 'bottom-right';

const edgeClasses: Record<GlassPanelEdge, string> = {
  left: 'fixed bottom-0 left-0 rounded-tr-lg animate-in slide-in-from-left duration-200',
  right: 'fixed top-0 right-0 rounded-tl-lg animate-in slide-in-from-right duration-200',
  'bottom-left':
    'fixed bottom-0 left-0 rounded-tr-lg animate-in slide-in-from-left duration-200',
  'bottom-right':
    'fixed top-0 right-0 rounded-tl-lg animate-in slide-in-from-right duration-200',
};

type PanelSize = { width: number; height: number };

type ResizeAxis = 'width' | 'height';

interface GlassPanelProps {
  title: string;
  onClose?: () => void;
  /** Click handler for the panel title (e.g. deselect). */
  onTitleClick?: () => void;
  titleTooltip?: string;
  edge?: GlassPanelEdge;
  className?: string;
  headerActions?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** When set, enables drag-resize and cookie persistence for this panel. */
  storageKey?: string;
  defaultWidth?: number;
  defaultHeight?: number;
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
}

function panelCookieName(storageKey: string): string {
  return `spelltable_panel_${storageKey}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function readStoredSize(
  storageKey: string | undefined,
  defaults: PanelSize
): PanelSize {
  if (!storageKey) return defaults;
  const stored = getJsonCookie<Partial<PanelSize>>(panelCookieName(storageKey));
  if (!stored) return defaults;
  return {
    width:
      typeof stored.width === 'number' && Number.isFinite(stored.width)
        ? stored.width
        : defaults.width,
    height:
      typeof stored.height === 'number' && Number.isFinite(stored.height)
        ? stored.height
        : defaults.height,
  };
}

function isLeftAnchored(edge: GlassPanelEdge): boolean {
  return edge === 'left' || edge === 'bottom-left';
}

function isBottomAnchored(edge: GlassPanelEdge): boolean {
  return edge === 'left' || edge === 'bottom-left';
}

export const GlassPanel: React.FC<GlassPanelProps> = ({
  title,
  onClose,
  onTitleClick,
  titleTooltip,
  edge = 'right',
  className,
  headerActions,
  children,
  footer,
  storageKey,
  defaultWidth = 320,
  defaultHeight = Math.round(
    typeof window !== 'undefined' ? window.innerHeight * 0.8 : 480
  ),
  minWidth = 240,
  maxWidth = 720,
  minHeight = 200,
  maxHeight,
}) => {
  const resizable = Boolean(storageKey);
  const resolvedMaxHeight =
    maxHeight ??
    (typeof window !== 'undefined' ? Math.round(window.innerHeight * 0.9) : 900);

  const [size, setSize] = useState<PanelSize>({
    width: defaultWidth,
    height: defaultHeight,
  });
  const sizeRef = useRef(size);
  useEffect(() => {
    sizeRef.current = size;
  }, [size]);

  useEffect(() => {
    if (!storageKey) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restore persisted panel size from cookie after mount; cookies are unavailable during SSR render
    setSize(
      readStoredSize(storageKey, {
        width: defaultWidth,
        height: defaultHeight,
      })
    );
    // Restore once from cookie; defaults are only fallbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional mount/key restore
  }, [storageKey]);

  const resizeAxisRef = useRef<ResizeAxis | null>(null);
  const startPointerRef = useRef({ x: 0, y: 0 });
  const startSizeRef = useRef<PanelSize>(size);
  const [isResizing, setIsResizing] = useState(false);

  const persistSize = useCallback(
    (next: PanelSize) => {
      if (!storageKey) return;
      setJsonCookie(panelCookieName(storageKey), next);
    },
    [storageKey]
  );

  useEffect(() => {
    if (!isResizing) return;

    const onMove = (e: PointerEvent) => {
      const axis = resizeAxisRef.current;
      if (!axis) return;

      const dx = e.clientX - startPointerRef.current.x;
      const dy = e.clientY - startPointerRef.current.y;
      const start = startSizeRef.current;

      setSize((prev) => {
        if (axis === 'width') {
          const widthDelta = isLeftAnchored(edge) ? dx : -dx;
          return {
            ...prev,
            width: clamp(start.width + widthDelta, minWidth, maxWidth),
          };
        }
        const heightDelta = isBottomAnchored(edge) ? -dy : dy;
        return {
          ...prev,
          height: clamp(
            start.height + heightDelta,
            minHeight,
            resolvedMaxHeight
          ),
        };
      });
    };

    const onUp = () => {
      resizeAxisRef.current = null;
      setIsResizing(false);
      persistSize(sizeRef.current);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [
    isResizing,
    edge,
    minWidth,
    maxWidth,
    minHeight,
    resolvedMaxHeight,
    persistSize,
  ]);

  const beginResize = (axis: ResizeAxis, e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    resizeAxisRef.current = axis;
    startPointerRef.current = { x: e.clientX, y: e.clientY };
    startSizeRef.current = sizeRef.current;
    setIsResizing(true);
    document.body.style.cursor =
      axis === 'width' ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';
  };

  const widthHandleSide = isLeftAnchored(edge) ? 'right' : 'left';
  const heightHandleSide = isBottomAnchored(edge) ? 'top' : 'bottom';

  return (
    <div
      className={cn(
        'glass-panel relative z-[1000] flex min-h-[200px] flex-col',
        !resizable && 'w-80 max-h-[80%]',
        edgeClasses[edge],
        className
      )}
      style={
        resizable
          ? {
              width: size.width,
              height: size.height,
              maxWidth: '95vw',
              maxHeight: '90vh',
            }
          : undefined
      }
    >
      <div className="glass-panel-header flex shrink-0 items-center justify-between gap-2">
        <h3
          className={cn(
            'text-sm font-medium text-foreground',
            onTitleClick &&
              'cursor-pointer rounded-sm px-0.5 -mx-0.5 hover:text-foreground/80'
          )}
          onClick={onTitleClick}
          title={titleTooltip}
          role={onTitleClick ? 'button' : undefined}
          tabIndex={onTitleClick ? 0 : undefined}
          onKeyDown={
            onTitleClick
              ? (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onTitleClick();
                  }
                }
              : undefined
          }
        >
          {title}
        </h3>
        <div className="flex items-center gap-1">
          {headerActions}
          {onClose && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={onClose}
              title="Close"
            >
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
      <div className="glass-panel-scroll min-h-0 flex-1 overflow-y-auto p-2">
        {children}
      </div>
      {footer ? (
        <div className="shrink-0 border-t border-border/50 p-2">{footer}</div>
      ) : null}

      {resizable && (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize width"
            className={cn(
              'absolute top-0 bottom-0 z-10 w-1.5 cursor-col-resize touch-none',
              'hover:bg-primary/30 active:bg-primary/40',
              widthHandleSide === 'left' ? 'left-0' : 'right-0'
            )}
            onPointerDown={(e) => beginResize('width', e)}
          />
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize height"
            className={cn(
              'absolute left-0 right-0 z-10 h-1.5 cursor-row-resize touch-none',
              'hover:bg-primary/30 active:bg-primary/40',
              heightHandleSide === 'top' ? 'top-0' : 'bottom-0'
            )}
            onPointerDown={(e) => beginResize('height', e)}
          />
        </>
      )}
    </div>
  );
};
