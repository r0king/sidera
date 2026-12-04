// A sheet: slides up from the bottom on a phone (with a drag handle and a close button),
// and is a centred panel, or a right-hand drawer, on a wide screen.
import { useEffect, useRef, type ReactNode } from 'react';

export function Sheet(props: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  testid?: string;
  /** On a wide screen: a drawer on the right instead of a centred panel. */
  drawer?: boolean;
  /** Fill most of the height on a phone, so a long form has room. */
  tall?: boolean;
  /** Hide the title row: the content brings its own heading. */
  bare?: boolean;
}) {
  const { onClose } = props;
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; dy: number } | null>(null);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus({ preventScroll: true });
    return () => prev?.focus?.({ preventScroll: true });
  }, []);

  const onDown = (e: React.PointerEvent) => {
    drag.current = { y: e.clientY, dy: 0 };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const el = ref.current;
    if (!d || !el) return;
    d.dy = Math.max(0, e.clientY - d.y);
    el.style.transition = 'none';
    el.style.transform = `translateY(${d.dy}px)`;
  };
  const onUp = () => {
    const d = drag.current;
    const el = ref.current;
    drag.current = null;
    if (!d || !el) return;
    el.style.transition = '';
    if (d.dy > 90) onClose();
    else el.style.transform = '';
  };

  return (
    <div className={`scrim bs ${props.drawer ? 'drawer' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className={`sheet bsheet ${props.tall ? 'tall' : ''} ${props.drawer ? 'drawer' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
        data-testid={props.testid}
        tabIndex={-1}
        ref={ref}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="bs-grab" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          <span className="bs-handle" aria-hidden="true" />
          {!props.bare && <h2 className="bs-title">{props.title}</h2>}
          <button type="button" className="icon-btn bs-close" aria-label="Close" data-testid="sheet-close" onPointerDown={(e) => e.stopPropagation()} onClick={onClose}>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <div className="bs-body">{props.children}</div>
      </div>
    </div>
  );
}
