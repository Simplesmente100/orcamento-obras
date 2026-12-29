import React, { useEffect, useRef, useState } from "react";
import { LocateFixed, MapPin } from "lucide-react";
import type { RdoLocation } from "../types";
import "leaflet/dist/leaflet.css";

interface RdoMapPickerProps {
  location?: RdoLocation;
  disabled?: boolean;
  onChange: (loc: RdoLocation) => void;
}

const DEFAULT_LAT = -3.7319; // Fortaleza/CE
const DEFAULT_LNG = -38.5267;

export const RdoMapPicker: React.FC<RdoMapPickerProps> = ({ location, disabled, onChange }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<import("leaflet").Map | null>(null);
  const markerRef = useRef<import("leaflet").CircleMarker | null>(null);
  const [gpsStatus, setGpsStatus] = useState<string | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!containerRef.current || mapRef.current) return;
      const L = await import("leaflet");
      if (cancelled || !containerRef.current) return;
      const lat = location?.lat ?? DEFAULT_LAT;
      const lng = location?.lng ?? DEFAULT_LNG;
      const map = L.map(containerRef.current, { zoomControl: true }).setView([lat, lng], location ? 15 : 12);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: "&copy; OpenStreetMap contributors",
        maxZoom: 19,
      }).addTo(map);

      const marker = L.circleMarker([lat, lng], {
        radius: 8,
        color: "#1d4ed8",
        fillColor: "#3b82f6",
        fillOpacity: 0.8,
        weight: 2,
      }).addTo(map);

      map.on("click", (e: import("leaflet").LeafletMouseEvent) => {
        if (disabledRef.current) return;
        marker.setLatLng(e.latlng);
        onChangeRef.current({
          lat: Number(e.latlng.lat.toFixed(6)),
          lng: Number(e.latlng.lng.toFixed(6)),
          source: "MAPA",
        });
      });

      mapRef.current = map;
      markerRef.current = marker;
    })();

    return () => {
      cancelled = true;
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        markerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (location && mapRef.current && markerRef.current) {
      markerRef.current.setLatLng([location.lat, location.lng]);
      mapRef.current.setView([location.lat, location.lng], Math.max(mapRef.current.getZoom(), 14));
    }
  }, [location?.lat, location?.lng]);

  const handleUseGps = () => {
    if (disabled) return;
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setGpsStatus("Geolocalização não suportada neste navegador.");
      return;
    }
    setGpsStatus("Obtendo coordenadas GPS...");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const loc: RdoLocation = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracy: Math.round(pos.coords.accuracy),
          source: "GPS",
        };
        onChange(loc);
        setGpsStatus("GPS capturado (±" + Math.round(pos.coords.accuracy) + "m).");
      },
      (err) => {
        setGpsStatus("Não foi possível obter GPS: " + err.message + ". Clique no mapa para marcar manualmente.");
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
          <MapPin className="h-4 w-4 text-blue-600" />
          Localização (OpenStreetMap / GPS)
        </div>
        <button
          type="button"
          disabled={disabled}
          onClick={handleUseGps}
          className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300"
        >
          <LocateFixed className="h-3.5 w-3.5" /> Usar meu GPS
        </button>
      </div>
      <div ref={containerRef} className="h-48 w-full overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700" />
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
        <span>
          {location
            ? "Lat: " + location.lat.toFixed(6) + " | Lng: " + location.lng.toFixed(6) + " (" + (location.source || "GPS") + ")"
            : "Clique no mapa ou use o GPS para registrar o ponto da obra."}
        </span>
        {gpsStatus && <span className="text-blue-600">{gpsStatus}</span>}
      </div>
    </div>
  );
};