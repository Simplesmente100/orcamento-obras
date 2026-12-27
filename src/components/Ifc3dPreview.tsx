import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  Compass,
  Eye,
  EyeOff,
  Maximize2,
  RotateCcw,
  ZoomIn,
  ZoomOut,
  CheckCircle2,
} from "lucide-react";
import type { Bim3dElement, IfcParseResult } from "../lib/ifcParser";
import { buildIfc3dScene, project3dPoint } from "../lib/ifcParser";

interface Ifc3dPreviewProps {
  parsed: IfcParseResult;
  storeyFilter: string;
  onChangeStoreyFilter: (storey: string) => void;
  linkedKeys: Record<string, string>;
  selectedGroupKey: string | null;
  onSelectGroupKey: (groupKey: string | null) => void;
}

interface FacePoly {
  element: Bim3dElement;
  points: Array<{ sx: number; sy: number }>;
  depth: number;
  shade: number;
}

function shadeHex(hex: string, factor: number): string {
  const clean = hex.replace("#", "");
  const r = Math.min(255, Math.max(0, Math.round(parseInt(clean.slice(0, 2), 16) * factor)));
  const g = Math.min(255, Math.max(0, Math.round(parseInt(clean.slice(2, 4), 16) * factor)));
  const b = Math.min(255, Math.max(0, Math.round(parseInt(clean.slice(4, 6), 16) * factor)));
  return `rgb(${r}, ${g}, ${b})`;
}

