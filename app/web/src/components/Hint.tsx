import { useCallback, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface Pos {
  x: number;
  y: number;
  up: boolean;
  width: number;
}

/**
 * Hover or tap popup that explains how to activate or use a feature.
 * The popup is drawn in a portal so it is never cut off by its container.
 */
export function Hint({
  title,
  text,
  children,
  align = 'left',
}: {
  title?: string;
  text: string;
  children: ReactNode;
  align?: 'left' | 'right';
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [pos, setPos] = useState<Pos | null>(null);
  const [pinned, setPinned] = useState(false);
  const id = useId();

  const show = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 24);
    let x = align === 'right' ? r.right - width : r.left;
    x = Math.max(12, Math.min(x, window.innerWidth - width - 12));
    const up = r.bottom + 170 > window.innerHeight && r.top > 190;
    setPos({ x, y: up ? r.top - 8 : r.bottom + 8, up, width });
  }, [align]);

  const close = useCallback(() => {
    setPinned(false);
    setPos(null);
  }, []);

  return (
    <span
      ref={ref}
      className={`hint${pos ? ' on' : ''}`}
      tabIndex={0}
      role="button"
      aria-describedby={pos ? id : undefined}
      onMouseEnter={show}
      onMouseLeave={() => {
        if (!pinned) setPos(null);
      }}
      onFocus={show}
      onBlur={close}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (pinned) {
          close();
        } else {
          setPinned(true);
          show();
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') close();
      }}
    >
      {children}
      {pos &&
        createPortal(
          <span
            id={id}
            role="tooltip"
            className="hint-pop"
            style={{
              left: pos.x,
              top: pos.y,
              width: pos.width,
              transform: pos.up ? 'translateY(-100%)' : undefined,
            }}
          >
            {title && <b>{title}</b>}
            {text}
          </span>,
          document.body,
        )}
    </span>
  );
}
