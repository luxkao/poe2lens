import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  /** Optional header rendered inside the top draggable handle zone (so thumb-swiping the header also dismisses). */
  header?: ReactNode;
  children: ReactNode;
  maxHeightClass?: string;
  zIndexClass?: string;
}

const EXIT_DURATION_MS = 190;

// Reference-counted body scroll lock so stacked modals/sheets never prematurely unlock background scroll
let activeBodyLocks = 0;
let savedHtmlOverflow = '';
let savedBodyOverflow = '';

function acquireBodyScrollLock() {
  if (typeof document === 'undefined') return;
  if (activeBodyLocks === 0) {
    savedHtmlOverflow = document.documentElement.style.overflow;
    savedBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
  }
  activeBodyLocks++;
}

function releaseBodyScrollLock() {
  if (typeof document === 'undefined') return;
  activeBodyLocks = Math.max(0, activeBodyLocks - 1);
  if (activeBodyLocks === 0) {
    document.documentElement.style.overflow = savedHtmlOverflow;
    document.body.style.overflow = savedBodyOverflow;
  }
}

/**
 * Mobile-first diegetic BottomSheet with:
 * - Fast GPU-composited slide-up enter (210ms) and slide-down exit (190ms)
 * - Snapshot preservation so content stays visible while sliding out
 * - Strict background scroll lock (prevents scrolling the page behind the sheet)
 * - Smooth touch/pointer swipe-down to dismiss with coupled backdrop fade
 * - Proper flex/min-h-0 containment so tall scrollable lists never squish or overlap
 */
export function BottomSheet({
  open,
  onClose,
  header,
  children,
  maxHeightClass = 'max-h-[86dvh]',
  zIndexClass = 'z-50',
}: BottomSheetProps) {
  const [rendered, setRendered] = useState(open);
  const [visible, setVisible] = useState(false);
  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  // Preserve last non-empty header/children so closing animations don't flash blank
  const snapshotRef = useRef<{ header?: ReactNode; children: ReactNode }>({
    header,
    children,
  });
  if (open) {
    snapshotRef.current = { header, children };
  }

  const dragStartYRef = useRef<number | null>(null);
  const dragStartTimeRef = useRef<number>(0);
  const pointerIdRef = useRef<number | null>(null);

  // Mount/unmount lifecycle with enter/exit animation frames
  useEffect(() => {
    if (open) {
      setRendered(true);
      setDragY(0);
      setIsDragging(false);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setVisible(true);
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        window.cancelAnimationFrame(raf2);
      };
    } else if (rendered) {
      setVisible(false);
      const timer = window.setTimeout(() => {
        setRendered(false);
        setDragY(0);
        setIsDragging(false);
      }, EXIT_DURATION_MS);
      return () => window.clearTimeout(timer);
    }
  }, [open, rendered]);

  // Body scroll lock + Escape key while open
  useEffect(() => {
    if (!open) return;
    acquireBodyScrollLock();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      releaseBodyScrollLock();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  if (!rendered) return null;

  const beginDrag = (clientY: number, pointerId?: number) => {
    dragStartYRef.current = clientY;
    dragStartTimeRef.current = performance.now();
    if (typeof pointerId === 'number') pointerIdRef.current = pointerId;
    setIsDragging(true);
  };

  const moveDrag = (clientY: number) => {
    if (dragStartYRef.current === null) return;
    const delta = Math.max(0, clientY - dragStartYRef.current);
    setDragY(delta);
  };

  const finishDrag = (clientY: number) => {
    if (dragStartYRef.current === null) return;
    const delta = Math.max(0, clientY - dragStartYRef.current);
    const elapsedMs = Math.max(1, performance.now() - dragStartTimeRef.current);
    const velocity = delta / elapsedMs; // px per ms

    dragStartYRef.current = null;
    pointerIdRef.current = null;
    setIsDragging(false);

    if (delta >= 85 || (delta >= 32 && velocity >= 0.45)) {
      // Trigger smooth slide-down exit from current dragged position
      setVisible(false);
      onClose();
    } else {
      setDragY(0);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, textarea')) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    beginDrag(e.clientY, e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== e.pointerId) return;
    moveDrag(e.clientY);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== e.pointerId) return;
    finishDrag(e.clientY);
  };

  const handlePointerCancel = () => {
    dragStartYRef.current = null;
    pointerIdRef.current = null;
    setIsDragging(false);
    setDragY(0);
  };

  const dragProgress = Math.min(1, dragY / 280);
  const backdropOpacity = visible ? Math.max(0, 1 - dragProgress * 0.75) : 0;
  const sheetTransform = !visible
    ? 'translate3d(0, 100%, 0)'
    : dragY > 0
    ? `translate3d(0, ${dragY}px, 0)`
    : 'translate3d(0, 0, 0)';

  const displayedHeader = open ? header : snapshotRef.current.header;
  const displayedChildren = open ? children : snapshotRef.current.children;

  const sheetUi = (
    <div
      className={`fixed inset-0 ${zIndexClass} flex items-end justify-center overscroll-none ${
        open ? '' : 'pointer-events-none'
      }`}
      onClick={open ? onClose : undefined}
      onTouchMove={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
        }
      }}
    >
      {/* Dedicated GPU-animated backdrop layer (opacity only, no expensive blur animation) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-black/78"
        style={{
          opacity: backdropOpacity,
          transition: isDragging
            ? 'none'
            : visible
            ? 'opacity 180ms ease-out'
            : `opacity ${EXIT_DURATION_MS}ms ease-in`,
        }}
      />

      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className={`poe-tooltip-frame relative flex ${maxHeightClass} w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border-b-0 overscroll-contain will-change-transform`}
        style={{
          transform: sheetTransform,
          transition: isDragging
            ? 'none'
            : visible
            ? 'transform 210ms cubic-bezier(0.22, 1, 0.36, 1)'
            : `transform ${EXIT_DURATION_MS}ms cubic-bezier(0.4, 0, 1, 1)`,
          paddingBottom: 'max(1rem, env(safe-area-inset-bottom, 0px))',
        }}
      >
        {/* Top Swipe-Down Handle + Optional Header */}
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          className="shrink-0 touch-none select-none px-4 pt-3 pb-2"
        >
          <div className="mb-2.5 flex items-center justify-center py-1 cursor-grab active:cursor-grabbing">
            <div className="h-1.5 w-12 rounded-full bg-white/25 transition-colors hover:bg-white/40" />
          </div>
          {displayedHeader}
        </div>

        {/* Sheet Body — children can cleanly use flex-1 min-h-0 overflow-y-auto */}
        <div className="flex min-h-0 flex-1 flex-col px-4">{displayedChildren}</div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return sheetUi;
  return createPortal(sheetUi, document.body);
}