function pointInPoly(px: number, py: number, poly: Array<{ sx: number; sy: number }>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].sx, yi = poly[i].sy;
    const xj = poly[j].sx, yj = poly[j].sy;
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export const Ifc3dPreview: React.FC<Ifc3dPreviewProps> = ({
  parsed,
  storeyFilter,
  onChangeStoreyFilter,
  linkedKeys,
  selectedGroupKey,
  onSelectGroupKey,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const facesRef = useRef<FacePoly[]>([]);

  const [yaw, setYaw] = useState<number>(Math.PI / 4); // 45 deg
  const [pitch, setPitch] = useState<number>(0.58); // ~33 deg isometric
  const [zoom, setZoom] = useState<number>(1.0);
  const [hiddenClasses, setHiddenClasses] = useState<Record<string, boolean>>({});
  const [selectedEl, setSelectedEl] = useState<Bim3dElement | null>(null);
  const dragRef = useRef<{ active: boolean; x: number; y: number; moved: boolean }>({
    active: false,
    x: 0,
    y: 0,
    moved: false,
  });

  const scene = useMemo(() => buildIfc3dScene(parsed), [parsed]);

  const visibleElements = useMemo(() => {
    return scene.elements.filter((el) => {
      if (storeyFilter !== "ALL" && el.storeyName !== storeyFilter) return false;
      if (hiddenClasses[el.ifcClass]) return false;
      return true;
    });
  }, [scene, storeyFilter, hiddenClasses]);

  const toggleClass = (ifcClass: string) => {
    setHiddenClasses((prev) => ({ ...prev, [ifcClass]: !prev[ifcClass] }));
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect.width || 680));
    const h = Math.max(280, Math.round(rect.height || 360));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    // Background gradient
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, "#0f172a");
    bg.addColorStop(1, "#1e293b");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const baseScale = (Math.min(w, h) * 0.42) / scene.radius;
    const scale = baseScale * zoom;

    // Ground grid at z = 0
    ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
    ctx.lineWidth = 1;
    const gridExtent = Math.ceil(scene.radius * 1.15);
    for (let g = -gridExtent; g <= gridExtent; g += 2) {
      const p1 = project3dPoint({ x: g, y: -gridExtent, z: 0 }, scene.center, yaw, pitch, scale, w, h);
      const p2 = project3dPoint({ x: g, y: gridExtent, z: 0 }, scene.center, yaw, pitch, scale, w, h);
      ctx.beginPath();
      ctx.moveTo(p1.sx, p1.sy);
      ctx.lineTo(p2.sx, p2.sy);
      ctx.stroke();

      const q1 = project3dPoint({ x: -gridExtent, y: g, z: 0 }, scene.center, yaw, pitch, scale, w, h);
      const q2 = project3dPoint({ x: gridExtent, y: g, z: 0 }, scene.center, yaw, pitch, scale, w, h);
      ctx.beginPath();
      ctx.moveTo(q1.sx, q1.sy);
      ctx.lineTo(q2.sx, q2.sy);
      ctx.stroke();
    }

    // Build all 6 faces per box for painter's algorithm
    const faces: FacePoly[] = [];
    const faceDefs: Array<{ idx: [number, number, number, number]; shade: number }> = [
      { idx: [4, 5, 6, 7], shade: 1.08 }, // top (+z)
      { idx: [0, 1, 2, 3], shade: 0.55 }, // bottom (-z)
      { idx: [0, 1, 5, 4], shade: 0.85 }, // front (-y)
      { idx: [2, 3, 7, 6], shade: 0.72 }, // back (+y)
      { idx: [1, 2, 6, 5], shade: 0.94 }, // right (+x)
      { idx: [3, 0, 4, 7], shade: 0.66 }, // left (-x)
    ];

    for (const el of visibleElements) {
      const { x, y, z, dx, dy, dz } = el.bounds;
      const corners = [
        { x, y, z },
        { x: x + dx, y, z },
        { x: x + dx, y: y + dy, z },
        { x, y: y + dy, z },
        { x, y, z: z + dz },
        { x: x + dx, y, z: z + dz },
        { x: x + dx, y: y + dy, z: z + dz },
        { x, y: y + dy, z: z + dz },
      ].map((pt) => project3dPoint(pt, scene.center, yaw, pitch, scale, w, h));

      for (const fd of faceDefs) {
        const pts = fd.idx.map((i) => corners[i]);
        const avgDepth = (pts[0].depth + pts[1].depth + pts[2].depth + pts[3].depth) / 4;
        faces.push({
          element: el,
          points: pts.map((p) => ({ sx: p.sx, sy: p.sy })),
          depth: avgDepth,
          shade: fd.shade,
        });
      }
    }

    // Painter's algorithm: far to near (higher depth = farther back in this projection)
    faces.sort((a, b) => b.depth - a.depth);
    facesRef.current = faces;

    for (const f of faces) {
      const isSelected = selectedGroupKey === f.element.groupKey || selectedEl?.id === f.element.id;
      const isLinked = Boolean(linkedKeys[f.element.groupKey]);
      const baseColor = isSelected ? "#facc15" : isLinked ? "#10b981" : f.element.color;
      const isGlass = f.element.ifcClass === "IFCWINDOW" || f.element.ifcClass === "IFCCURTAINWALL";

      ctx.beginPath();
      ctx.moveTo(f.points[0].sx, f.points[0].sy);
      for (let i = 1; i < f.points.length; i++) {
        ctx.lineTo(f.points[i].sx, f.points[i].sy);
      }
      ctx.closePath();

      ctx.globalAlpha = isGlass ? 0.68 : isSelected ? 0.96 : 0.9;
      ctx.fillStyle = shadeHex(baseColor, f.shade);
      ctx.fill();

      ctx.globalAlpha = 1;
      ctx.strokeStyle = isSelected ? "#fef08a" : isLinked ? "#065f46" : "rgba(15, 23, 42, 0.55)";
      ctx.lineWidth = isSelected ? 1.5 : 0.75;
      ctx.stroke();
    }

    // Axis gizmo (bottom-left)
    const origin = { x: 42, y: h - 36 };
    const drawAxis = (vec: { x: number; y: number; z: number }, color: string, label: string) => {
      const p0 = project3dPoint({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, yaw, pitch, 20, origin.x * 2, origin.y * 2);
      const p1 = project3dPoint(vec, { x: 0, y: 0, z: 0 }, yaw, pitch, 20, origin.x * 2, origin.y * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(p0.sx, p0.sy);
      ctx.lineTo(p1.sx, p1.sy);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.font = "bold 10px Inter, sans-serif";
      ctx.fillText(label, p1.sx + 3, p1.sy + 3);
    };
    drawAxis({ x: 1, y: 0, z: 0 }, "#f87171", "X");
    drawAxis({ x: 0, y: 1, z: 0 }, "#4ade80", "Y");
    drawAxis({ x: 0, y: 0, z: 1 }, "#60a5fa", "Z");

    ctx.restore();
  }, [scene, visibleElements, yaw, pitch, zoom, selectedGroupKey, selectedEl, linkedKeys]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragRef.current = { active: true, x: e.clientX, y: e.clientY, moved: false };
    (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.x;
    const dy = e.clientY - dragRef.current.y;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragRef.current.moved = true;
    dragRef.current.x = e.clientX;
    dragRef.current.y = e.clientY;
    setYaw((prev) => prev + dx * 0.01);
    setPitch((prev) => Math.max(-0.2, Math.min(1.45, prev + dy * 0.008)));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasClick = dragRef.current.active && !dragRef.current.moved;
    dragRef.current.active = false;
    if (!wasClick || !canvasRef.current) return;

    const rect = canvasRef.current.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    // Hit test from nearest to farthest (reverse of painter's order)
    const faces = facesRef.current;
    for (let i = faces.length - 1; i >= 0; i--) {
      if (pointInPoly(cx, cy, faces[i].points)) {
        const hit = faces[i].element;
        setSelectedEl(hit);
        onSelectGroupKey(hit.groupKey);
        return;
      }
    }
    setSelectedEl(null);
    onSelectGroupKey(null);
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    setZoom((z) => Math.max(0.5, Math.min(2.6, z + (e.deltaY < 0 ? 0.12 : -0.12))));
  };

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-sm">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/80 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Box className="h-4 w-4 text-brand-600 dark:text-brand-400" />
          <span className="text-xs font-bold text-slate-900 dark:text-white">
            Visualizador 3D BIM (.IFC)
          </span>
          <span className="rounded-full bg-slate-200 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-700 dark:text-slate-300">
            {visibleElements.length} elementos visíveis
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <select
            value={storeyFilter}
            onChange={(e) => onChangeStoreyFilter(e.target.value)}
            className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs text-slate-800 dark:text-slate-100"
            title="Filtrar pavimento no 3D"
          >
            <option value="ALL">Todos os pavimentos</option>
            {scene.storeys.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>

          <button
            onClick={() => { setYaw(Math.PI / 4); setPitch(0.58); setZoom(1); }}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
            title="Vista Isométrica"
          >
            Isométrica
          </button>
          <button
            onClick={() => { setYaw(0); setPitch(1.42); }}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
            title="Vista de Topo (Planta)"
          >
            Topo
          </button>
          <button
            onClick={() => { setYaw(0); setPitch(0.08); }}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
            title="Vista Frontal"
          >
            Frontal
          </button>
          <button
            onClick={() => setZoom((z) => Math.min(2.6, z + 0.2))}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-1 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
            title="Aproximar"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => setZoom((z) => Math.max(0.5, z - 0.2))}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-1 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
            title="Afastar"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => {
              setYaw(Math.PI / 4);
              setPitch(0.58);
              setZoom(1);
              setHiddenClasses({});
              setSelectedEl(null);
              onSelectGroupKey(null);
            }}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-1 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
            title="Resetar câmera e filtros"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Canvas + HUD overlay */}
      <div className="relative h-[340px] w-full select-none bg-slate-950">
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onWheel={handleWheel}
          className="h-full w-full cursor-grab active:cursor-grabbing"
        />

        <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-1.5 rounded-lg bg-slate-900/80 px-2.5 py-1 text-[11px] text-slate-300 backdrop-blur">
          <Compass className="h-3.5 w-3.5 text-brand-400" />
          <span>Arraste para rotacionar • Scroll para zoom • Clique em um elemento para inspecionar</span>
        </div>

        {/* Selected Element HUD */}
        {selectedEl && (
          <div className="absolute right-3 top-3 w-64 rounded-xl border border-slate-700 bg-slate-900/95 p-3 text-xs text-slate-100 shadow-xl backdrop-blur">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-amber-400">
                  {selectedEl.classLabel}
                </div>
                <div className="font-semibold text-white leading-snug">{selectedEl.name}</div>
                <div className="text-[11px] text-slate-400">{selectedEl.storeyName}</div>
              </div>
              <button
                onClick={() => {
                  setSelectedEl(null);
                  onSelectGroupKey(null);
                }}
                className="text-[10px] text-slate-400 hover:text-white"
              >
                ✕
              </button>
            </div>
            <div className="mt-2.5 grid grid-cols-3 gap-1.5 rounded-lg bg-slate-800/80 p-2 text-center">
              <div>
                <div className="text-[9px] uppercase text-slate-400">Área</div>
                <div className="font-mono font-bold text-white">{selectedEl.areaM2} m²</div>
              </div>
              <div>
                <div className="text-[9px] uppercase text-slate-400">Volume</div>
                <div className="font-mono font-bold text-white">{selectedEl.volumeM3} m³</div>
              </div>
              <div>
                <div className="text-[9px] uppercase text-slate-400">Compr.</div>
                <div className="font-mono font-bold text-white">{selectedEl.lengthM} m</div>
              </div>
            </div>
            {linkedKeys[selectedEl.groupKey] && (
              <div className="mt-2 flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>{linkedKeys[selectedEl.groupKey]}</span>
              </div>
            )}
          </div>
        )}

        <div className="pointer-events-none absolute bottom-3 right-3 flex items-center gap-1 rounded-md bg-slate-900/75 px-2 py-1 text-[10px] text-slate-300">
          <Maximize2 className="h-3 w-3 text-slate-400" />
          <span>Zoom {Math.round(zoom * 100)}%</span>
        </div>
      </div>

      {/* Class color legend & visibility toggles */}
      <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/80 px-4 py-2.5">
        <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mr-1">
          Classes IFC:
        </span>
        {scene.classes.map((cls) => {
          const isHidden = Boolean(hiddenClasses[cls.ifcClass]);
          return (
            <button
              key={cls.ifcClass}
              onClick={() => toggleClass(cls.ifcClass)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                isHidden
                  ? "border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 text-slate-400 line-through"
                  : "border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700"
              }`}
              title={isHidden ? "Mostrar classe no 3D" : "Ocultar classe no 3D"}
            >
              <span
                className="h-2.5 w-2.5 rounded-full shrink-0"
                style={{ backgroundColor: cls.color, opacity: isHidden ? 0.35 : 1 }}
              />
              <span>{cls.label}</span>
              <span className="text-[10px] text-slate-500 dark:text-slate-400">({cls.count})</span>
              {isHidden ? <EyeOff className="h-3 w-3 text-slate-400" /> : <Eye className="h-3 w-3 text-slate-400" />}
            </button>
          );
        })}
        <span className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
          Vinculado à EAP
        </span>
      </div>
    </div>
  );
};
