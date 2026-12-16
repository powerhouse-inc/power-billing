/**
 * An image preview with zoom (ticket 40).
 *
 * Copies the zoom of the invoice editor's line-item attachment viewer
 * (`AttachmentViewerModal` in @powerhousedao/invoice 2.0.1, which the package
 * does not export): the frame keeps the size the image fits at, and the image
 * scales inside it with a CSS transform. Zoom with the − and + buttons, the
 * mouse wheel or a trackpad pinch over the image, then drag to pan. The
 * percentage button resets to 100%. Zoom runs from 100% to 500% in 25% steps.
 *
 * It shows the object URL the preview already fetched: no request of its own.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { Minus, Plus } from "lucide-react";
import { Button } from "./Primitives.js";

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 5;
export const ZOOM_STEP = 0.25;
/** The tallest the frame gets at 100%, in CSS pixels. */
const FIT_MAX_H = 480;

interface Size {
  w: number;
  h: number;
}

export function clampZoom(z: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, +z.toFixed(3)));
}

/** The image's size at 100%: fits `maxW` × {@link FIT_MAX_H}, never upscaled. */
export function computeFit(natural: Size, maxW: number): Size | null {
  if (natural.w <= 0 || natural.h <= 0) return null;
  const width = maxW > 0 ? maxW : natural.w;
  const s = Math.min(width / natural.w, FIT_MAX_H / natural.h, 1);
  return { w: natural.w * s, h: natural.h * s };
}

/** Keeps the scaled image covering the frame: no gap at any edge. */
export function clampPan(
  x: number,
  y: number,
  z: number,
  fit: Size | null,
): { x: number; y: number } {
  if (!fit) return { x: 0, y: 0 };
  const maxX = (fit.w * (z - 1)) / 2;
  const maxY = (fit.h * (z - 1)) / 2;
  return {
    x: Math.min(maxX, Math.max(-maxX, x)),
    y: Math.min(maxY, Math.max(-maxY, y)),
  };
}

export function ZoomableImage({ url, label }: { url: string; label: string }) {
  const [zoom, setZoom] = useState(1);
  const [natural, setNatural] = useState<Size | null>(null);
  const [maxW, setMaxW] = useState(0);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragStart = useRef<{
    x: number;
    y: number;
    panX: number;
    panY: number;
  } | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);

  // A new file starts at 100%, centred, and is measured again.
  const [shownUrl, setShownUrl] = useState(url);
  if (url !== shownUrl) {
    setShownUrl(url);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setNatural(null);
  }

  const fit = natural ? computeFit(natural, maxW) : null;

  // The wheel handler is a native listener (it must call preventDefault), so
  // it reads the latest values from refs.
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  const fitRef = useRef(fit);
  useLayoutEffect(() => {
    zoomRef.current = zoom;
    panRef.current = pan;
    fitRef.current = fit;
  });

  const fitW = fit?.w;
  const fitH = fit?.h;
  useEffect(() => {
    const node = frameRef.current;
    if (!node) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const f = fitRef.current;
      if (!f) return;
      const z0 = zoomRef.current;
      const dy = Math.max(-120, Math.min(120, e.deltaY));
      const z1 = clampZoom(z0 * Math.exp(-dy * 0.0015));
      if (z1 === z0) return;
      const rect = node.getBoundingClientRect();
      const cx = e.clientX - (rect.left + rect.width / 2);
      const cy = e.clientY - (rect.top + rect.height / 2);
      const p0 = panRef.current;
      const ratio = z1 / z0;
      setZoom(z1);
      setPan(
        z1 <= 1
          ? { x: 0, y: 0 }
          : clampPan(cx - (cx - p0.x) * ratio, cy - (cy - p0.y) * ratio, z1, f),
      );
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [fitW, fitH]);

  const applyZoom = (next: number) => {
    const z = clampZoom(next);
    setZoom(z);
    setPan((p) => (z <= 1 ? { x: 0, y: 0 } : clampPan(p.x, p.y, z, fit)));
  };

  const onMouseDown = (e: ReactMouseEvent) => {
    if (zoom <= 1) return;
    e.preventDefault();
    dragStart.current = {
      x: e.clientX,
      y: e.clientY,
      panX: pan.x,
      panY: pan.y,
    };
    setDragging(true);
  };
  const onMouseMove = (e: ReactMouseEvent) => {
    const d = dragStart.current;
    if (!d) return;
    setPan(
      clampPan(
        d.panX + (e.clientX - d.x),
        d.panY + (e.clientY - d.y),
        zoom,
        fit,
      ),
    );
  };
  const endDrag = () => {
    dragStart.current = null;
    setDragging(false);
  };

  const percent = Math.round(zoom * 100);

  return (
    <div className="bl-zoom">
      <div className="bl-zoom-controls" role="group" aria-label="Zoom">
        <Button
          kind="quiet"
          aria-label="Zoom out"
          disabled={zoom <= ZOOM_MIN}
          onClick={() => applyZoom(zoom - ZOOM_STEP)}
        >
          <Minus aria-hidden="true" />
        </Button>
        <Button
          kind="quiet"
          className="bl-zoom-reset"
          aria-label={`Reset zoom, now ${percent}%`}
          title="Reset zoom"
          onClick={() => applyZoom(1)}
        >
          {percent}%
        </Button>
        <Button
          kind="quiet"
          aria-label="Zoom in"
          disabled={zoom >= ZOOM_MAX}
          onClick={() => applyZoom(zoom + ZOOM_STEP)}
        >
          <Plus aria-hidden="true" />
        </Button>
      </div>
      <div className="bl-evidence-preview-body bl-zoom-body" ref={bodyRef}>
        {fit ? (
          <div
            ref={frameRef}
            className="bl-zoom-frame"
            data-zoomed={zoom > 1 ? (dragging ? "dragging" : "true") : "false"}
            style={{ width: fit.w, height: fit.h }}
            onMouseDown={onMouseDown}
            onMouseMove={onMouseMove}
            onMouseUp={endDrag}
            onMouseLeave={endDrag}
          >
            <img
              src={url}
              alt={label}
              draggable={false}
              className="bl-zoom-img"
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              }}
            />
          </div>
        ) : (
          <img
            src={url}
            alt={label}
            className="bl-evidence-preview-img"
            onLoad={(e) => {
              const img = e.currentTarget;
              // The frame may be as wide as the preview body's inner width.
              setMaxW(bodyRef.current?.clientWidth ?? 0);
              setNatural({ w: img.naturalWidth, h: img.naturalHeight });
            }}
          />
        )}
      </div>
    </div>
  );
}
