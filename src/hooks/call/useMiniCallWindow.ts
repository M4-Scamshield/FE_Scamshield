import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";

const GAP = 12;
const clamp = (value: number, maximum: number) => Math.max(GAP, Math.min(value, Math.max(GAP, maximum)));

export function useMiniCallWindow(panelRef: RefObject<HTMLElement | null>, open: boolean, collapsed: boolean, chatOpen: boolean) {
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointerId: number; x: number; y: number; left: number; top: number } | null>(null);
  const width = Math.max(0, Math.min(area.width < 600 ? 180 : 264, area.width - GAP * 2));
  const height = Math.max(0, Math.min(collapsed ? 40 : 40 + width * 9 / 16, area.height - GAP * 2));
  const x = clamp(position?.x ?? area.width - GAP - width, area.width - GAP - width);
  const y = clamp(position?.y ?? (chatOpen ? GAP : area.height - GAP - height), area.height - GAP - height);

  useLayoutEffect(() => {
    const container = panelRef.current?.parentElement;
    if (!container) return;
    const measure = () => {
      const bounds = container.getBoundingClientRect();
      setArea((previous) => previous.width === bounds.width && previous.height === bounds.height ? previous : { width: bounds.width, height: bounds.height });
      drag.current = null;
      setDragging(false);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [panelRef]);

  useLayoutEffect(() => {
    if (!open) { drag.current = null; setDragging(false); }
  }, [open]);

  const moveTo = (left: number, top: number) => setPosition({
    x: clamp(left, area.width - GAP - width), y: clamp(top, area.height - GAP - height),
  });
  const finish = () => { drag.current = null; setDragging(false); };
  const moveProps = {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: x, top: y };
      setDragging(true);
    },
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
      const start = drag.current;
      if (start?.pointerId === event.pointerId) moveTo(start.left + event.clientX - start.x, start.top + event.clientY - start.y);
    },
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
      if (drag.current?.pointerId !== event.pointerId) return;
      finish();
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    },
    onPointerCancel: finish,
    onLostPointerCapture: finish,
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      const step = event.shiftKey ? 48 : 16;
      const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
      const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
      if (!dx && !dy) return;
      event.preventDefault();
      moveTo(x + dx, y + dy);
    },
  };
  return { rect: { x, y, width, height }, dragging, moveProps };
}
