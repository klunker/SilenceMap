import React, { useEffect, useRef, useState } from 'react';
import { GeoLocation, Place } from '../types';

// Helper to access global Leaflet instance
declare global {
  interface Window {
    L: any;
  }
}

interface MapBounds {
  north: number;
  south: number;
  east: number;
  west: number;
}

interface MapVisualizationProps {
  userLocation: GeoLocation;
  inspectionLocation?: GeoLocation | null;
  quietPlaces: Place[];
  selectedPlaceId?: string | null;
  noiseGrid: { lat: number; lng: number; intensity: number }[];
  showHeatmap: boolean;
  routePath?: GeoLocation[];
  theme: 'dark' | 'light';
  onUserLocationUpdate: (location: GeoLocation) => void;
  onInspectLocation: (location: GeoLocation) => void;
  onRouteToLocation: (location: GeoLocation) => void;
  onCenterUser: () => void;
  onBoundsChange: (bounds: MapBounds) => void;
}

export const MapVisualization: React.FC<MapVisualizationProps> = ({ 
  userLocation, 
  inspectionLocation,
  quietPlaces, 
  selectedPlaceId,
  noiseGrid,
  showHeatmap,
  routePath,
  theme,
  onUserLocationUpdate,
  onInspectLocation,
  onRouteToLocation,
  onCenterUser,
  onBoundsChange
}) => {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<any>(null);
  const markersRef = useRef<any[]>([]);
  const circlesRef = useRef<any[]>([]);
  const userMarkerRef = useRef<any>(null);
  const inspectionMarkerRef = useRef<any>(null);
  const routePolylineRef = useRef<any>(null);
  const lastPanTargetRef = useRef<{lat: number, lng: number} | null>(null);
  
  const [contextMenu, setContextMenu] = useState<{x: number, y: number, lat: number, lng: number} | null>(null);

  // Helper function to get color based on dB level
  const getNoiseColor = (db: number) => {
    if (db <= 45) return '#10b981'; // Emerald (Zen)
    if (db <= 55) return '#84cc16'; // Lime (Comfort)
    if (db <= 65) return '#eab308'; // Yellow (Moderate)
    if (db <= 75) return '#f97316'; // Orange (High)
    return '#ef4444'; // Red (Danger)
  };

  // Helper to extract and emit bounds
  const updateBounds = () => {
    if (!mapInstanceRef.current) return;
    const bounds = mapInstanceRef.current.getBounds();
    onBoundsChange({
      north: bounds.getNorth(),
      south: bounds.getSouth(),
      east: bounds.getEast(),
      west: bounds.getWest()
    });
  };

  // Initialize Map
  useEffect(() => {
    if (mapContainerRef.current && !mapInstanceRef.current && window.L) {
      const L = window.L;
      
      // Create Map
      const map = L.map(mapContainerRef.current, {
        zoomControl: false, 
        attributionControl: false,
        contextmenu: true
      }).setView([userLocation.lat, userLocation.lng], 15);

      // Add Tiles (We use CSS to invert for dark mode, standard for light)
      const tileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        className: 'map-tiles-target' // We will target this class dynamically via CSS in render
      }).addTo(map);
      
      // Add Zoom Control to bottom-right
      L.control.zoom({
        position: 'bottomright'
      }).addTo(map);

      // Context Menu Event Listener
      map.on('contextmenu', (e: any) => {
        setContextMenu({
            x: e.containerPoint.x,
            y: e.containerPoint.y,
            lat: e.latlng.lat,
            lng: e.latlng.lng
        });
      });

      // Event Listeners for UI/Logic
      map.on('movestart', () => setContextMenu(null));
      map.on('click', () => setContextMenu(null));
      map.on('zoomstart', () => setContextMenu(null));
      
      // Emit bounds on move/zoom end
      map.on('moveend', updateBounds);
      map.on('zoomend', updateBounds);

      mapInstanceRef.current = map;
      
      // Initial bounds
      setTimeout(updateBounds, 500);
    }

    return () => {
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
      }
    };
  }, []); // Run once on mount

  // Handle Map Panning (Only when target changes)
  useEffect(() => {
    if (!mapInstanceRef.current) return;
    const map = mapInstanceRef.current;

    const targetLocation = inspectionLocation || userLocation;
    
    // Only pan if the target location has actually changed significantly to avoid locking
    const shouldPan = !lastPanTargetRef.current || 
        Math.abs(lastPanTargetRef.current.lat - targetLocation.lat) > 0.0001 ||
        Math.abs(lastPanTargetRef.current.lng - targetLocation.lng) > 0.0001;

    if (shouldPan) {
        map.panTo([targetLocation.lat, targetLocation.lng], {
            animate: true,
            duration: 0.5 
        });
        lastPanTargetRef.current = targetLocation;
    }
  }, [userLocation, inspectionLocation]); // Intentionally separate from other effect

  // Update Markers, Heatmap, Route
  useEffect(() => {
    if (!mapInstanceRef.current || !window.L) return;
    const L = window.L;
    const map = mapInstanceRef.current;

    // --- 1. User Marker ---
    if (userMarkerRef.current) {
        userMarkerRef.current.setLatLng([userLocation.lat, userLocation.lng]);
        userMarkerRef.current.off('click');
        userMarkerRef.current.on('click', onCenterUser);
    } else {
        const userIcon = L.divIcon({
            className: 'bg-transparent cursor-pointer',
            html: `<div class="relative flex items-center justify-center w-6 h-6 hover:scale-110 transition-transform">
                    <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75"></span>
                    <span class="relative inline-flex rounded-full h-4 w-4 bg-blue-500 border-2 border-white"></span>
                   </div>`,
            iconSize: [24, 24],
            iconAnchor: [12, 12]
        });
        userMarkerRef.current = L.marker([userLocation.lat, userLocation.lng], { icon: userIcon }).addTo(map);
        userMarkerRef.current.on('click', onCenterUser);
    }

    // --- 2. Inspection Marker ---
    if (inspectionLocation) {
        if (inspectionMarkerRef.current) {
            inspectionMarkerRef.current.setLatLng([inspectionLocation.lat, inspectionLocation.lng]);
        } else {
             const inspectIcon = L.divIcon({
                className: 'bg-transparent',
                html: `<div class="relative flex items-center justify-center w-10 h-10">
                        <span class="absolute inline-flex h-full w-full rounded-full bg-yellow-400 opacity-30 animate-ping"></span>
                        <div class="relative flex items-center justify-center w-8 h-8 bg-yellow-500 rounded-full border-2 border-white shadow-lg text-white">
                             <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
                        </div>
                       </div>`,
                iconSize: [40, 40],
                iconAnchor: [20, 20]
            });
            inspectionMarkerRef.current = L.marker([inspectionLocation.lat, inspectionLocation.lng], { icon: inspectIcon }).addTo(map);
        }
    } else {
        if (inspectionMarkerRef.current) {
            inspectionMarkerRef.current.remove();
            inspectionMarkerRef.current = null;
        }
    }

    // --- 3. Places Markers ---
    markersRef.current.forEach(m => m.remove());
    markersRef.current = [];
    circlesRef.current.forEach(c => c.remove());
    circlesRef.current = [];

    quietPlaces.forEach(place => {
        const color = getNoiseColor(place.avgDb);
        const isSelected = selectedPlaceId === place.id;
        
        const placeIcon = L.divIcon({
            className: 'bg-transparent',
            html: `<div class="flex flex-col items-center justify-center group ${isSelected ? 'z-[100]' : ''}">
                    <div class="w-6 h-6 rounded-full border-2 ${isSelected ? 'border-emerald-400 scale-125' : 'border-gray-900'} flex items-center justify-center text-white text-[10px] font-bold shadow-lg transition-transform group-hover:scale-110" style="background-color: ${color}">
                        ${place.rating}
                    </div>
                    <div class="bg-gray-900 text-white text-[10px] px-1 rounded mt-1 whitespace-nowrap opacity-80 shadow-md ${isSelected ? 'block' : 'hidden'} group-hover:block transition-opacity z-50">${place.name}</div>
                   </div>`,
            iconSize: [30, 40],
            iconAnchor: [15, 20]
        });
        
        const marker = L.marker([place.location.lat, place.location.lng], { icon: placeIcon })
            .on('click', () => onInspectLocation(place.location))
            .addTo(map);
        markersRef.current.push(marker);
    });

    // --- 4. Noise Heatmap ---
    if (showHeatmap) {
        noiseGrid.forEach(point => {
            const color = getNoiseColor(point.intensity);
            const circle = L.circle([point.lat, point.lng], {
                color: 'transparent',
                fillColor: color,
                fillOpacity: 0.3,
                radius: point.intensity * 1.5 
            }).addTo(map);
            circlesRef.current.push(circle);
        });
    }

  }, [userLocation, inspectionLocation, quietPlaces, noiseGrid, showHeatmap, selectedPlaceId, onCenterUser, onInspectLocation]);

  // --- 5. Route Polyline ---
  useEffect(() => {
      if (!mapInstanceRef.current || !window.L) return;
      const map = mapInstanceRef.current;

      if (routePolylineRef.current) {
          routePolylineRef.current.remove();
          routePolylineRef.current = null;
      }

      if (routePath && routePath.length > 0) {
          const latlngs = routePath.map(p => [p.lat, p.lng]);
          
          routePolylineRef.current = window.L.polyline(latlngs, {
              color: '#f97316', // Orange-500
              weight: 5,
              opacity: 0.9,
              lineCap: 'round',
              className: 'drop-shadow-md'
          }).addTo(map);
          
          if (latlngs.length > 2) {
              map.fitBounds(routePolylineRef.current.getBounds(), { padding: [40, 40] });
          }
      }
  }, [routePath]);


  const handleSetLocation = () => {
      if (contextMenu) {
          onUserLocationUpdate({ lat: contextMenu.lat, lng: contextMenu.lng });
          setContextMenu(null);
      }
  };

  const handleInspect = () => {
      if (contextMenu) {
          onInspectLocation({ lat: contextMenu.lat, lng: contextMenu.lng });
          setContextMenu(null);
      }
  };

  const handleRoute = () => {
      if (contextMenu) {
          onRouteToLocation({ lat: contextMenu.lat, lng: contextMenu.lng });
          setContextMenu(null);
      }
  };

  return (
    <div className={`w-full h-full relative overflow-hidden rounded-2xl border shadow-inner z-0 ${theme === 'dark' ? 'bg-[#1a1a1a] border-gray-700' : 'bg-slate-100 border-slate-300'}`}>
      {/* We inject a style block to toggle dark/light tiles */}
      <style>
        {`
          .map-tiles-target {
            ${theme === 'dark' 
              ? 'filter: invert(100%) hue-rotate(180deg) brightness(95%) contrast(90%);' 
              : 'filter: contrast(90%) brightness(95%) sepia(10%);'
            }
          }
        `}
      </style>
      
      <div id="map-container" ref={mapContainerRef} className="w-full h-full z-0" />
      
      {/* Custom Context Menu */}
      {contextMenu && (
        <div 
            className={`absolute border rounded-lg shadow-2xl py-1 z-[2000] min-w-[150px] transform -translate-y-1 backdrop-blur-md ${theme === 'dark' ? 'bg-gray-800 border-gray-600' : 'bg-white border-gray-200'}`}
            style={{ top: contextMenu.y, left: contextMenu.x }}
        >
            <button 
                onClick={handleSetLocation}
                className={`w-full text-left px-3 py-2 text-xs transition-colors flex items-center gap-2 border-b ${theme === 'dark' ? 'text-gray-200 hover:bg-emerald-600 hover:text-white border-gray-700' : 'text-gray-800 hover:bg-emerald-100 border-gray-200'}`}
            >
                <span className="w-2 h-2 bg-blue-500 rounded-full shadow-lg shadow-blue-500/50"></span>
                I am here
            </button>
            <button 
                onClick={handleRoute}
                className={`w-full text-left px-3 py-2 text-xs transition-colors flex items-center gap-2 border-b ${theme === 'dark' ? 'text-gray-200 hover:bg-emerald-600 hover:text-white border-gray-700' : 'text-gray-800 hover:bg-emerald-100 border-gray-200'}`}
            >
                <span className="w-2 h-2 bg-orange-500 rounded-full shadow-lg shadow-orange-500/50"></span>
                Route to here
            </button>
            <button 
                onClick={handleInspect}
                className={`w-full text-left px-3 py-2 text-xs transition-colors flex items-center gap-2 ${theme === 'dark' ? 'text-gray-200 hover:bg-emerald-600 hover:text-white' : 'text-gray-800 hover:bg-emerald-100'}`}
            >
                <span className="w-2 h-2 bg-yellow-500 rounded-full shadow-lg shadow-yellow-500/50"></span>
                What is here?
            </button>
        </div>
      )}

      {/* Legend Overlay */}
      <div className={`absolute top-4 right-4 backdrop-blur-md p-3 rounded-lg border text-xs flex flex-col gap-2 z-[1000] shadow-xl pointer-events-none ${theme === 'dark' ? 'bg-gray-900/90 border-gray-700 text-gray-300' : 'bg-slate-50/90 border-slate-200 text-slate-700'}`}>
        <div className={`font-bold uppercase tracking-wider text-[10px] mb-1 ${theme === 'dark' ? 'text-gray-400' : 'text-slate-500'}`}>Decibel Map</div>
        
        <div className="flex items-center gap-2">
            <span className="w-3 h-3 rounded-full bg-[#10b981]"></span> 
            <span>30-45 dB (Zen)</span>
        </div>
        <div className="flex items-center gap-2">
            <span className="w-3 h-3 rounded-full bg-[#84cc16]"></span> 
            <span>46-55 dB (Comfort)</span>
        </div>
        <div className="flex items-center gap-2">
            <span className="w-3 h-3 rounded-full bg-[#eab308]"></span> 
            <span>56-65 dB (Moderate)</span>
        </div>
        <div className="flex items-center gap-2">
            <span className="w-3 h-3 rounded-full bg-[#f97316]"></span> 
            <span>66-75 dB (High)</span>
        </div>
        <div className="flex items-center gap-2">
            <span className="w-3 h-3 rounded-full bg-[#ef4444]"></span> 
            <span>76+ dB (Danger)</span>
        </div>
      </div>
    </div>
  );
};