import { useEffect, useRef, useState, type ReactNode } from 'react';

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  /** Optional header rendered inside the top draggable handle zone (so thumb-swiping the header also dismisses). */
  header?: ReactNode;
  children: ReactNode;
  maxHeightClass?: string;
  zIndexClass?: string;
}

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
 * - Strict background scroll lock (prevents scrolling the page behind the sheet)
 * - Smooth touch/pointer swipe-down to dismiss on the top drag handle & header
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
  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const dragStartYRef = useRef<number | null>(null);
  const dragStartTimeRef = useRef<number>(0);
  const pointerIdRef = useRef<number | null>(null);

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
      setDragY(0);
      setIsDragging(false);
    };
  }, [open, onClose]);

  if (!open) return null;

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
      setDragY(0);
      onClose();
    } else {
      setDragY(0);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Allow interactive buttons/inputs inside header to work normally without hijacking clicks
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

  return (
    <div
      className={`fixed inset-0 ${zIndexClass} flex items-end justify-center bg-black/75 backdrop-blur-xs overscroll-none`}
      onClick={onClose}
      onTouchMove={(e) => {
        // Block backdrop touch scroll from moving the background page on iOS/Android
        if (e.target === e.currentTarget) {
          e.preventDefault();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className={`poe-tooltip-frame flex ${maxHeightClass} w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border-b-0 overscroll-contain`}
        style={{
          transform: dragY > 0 ? `translateY(${dragY}px)` : undefined,
          transition: isDragging ? 'none' : 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)',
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
            <div className="h-1.5 w-12 rounded-full bg-white/25" />
          </div>
          {header}
        </div>

        {/* Sheet Body — children can cleanly use flex-1 min-h-0 overflow-y-auto */}
        <div className="flex min-h-0 flex-1 flex-col px-4">{children}</div>
      </div>
    </div>
  );
}
