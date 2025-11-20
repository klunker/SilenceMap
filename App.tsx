import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Mic, MicOff, Navigation, Leaf, Volume2, Map as MapIcon, Info, Search, X, Loader2, LocateFixed, Filter, Sun, Moon, Bookmark, Route as RouteIcon, ArrowRight, CornerUpLeft, CornerUpRight, ArrowUp, ChevronRight, Trash2, Footprints, Bike } from 'lucide-react';
import { GeminiLiveService } from './services/geminiLive';
import { NoiseMeter } from './components/NoiseMeter';
import { MapVisualization } from './components/MapVisualization';
import { TransportMode, GeoLocation, Place, NoiseReading, RouteDetails, RouteStep, SavedRoute } from './types';

// Initial Mock Location (London-ish for demo purposes if lat/lng not provided)
const INITIAL_LOCATION = { lat: 51.505, lng: -0.09 };

const CACHE_KEY = 'silence_map_cache';
const CACHE_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours
const CACHE_RADIUS_DEG = 0.005; // Approx 500m radius to consider "same area" for cache
const NOISE_STORAGE_KEY = 'silence_map_last_db';

// --- Deterministic Generation Helper (fallback/utils) ---
const pseudoRandom = (x: number, y: number) => {
  const val = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return val - Math.floor(val);
};

// Helper for Navigation Icons
const ManeuverIcon = ({ type, modifier }: { type: string; modifier?: string }) => {
  if (type === 'turn') {
    if (modifier && modifier.includes('left')) return <CornerUpLeft className="w-6 h-6" />;
    if (modifier && modifier.includes('right')) return <CornerUpRight className="w-6 h-6" />;
  }
  return <ArrowUp className="w-6 h-6" />;
};

// Robust fetch with retry logic
async function fetchWithRetry(url: string, options?: RequestInit, retries = 2, backoff = 1000): Promise<Response> {
  try {
    const res = await fetch(url, options);
    if (!res.ok) {
        // Retry on server errors or rate limits
        if (res.status >= 500 || res.status === 429) {
            throw new Error(`HTTP ${res.status}`);
        }
    }
    return res;
  } catch (error) {
    if (retries > 0) {
      console.warn(`Fetch failed (${url}), retrying... (${retries} attempts left)`);
      await new Promise(resolve => setTimeout(resolve, backoff));
      return fetchWithRetry(url, options, retries - 1, backoff * 1.5);
    }
    throw error;
  }
}

const App: React.FC = () => {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [activeMode, setActiveMode] = useState<TransportMode>(TransportMode.WALKING);
  const [isLiveActive, setIsLiveActive] = useState(false);
  
  // Initialize noise level from local storage or default to 45
  const [currentDb, setCurrentDb] = useState(() => {
      const saved = localStorage.getItem(NOISE_STORAGE_KEY);
      return saved ? Number(saved) : 45;
  });

  const [liveVolume, setLiveVolume] = useState(0); 
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  
  const [userLocation, setUserLocation] = useState<GeoLocation>(INITIAL_LOCATION);
  const [inspectionLocation, setInspectionLocation] = useState<GeoLocation | null>(null); // Location user is inspecting via "What's here?"
  
  // The location that currently drives data fetching and map view center
  const activeLocation = inspectionLocation || userLocation;

  const [locationName, setLocationName] = useState<string>('Loading location...');
  const [isEditingLoc, setIsEditingLoc] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoadingPlaces, setIsLoadingPlaces] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  
  // Data
  const [places, setPlaces] = useState<Place[]>([]);
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [noiseGrid, setNoiseGrid] = useState<{ lat: number; lng: number; intensity: number }[]>([]);
  const [routePath, setRoutePath] = useState<GeoLocation[]>([]);
  const [routeDetails, setRouteDetails] = useState<RouteDetails | null>(null);
  const [routeDestinationName, setRouteDestinationName] = useState<string>('');
  const [currentDestination, setCurrentDestination] = useState<GeoLocation | null>(null); // Track current destination for recalculation
  const [isRouteSaved, setIsRouteSaved] = useState(false);
  const [showDirectionsModal, setShowDirectionsModal] = useState(false);
  
  // Saved Routes
  const [savedRoutes, setSavedRoutes] = useState<SavedRoute[]>([]);
  const [showSavedRoutesPanel, setShowSavedRoutesPanel] = useState(false);

  // Filtering and Viewport
  const [mapBounds, setMapBounds] = useState<{ north: number, south: number, east: number, west: number } | null>(null);
  const [listFilter, setListFilter] = useState('');
  const [showFilterInput, setShowFilterInput] = useState(false);

  const liveServiceRef = useRef<GeminiLiveService | null>(null);

  // Load saved routes
  useEffect(() => {
    const saved = localStorage.getItem('silence_map_routes');
    if (saved) {
      try {
        setSavedRoutes(JSON.parse(saved));
      } catch (e) {}
    }
  }, []);

  // Save currentDb to local storage whenever it changes (debounced)
  useEffect(() => {
    const handler = setTimeout(() => {
        localStorage.setItem(NOISE_STORAGE_KEY, currentDb.toString());
    }, 1000);
    return () => clearTimeout(handler);
  }, [currentDb]);

  // --- Geolocation Handler ---
  const handleDetectLocation = useCallback(() => {
    if (!navigator.geolocation) {
        alert("Geolocation is not supported by your browser");
        return;
    }
    
    setIsLocating(true);
    setLocationName("Locating you...");

    navigator.geolocation.getCurrentPosition(
        (position) => {
            const newLoc = {
                lat: position.coords.latitude,
                lng: position.coords.longitude
            };
            setUserLocation(newLoc);
            setInspectionLocation(null); // Reset inspection to focus on user
            setRoutePath([]); // Clear previous route
            setRouteDetails(null);
            setRouteDestinationName('');
            setCurrentDestination(null);
            setIsRouteSaved(false);
            setIsLocating(false);
        },
        (error) => {
            console.error("Error getting location", error);
            setLocationName("Location access denied");
            setIsLocating(false);
        },
        { timeout: 10000, enableHighAccuracy: false }
    );
  }, []);

  // Run geolocation once on mount
  useEffect(() => {
    handleDetectLocation();
  }, [handleDetectLocation]);

  // --- Cache Helpers ---
  const getCachedData = (lat: number, lng: number) => {
      try {
          const raw = localStorage.getItem(CACHE_KEY);
          if (!raw) return null;
          
          const cache = JSON.parse(raw);
          
          // Check Expiry
          if (Date.now() - cache.timestamp > CACHE_EXPIRY_MS) return null;
          
          // Check Proximity (Simple Manhattan distance approx is fine for this)
          if (Math.abs(cache.lat - lat) < CACHE_RADIUS_DEG && Math.abs(cache.lng - lng) < CACHE_RADIUS_DEG) {
              return cache;
          }
          return null;
      } catch (e) {
          console.error("Cache read error", e);
          return null;
      }
  };

  const saveToCache = (lat: number, lng: number, places: Place[], noiseGrid: any[]) => {
      try {
          const data = {
              timestamp: Date.now(),
              lat,
              lng,
              places,
              noiseGrid
          };
          localStorage.setItem(CACHE_KEY, JSON.stringify(data));
      } catch (e) {
          console.error("Cache write error", e);
      }
  };

  // --- Reactive Data Update ---
  useEffect(() => {
    let isMounted = true;

    // Fetch Real Places from OpenStreetMap (Overpass API)
    const fetchRealPlaces = async () => {
        setIsLoadingPlaces(true);
        
        // 1. Check Cache
        const cached = getCachedData(activeLocation.lat, activeLocation.lng);
        if (cached) {
            if (isMounted) {
                console.log("Loaded from cache");
                setPlaces(cached.places);
                setNoiseGrid(cached.noiseGrid);
                setIsLoadingPlaces(false);
            }
            return;
        }

        if (isMounted) {
            setPlaces([]); 
            setNoiseGrid([]); 
        }

        try {
            // Radius: 1000m
            // Added school|university|college to amenity queries
            const query = `
                [out:json][timeout:25];
                (
                  node["leisure"~"park|garden|playground|sports_centre|pitch"](around:1000, ${activeLocation.lat}, ${activeLocation.lng});
                  way["leisure"~"park|garden|playground|sports_centre|pitch"](around:1000, ${activeLocation.lat}, ${activeLocation.lng});
                  
                  node["amenity"~"library|cafe|place_of_worship|school|university|college"](around:1000, ${activeLocation.lat}, ${activeLocation.lng});
                  way["amenity"~"library|cafe|place_of_worship|school|university|college"](around:1000, ${activeLocation.lat}, ${activeLocation.lng});
                  
                  node["landuse"~"industrial|retail|construction"](around:1000, ${activeLocation.lat}, ${activeLocation.lng});
                  way["landuse"~"industrial|retail|construction"](around:1000, ${activeLocation.lat}, ${activeLocation.lng});
                );
                out center;
            `;
            
            // Using form-urlencoded body for better compatibility with Overpass API
            const response = await fetchWithRetry('https://overpass-api.de/api/interpreter', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                body: 'data=' + encodeURIComponent(query)
            });
            
            if (!response.ok) {
                throw new Error(`Overpass API Error: ${response.status} ${response.statusText}`);
            }

            const text = await response.text();
            let data;
            try {
                data = JSON.parse(text);
            } catch (e) {
                 console.error("JSON Parse Error. Response text:", text.substring(0, 100));
                 throw new Error("Received invalid JSON from Overpass API");
            }

            if (!isMounted) return;

            const newPlaces: Place[] = [];
            const newNoiseGrid: { lat: number; lng: number; intensity: number }[] = [];

            if (data.elements) {
                data.elements.forEach((el: any) => {
                    const lat = el.lat || el.center?.lat;
                    const lng = el.lon || el.center?.lon;
                    if (!lat || !lng) return;

                    const tags = el.tags || {};
                    
                    // Determine type and base noise level
                    let type = 'street';
                    let noiseBase = 50;
                    let rating = 3.0;

                    if (tags.leisure === 'park' || tags.leisure === 'garden') {
                        type = 'park';
                        noiseBase = 35; // Quiet
                        rating = 4.8;
                    } else if (tags.amenity === 'library' || tags.amenity === 'place_of_worship') {
                        type = 'library';
                        noiseBase = 30; // Very Quiet
                        rating = 5.0;
                    } else if (tags.amenity === 'cafe') {
                        type = 'cafe';
                        noiseBase = 55; // Moderate
                        rating = 4.0;
                    } else if (tags.leisure === 'playground' || tags.leisure === 'sports_centre' || tags.leisure === 'pitch') {
                        type = 'playground';
                        noiseBase = 65; // Noisy kids/sports
                        rating = 3.5;
                    } else if (tags.landuse === 'retail' || tags.shop) {
                        type = 'retail';
                        noiseBase = 70; // Busy
                        rating = 2.5;
                    } else if (tags.landuse === 'industrial' || tags.landuse === 'construction') {
                        type = 'industrial';
                        noiseBase = 85; // Loud
                        rating = 1.0;
                    } else if (tags.amenity === 'school' || tags.amenity === 'university' || tags.amenity === 'college') {
                        type = 'school';
                        noiseBase = 55; // Moderate
                        rating = 3.8;
                    }

                    // Add some variation
                    const actualDb = Math.round(noiseBase + (pseudoRandom(lat, lng) * 10 - 5));
                    
                    // Create Place
                    if (tags.name) {
                        newPlaces.push({
                            id: el.id.toString(),
                            name: tags.name,
                            type: type as any,
                            rating: rating,
                            avgDb: actualDb,
                            location: { lat, lng },
                            description: tags.description || `${type} • ${actualDb}dB average`
                        });
                    }

                    // Add to noise grid (visual only)
                    newNoiseGrid.push({
                        lat,
                        lng,
                        intensity: actualDb
                    });
                });
            }

            setPlaces(newPlaces);
            setNoiseGrid(newNoiseGrid);
            
            // Save to cache
            saveToCache(activeLocation.lat, activeLocation.lng, newPlaces, newNoiseGrid);

        } catch (err) {
            console.error("Failed to fetch places", err);
            // Don't clear everything on error, maybe user is offline
        } finally {
            if (isMounted) setIsLoadingPlaces(false);
        }
    };

    // Reverse Geocoding (Get City Name)
    const fetchLocationName = async () => {
        try {
            const res = await fetchWithRetry(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${activeLocation.lat}&lon=${activeLocation.lng}`, {
                headers: { 'Accept-Language': 'en' }
            });
            if (!res.ok) throw new Error("Nominatim error");
            const data = await res.json();
            const addr = data.address;
            const name = addr.suburb || addr.neighbourhood || addr.city || addr.town || addr.village || "Unknown Location";
            if (isMounted) setLocationName(name);
        } catch (e) {
            console.warn("Failed to fetch location name", e);
            if (isMounted) setLocationName("Unknown Location");
        }
    };

    fetchRealPlaces();
    fetchLocationName();

    return () => { isMounted = false; };
  }, [activeLocation]); // Rerun when active location changes

  // --- Derive Visible Places ---
  const visiblePlaces = useMemo(() => {
      return places.filter(place => {
          // REMOVED MAP BOUNDS FILTER TO SHOW ALL CACHED POINTS
          
          // 2. Text search filter
          if (listFilter) {
              const term = listFilter.toLowerCase();
              return place.name.toLowerCase().includes(term) || place.type.includes(term);
          }
          return true;
      });
  }, [places, listFilter]);

  // --- Manual Location Search ---
  const handleLocationSearch = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!searchQuery.trim()) return;
      
      try {
          const res = await fetchWithRetry(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(searchQuery)}`, {
             headers: { 'Accept-Language': 'en' }
          });
          const data = await res.json();
          if (data && data.length > 0) {
              const newLoc = { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) };
              setUserLocation(newLoc);
              setInspectionLocation(null);
              setRoutePath([]);
              setRouteDetails(null);
              setRouteDestinationName('');
              setCurrentDestination(null);
              setIsRouteSaved(false);
              setSearchQuery('');
              setIsEditingLoc(false);
          } else {
              alert("Location not found");
          }
      } catch (e) {
          alert("Error searching location");
      }
  };

  // --- Route Calculation using OSRM ---
  const handleCalculateRoute = async (destination: GeoLocation) => {
      if (!userLocation) return;
      const start = `${userLocation.lng},${userLocation.lat}`;
      const end = `${destination.lng},${destination.lat}`;
      
      setCurrentDestination(destination); // Track for recalculation on mode switch

      // 1. Fetch Route
      try {
          // FIX: Use 'cycling' and 'walking' which are the correct OSRM public API profiles
          const profile = activeMode === TransportMode.BICYCLING ? 'cycling' : 'walking';
          
          const url = `https://router.project-osrm.org/route/v1/${profile}/${start};${end}?overview=full&geometries=geojson&steps=true`;
          const res = await fetchWithRetry(url);
          const data = await res.json();
          
          if (data.code === 'Ok' && data.routes && data.routes.length > 0) {
              const route = data.routes[0];
              const coords = route.geometry.coordinates; 
              const path = coords.map((c: number[]) => ({ lat: c[1], lng: c[0] }));
              
              // --- DURATION CORRECTION LOGIC ---
              // The OSRM demo server often returns driving speeds even for walking profiles.
              // We must validate the implied speed and correct it if it's unrealistic.
              let duration = route.duration; // seconds
              const distance = route.distance; // meters
              
              const impliedSpeedMps = distance / duration; // meters per second
              const impliedSpeedKph = impliedSpeedMps * 3.6;
              
              let durationScaleFactor = 1.0;

              if (activeMode === TransportMode.WALKING) {
                  // Average walking speed ~4.8 km/h (~1.33 m/s)
                  // If implied speed is > 7 km/h, it's likely driving/unrealistic for walking
                  if (impliedSpeedKph > 7) {
                      const realisticSpeed = 1.35; // ~4.86 km/h
                      const correctedDuration = distance / realisticSpeed;
                      durationScaleFactor = correctedDuration / duration;
                      duration = correctedDuration;
                  }
              } else if (activeMode === TransportMode.BICYCLING) {
                  // Average cycling speed ~15-20 km/h (~4-5.5 m/s)
                  // If implied speed is > 30 km/h, it's likely driving
                  if (impliedSpeedKph > 30) {
                      const realisticSpeed = 4.5; // ~16.2 km/h
                      const correctedDuration = distance / realisticSpeed;
                      durationScaleFactor = correctedDuration / duration;
                      duration = correctedDuration;
                  }
              }

              // Parse Route Details with corrected durations
              const details: RouteDetails = {
                  distance: route.distance,
                  duration: duration,
                  steps: route.legs[0].steps.map((s: any) => ({
                      maneuver: s.maneuver,
                      name: s.name || (s.maneuver.type === 'arrive' ? 'Destination' : 'Continue'), // Better fallback
                      distance: s.distance,
                      duration: s.duration * durationScaleFactor, // Scale step duration too
                      instruction: s.maneuver.type 
                  }))
              };

              setRoutePath(path);
              setRouteDetails(details);
              setIsRouteSaved(false); // Reset saved state for new route

              // 2. Fetch Destination Name (Reverse Geocode) - only if we don't have it or it's new
              try {
                const geoRes = await fetchWithRetry(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${destination.lat}&lon=${destination.lng}`, {
                    headers: { 'Accept-Language': 'en' }
                });
                
                if (geoRes.ok) {
                    const geoData = await geoRes.json();
                    const addr = geoData.address;
                    
                    // Build concise name (Priority: Amenity > Road > Area)
                    let parts: string[] = [];
                    
                    // Specific place name
                    const placeName = addr.amenity || addr.shop || addr.leisure || addr.tourism || addr.historic || addr.building || addr.office;
                    if (placeName) parts.push(placeName);
                    
                    // Street Address
                    if (addr.road) {
                        parts.push(addr.house_number ? `${addr.house_number} ${addr.road}` : addr.road);
                    } else if (addr.pedestrian) {
                         parts.push(addr.pedestrian);
                    }
                    
                    // Fallback to Area if no specific address
                    if (parts.length === 0) {
                        if (addr.suburb) parts.push(addr.suburb);
                        if (addr.city_district) parts.push(addr.city_district);
                        if (addr.town) parts.push(addr.town);
                    }

                    // Fallback default
                    if (parts.length === 0) parts.push("Selected Location");

                    let finalName = parts.join(', ');
                    
                    // Truncate to 5-8 words max
                    const words = finalName.split(' ');
                    if (words.length > 8) {
                        finalName = words.slice(0, 8).join(' ');
                    }
                    
                    setRouteDestinationName(finalName);
                } else {
                    setRouteDestinationName("Dropped Pin");
                }
              } catch (geoErr) {
                  console.warn("Failed to resolve route destination name", geoErr);
                  setRouteDestinationName("Dropped Pin");
              }

          } else {
              alert("Could not find a route to this location.");
          }
      } catch (e) {
          console.error("Routing error", e);
          alert("Failed to calculate route. Network might be busy.");
      }
  };

  // Auto-recalculate route when mode changes
  useEffect(() => {
      if (currentDestination && routePath.length > 0) {
          handleCalculateRoute(currentDestination);
      }
  }, [activeMode]);

  const handleSaveRoute = () => {
      if (!routeDetails || routePath.length === 0) return;

      // Prevent duplicates: check for same start and end coords
      const startKey = `${userLocation.lat.toFixed(4)},${userLocation.lng.toFixed(4)}`;
      const endLoc = routePath[routePath.length - 1];
      const endKey = `${endLoc.lat.toFixed(4)},${endLoc.lng.toFixed(4)}`;
      
      const isDuplicate = savedRoutes.some(r => {
          const rStart = `${r.start.lat.toFixed(4)},${r.start.lng.toFixed(4)}`;
          const rEnd = `${r.end.lat.toFixed(4)},${r.end.lng.toFixed(4)}`;
          return rStart === startKey && rEnd === endKey;
      });

      if (isDuplicate) {
          alert("This route is already in your saved paths.");
          setIsRouteSaved(true); // Mark as saved since it exists
          return;
      }

      // Use the fetched intelligent name, or fallback to generic
      const routeName = routeDestinationName || `Route to ${locationName}`;

      const newRoute: SavedRoute = {
          id: Date.now().toString(),
          name: routeName,
          timestamp: Date.now(),
          start: userLocation,
          end: routePath[routePath.length - 1],
          path: routePath,
          details: routeDetails
      };
      const updated = [...savedRoutes, newRoute];
      setSavedRoutes(updated);
      localStorage.setItem('silence_map_routes', JSON.stringify(updated));
      setIsRouteSaved(true); // Update state to hide button
      alert("Route saved!");
  };

  const handleDeleteRoute = (e: React.MouseEvent, routeId: string) => {
      e.stopPropagation(); // Prevent triggering route load
      const updated = savedRoutes.filter(r => r.id !== routeId);
      setSavedRoutes(updated);
      localStorage.setItem('silence_map_routes', JSON.stringify(updated));
  };

  const handleLoadRoute = (route: SavedRoute) => {
      setUserLocation(route.start);
      setRoutePath(route.path);
      setRouteDetails(route.details);
      setRouteDestinationName(route.name); // Use saved name
      setCurrentDestination(route.end); // Set destination so we can recalc if needed
      setIsRouteSaved(true); // It's a saved route
      setShowSavedRoutesPanel(false);
  };

  const handleCancelRoute = () => {
      setRoutePath([]);
      setRouteDetails(null);
      setRouteDestinationName('');
      setCurrentDestination(null);
      setIsRouteSaved(false);
      setShowDirectionsModal(false);
  };

  // --- Live API Handling ---
  const toggleLive = async () => {
    if (isLiveActive) {
        await liveServiceRef.current?.disconnect();
        setIsLiveActive(false);
        setStatus('idle');
        return;
    }

    setStatus('connecting');
    const service = new GeminiLiveService();
    liveServiceRef.current = service;

    await service.connect({
        onAudioData: (blob) => { },
        onVolumeChange: (vol) => {
            const db = Math.min(100, Math.max(30, 30 + vol / 2));
            setLiveVolume(vol); 
            setCurrentDb(db);
        },
        onStatusChange: (s) => {
            if (s === 'disconnected') {
                setStatus('idle');
            } else {
                setStatus(s);
            }
            if (s === 'connected') setIsLiveActive(true);
            if (s === 'disconnected' || s === 'error') setIsLiveActive(false);
        },
        onToolCall: async (name, args) => {
            if (name === 'measureCurrentNoiseLevel') {
                return { dbLevel: Math.round(currentDb), status: 'success' };
            }
            if (name === 'findZenRoute') {
                 return { routeFound: true, message: "I've calculated a quiet route." };
            }
            if (name === 'getQuietPlacesNearby') {
                const sorted = [...visiblePlaces].sort((a, b) => a.avgDb - b.avgDb).slice(0, 3);
                return { places: sorted };
            }
            return { error: "Unknown tool" };
        }
    });
  };

  // --- Handlers ---
  const handleUserLocationUpdate = (loc: GeoLocation) => {
      setUserLocation(loc);
      setInspectionLocation(null); 
      setRoutePath([]);
      setRouteDetails(null);
      setRouteDestinationName('');
      setCurrentDestination(null);
      setIsRouteSaved(false);
  };

  const handleInspectLocation = (loc: GeoLocation) => {
      setInspectionLocation(loc);
      // Find if a place matches this location exactly to highlight it
      const matchedPlace = places.find(p => 
        Math.abs(p.location.lat - loc.lat) < 0.0001 && 
        Math.abs(p.location.lng - loc.lng) < 0.0001
      );
      if (matchedPlace) {
        setSelectedPlaceId(matchedPlace.id);
      } else {
        setSelectedPlaceId(null);
      }
  };
  
  const handleRouteToLocation = (loc: GeoLocation) => {
      handleCalculateRoute(loc);
  };

  const handleCenterUser = () => {
      setInspectionLocation(null);
  };

  const formatDuration = (seconds: number) => {
      const min = Math.round(seconds / 60);
      if (min < 60) return `${min} min`;
      const hr = Math.floor(min / 60);
      const remMin = min % 60;
      return `${hr}h ${remMin}m`;
  };
  
  const formatStepDuration = (seconds: number) => {
      if (seconds < 60) return `${Math.round(seconds)} sec`;
      return `${Math.round(seconds / 60)} min`;
  };

  // Dynamic Theme Classes (Updated for softer light theme)
  const panelClass = theme === 'dark' 
    ? 'bg-gray-900/90 border-gray-700 text-gray-200' 
    : 'bg-[#f5f5f4]/95 border-stone-300 text-stone-800'; // Stone-50
  
  const inputClass = theme === 'dark' 
    ? 'bg-gray-800 text-white border-gray-600' 
    : 'bg-white text-stone-900 border-stone-300';
    
  const itemHoverClass = theme === 'dark' 
    ? 'hover:bg-gray-700/80' 
    : 'hover:bg-stone-200/50';

  const headerClass = theme === 'dark'
    ? 'bg-gray-900 border-gray-800 text-gray-100'
    : 'bg-stone-100 border-stone-300 text-stone-800'; // Stone-100

  return (
    <div className={`flex flex-col h-screen overflow-hidden font-sans ${theme === 'dark' ? 'bg-gray-950 text-white' : 'bg-stone-100 text-stone-900'}`}>
      
      {/* Header */}
      <header className={`flex-none px-6 py-3 border-b flex items-center justify-between z-10 shadow-sm ${headerClass}`}>
        <div className="flex items-center gap-6">
            <div className="flex items-center gap-3">
            <div className="bg-emerald-500/10 p-2 rounded-full">
                <Leaf className="w-6 h-6 text-emerald-500" />
            </div>
            <div>
                <h1 className="text-xl font-bold tracking-tight bg-gradient-to-r from-emerald-500 to-teal-400 bg-clip-text text-transparent">SilenceMap</h1>
                <p className={`text-xs ${theme === 'dark' ? 'text-gray-500' : 'text-stone-500'}`}>Urban Sound Ecology</p>
            </div>
            </div>

            {/* Mode Selector */}
            <div className={`flex rounded-lg p-1 gap-1 ${theme === 'dark' ? 'bg-gray-800' : 'bg-stone-200/50'}`}>
            <button 
                onClick={() => setActiveMode(TransportMode.WALKING)}
                title="Walking Mode"
                className={`p-1.5 rounded-md transition-all ${activeMode === TransportMode.WALKING ? (theme === 'dark' ? 'bg-gray-700 text-emerald-400' : 'bg-white text-emerald-600 shadow-sm') : 'text-gray-400'}`}
            >
                <Footprints className="w-4 h-4" />
            </button>
            <button 
                onClick={() => setActiveMode(TransportMode.BICYCLING)}
                title="Bicycling Mode"
                className={`p-1.5 rounded-md transition-all ${activeMode === TransportMode.BICYCLING ? (theme === 'dark' ? 'bg-gray-700 text-emerald-400' : 'bg-white text-emerald-600 shadow-sm') : 'text-gray-400'}`}
            >
                <Bike className="w-4 h-4" />
            </button>
            </div>
        </div>

        <div className="flex items-center gap-3">
             {/* Saved Routes Button (Moved to Header) */}
            <div className="relative z-50">
                <button 
                    onClick={() => setShowSavedRoutesPanel(!showSavedRoutesPanel)}
                    className={`rounded-lg p-2 flex items-center gap-2 font-medium text-sm transition-colors ${theme === 'dark' ? 'hover:bg-gray-800' : 'hover:bg-stone-200'} ${showSavedRoutesPanel ? 'text-emerald-500' : ''}`}
                >
                    <Bookmark className={`w-5 h-5 ${showSavedRoutesPanel ? 'fill-current' : ''}`} />
                    <span className="hidden md:inline">Routes</span>
                </button>

                {/* Routes Dropdown */}
                {showSavedRoutesPanel && (
                    <div className={`absolute top-full right-0 mt-2 w-72 rounded-xl border shadow-2xl overflow-hidden z-[100] ${panelClass}`}>
                        <div className={`p-3 border-b font-semibold text-xs uppercase opacity-70 flex justify-between items-center ${theme === 'dark' ? 'border-gray-700' : 'border-stone-300'}`}>
                            <span>Saved Paths</span>
                            <span className="bg-emerald-500/10 text-emerald-500 px-1.5 py-0.5 rounded text-[10px]">{savedRoutes.length}</span>
                        </div>
                        <div className="max-h-64 overflow-y-auto custom-scrollbar">
                             {savedRoutes.length === 0 && (
                                 <div className="p-6 text-center text-xs opacity-50">No saved routes yet.<br/>Plan a route to save it here.</div>
                             )}
                             {savedRoutes.map(route => (
                                 <div 
                                    key={route.id} 
                                    onClick={() => handleLoadRoute(route)}
                                    className={`p-3 border-b cursor-pointer group transition-colors flex justify-between items-center ${theme === 'dark' ? 'border-gray-700' : 'border-stone-200'} ${itemHoverClass}`}
                                 >
                                     <div className="overflow-hidden">
                                         <div className="font-medium text-sm truncate group-hover:text-emerald-500">{route.name}</div>
                                         <div className="flex items-center gap-2 mt-1 text-xs opacity-60">
                                             <span>{formatDuration(route.details.duration)}</span>
                                             <span>•</span>
                                             <span>{(route.details.distance / 1000).toFixed(2)} km</span>
                                         </div>
                                     </div>
                                     <button 
                                        onClick={(e) => handleDeleteRoute(e, route.id)}
                                        className={`p-2 rounded-full opacity-0 group-hover:opacity-100 transition-all hover:bg-red-500/20 hover:text-red-500 ${theme === 'dark' ? 'text-gray-400' : 'text-stone-400'}`}
                                        title="Delete Route"
                                     >
                                         <Trash2 className="w-4 h-4" />
                                     </button>
                                 </div>
                             ))}
                        </div>
                    </div>
                )}
            </div>
            
            {/* Theme Toggle (Moved to Header) */}
            <div className={`rounded-full p-1 flex ${theme === 'dark' ? 'bg-gray-800' : 'bg-stone-200'}`}>
                <button onClick={() => setTheme('light')} className={`p-1.5 rounded-full transition-all ${theme === 'light' ? 'bg-white text-yellow-600 shadow-sm' : 'text-gray-400'}`}>
                    <Sun className="w-4 h-4" />
                </button>
                <button onClick={() => setTheme('dark')} className={`p-1.5 rounded-full transition-all ${theme === 'dark' ? 'bg-gray-700 text-blue-400 shadow-sm' : 'text-gray-400'}`}>
                    <Moon className="w-4 h-4" />
                </button>
            </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 flex relative overflow-hidden">
        
        {/* --- LEFT SIDEBAR (Overlay) --- */}
        <div className="absolute top-4 left-4 z-20 w-80 flex flex-col gap-4 pointer-events-none">
            {/* Location Search Card */}
            <div className={`backdrop-blur-md border rounded-xl p-4 shadow-xl pointer-events-auto ${panelClass}`}>
                <div className="flex items-center justify-between mb-2">
                    <span className="text-xs uppercase font-bold tracking-wider opacity-60">Current Zone</span>
                    {isLocating ? <Loader2 className="w-3 h-3 animate-spin text-emerald-400"/> : 
                     <button onClick={handleDetectLocation} className="text-emerald-400 hover:text-emerald-300 transition-colors" title="Locate Me">
                        <LocateFixed className="w-4 h-4" />
                     </button>
                    }
                </div>
                
                {isEditingLoc ? (
                    <form onSubmit={handleLocationSearch} className="flex gap-2">
                        <input 
                            type="text" 
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="City or Place..."
                            className={`w-full text-sm px-3 py-2 rounded-lg border focus:border-emerald-500 outline-none ${inputClass}`}
                            autoFocus
                        />
                        <button type="button" onClick={() => setIsEditingLoc(false)} className="p-2 opacity-60 hover:opacity-100">
                            <X className="w-4 h-4" />
                        </button>
                    </form>
                ) : (
                    <div className="flex items-center justify-between group cursor-pointer" onClick={() => setIsEditingLoc(true)}>
                        <div className="flex items-center gap-2">
                            <MapIcon className="w-4 h-4 opacity-60" />
                            <span className="font-medium truncate max-w-[180px]">{locationName}</span>
                        </div>
                        <Search className="w-3 h-3 opacity-60 group-hover:text-emerald-400 transition-colors" />
                    </div>
                )}
            </div>

            {/* Noise Meter Card */}
            <div className="pointer-events-auto">
                <NoiseMeter active={isLiveActive} dbLevel={currentDb} />
            </div>

             {/* Nearby Quiet Places List */}
             <div className={`backdrop-blur-md border rounded-xl overflow-hidden shadow-xl max-h-[40vh] flex flex-col pointer-events-auto ${panelClass}`}>
                <div className={`px-4 py-3 border-b ${theme === 'dark' ? 'border-gray-800 bg-gray-800/50' : 'border-stone-300 bg-stone-200/50'}`}>
                     <div className="flex justify-between items-center mb-2">
                        <h3 className="font-semibold text-sm flex items-center gap-2">
                            Nearby Places
                            {isLoadingPlaces && <Loader2 className="w-3 h-3 animate-spin text-emerald-500"/>}
                        </h3>
                        <div className="flex items-center gap-2">
                             <button onClick={() => setShowFilterInput(!showFilterInput)} className={`text-xs ${showFilterInput ? 'text-emerald-400' : 'opacity-60'}`}>
                                <Filter className="w-3 h-3" />
                             </button>
                             <span className="text-xs opacity-60">{visiblePlaces.length} found</span>
                        </div>
                     </div>
                     
                     {/* List Filter Input */}
                     {showFilterInput && (
                        <div className="relative">
                            <input 
                                type="text"
                                value={listFilter}
                                onChange={(e) => setListFilter(e.target.value)}
                                placeholder="Filter list..."
                                className={`w-full text-xs px-2 py-1.5 rounded border focus:border-emerald-500 outline-none ${inputClass}`}
                                autoFocus
                            />
                            {listFilter && (
                                <button 
                                    onClick={() => setListFilter('')}
                                    className="absolute right-2 top-1.5 opacity-50 hover:opacity-100"
                                >
                                    <X className="w-3 h-3" />
                                </button>
                            )}
                        </div>
                     )}
                </div>

                <div className="overflow-y-auto p-2 space-y-2 custom-scrollbar">
                    {visiblePlaces.length === 0 && !isLoadingPlaces && (
                        <div className="text-center py-8 opacity-50 text-xs">
                            No places found in this view.<br/>Try zooming out or moving the map.
                        </div>
                    )}
                    {visiblePlaces.map(place => (
                        <div key={place.id} 
                             onClick={() => {
                                 handleInspectLocation(place.location);
                                 setSelectedPlaceId(place.id);
                             }}
                             className={`p-3 rounded-lg transition-all cursor-pointer border group ${itemHoverClass} ${selectedPlaceId === place.id ? 'border-emerald-500 bg-emerald-500/10' : 'border-transparent'}`}>
                            <div className="flex justify-between items-start mb-1">
                                <h4 className={`font-medium text-sm transition-colors ${selectedPlaceId === place.id ? 'text-emerald-500' : ''} group-hover:text-emerald-500`}>{place.name}</h4>
                                <div className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                    place.avgDb < 45 ? 'bg-emerald-500/20 text-emerald-600' : 
                                    place.avgDb < 65 ? 'bg-yellow-500/20 text-yellow-600' : 
                                    'bg-red-500/20 text-red-600'
                                }`}>
                                    {place.avgDb} dB
                                </div>
                            </div>
                            <div className="flex items-center justify-between text-xs opacity-60">
                                <span className="capitalize">{place.type}</span>
                                <div className="flex items-center gap-1">
                                    <span className="text-yellow-500">★</span> {place.rating}
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            </div>
        </div>

        {/* --- BOTTOM RIGHT PANEL (Navigation) --- */}
        {routeDetails && (
            <div className={`absolute bottom-8 right-4 z-20 w-72 rounded-xl border shadow-2xl overflow-hidden animate-in slide-in-from-bottom-4 ${panelClass}`}>
                {/* Header / Summary */}
                <div className="p-4 border-b border-gray-700/30 bg-emerald-500/10">
                    <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-bold text-emerald-500 uppercase tracking-wider flex items-center gap-1">
                            {activeMode === TransportMode.WALKING ? <Footprints className="w-3 h-3" /> : <Bike className="w-3 h-3" />} Zen Navigation
                        </span>
                        <div className="flex gap-2">
                            <button onClick={handleCancelRoute} className={`text-xs px-2 py-1 rounded transition-colors border ${theme === 'dark' ? 'border-gray-600 hover:bg-gray-700' : 'border-stone-300 hover:bg-stone-200'}`}>
                                Cancel
                            </button>
                            {!isRouteSaved && (
                                <button onClick={handleSaveRoute} className="text-xs bg-emerald-500 hover:bg-emerald-600 text-white px-2 py-1 rounded transition-colors">
                                    Save
                                </button>
                            )}
                        </div>
                    </div>
                    <div className="flex items-baseline gap-1">
                        <span className="text-2xl font-bold">{formatDuration(routeDetails.duration)}</span>
                        <span className="text-sm opacity-70">({(routeDetails.distance / 1000).toFixed(1)} km)</span>
                    </div>
                </div>
                
                {/* Next Step */}
                {routeDetails.steps.length > 0 && (
                    <div className="p-4 flex items-start gap-3">
                         <div className={`p-2 rounded-lg shrink-0 ${theme === 'dark' ? 'bg-gray-800 text-white' : 'bg-stone-200 text-stone-800'}`}>
                            <ManeuverIcon type={routeDetails.steps[0].maneuver.type} modifier={routeDetails.steps[0].maneuver.modifier} />
                         </div>
                         <div>
                             <div className="text-xs opacity-50 uppercase font-bold mb-1">Next Turn</div>
                             <div className="font-medium leading-tight mb-1">
                                 {routeDetails.steps[0].name || "Continue"}
                             </div>
                             <div className="text-sm opacity-70">
                                 in {routeDetails.steps[0].distance} meters
                             </div>
                         </div>
                    </div>
                )}
                
                {/* View Full Directions Trigger */}
                <div 
                    onClick={() => setShowDirectionsModal(true)}
                    className={`p-2 text-center text-xs opacity-50 cursor-pointer transition-all hover:opacity-100 ${theme === 'dark' ? 'hover:bg-gray-800' : 'hover:bg-stone-200'}`}
                >
                    View full directions
                </div>
            </div>
        )}

        {/* --- FULL DIRECTIONS MODAL --- */}
        {showDirectionsModal && routeDetails && (
            <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                <div className={`w-full max-w-md max-h-[80vh] rounded-2xl border shadow-2xl flex flex-col ${panelClass}`}>
                    <div className={`p-4 border-b flex items-center justify-between ${theme === 'dark' ? 'border-gray-700' : 'border-stone-300'}`}>
                        <h3 className="font-bold flex items-center gap-2">
                            {activeMode === TransportMode.WALKING ? <Footprints className="w-4 h-4 text-emerald-500" /> : <Bike className="w-4 h-4 text-emerald-500" />}
                            Route Directions
                        </h3>
                        <button onClick={() => setShowDirectionsModal(false)} className="opacity-60 hover:opacity-100 p-1">
                            <X className="w-5 h-5" />
                        </button>
                    </div>
                    
                    <div className="flex-1 overflow-y-auto custom-scrollbar p-2">
                        {routeDetails.steps.map((step, idx) => (
                            <div key={idx} className={`flex gap-4 p-4 rounded-lg border mb-2 last:mb-0 ${theme === 'dark' ? 'border-gray-800 hover:bg-gray-800/50' : 'border-stone-300 hover:bg-stone-200/50'}`}>
                                <div className={`mt-1 shrink-0 ${step.maneuver.type === 'arrive' ? 'text-emerald-500' : 'opacity-70'}`}>
                                     <ManeuverIcon type={step.maneuver.type} modifier={step.maneuver.modifier} />
                                </div>
                                <div className="flex-1">
                                    <div className="font-medium text-sm mb-1">
                                        {step.name || (step.maneuver.type === 'arrive' ? 'Arrive at destination' : 'Continue')}
                                    </div>
                                    <div className="text-xs opacity-60">
                                        {step.distance} meters • {formatStepDuration(step.duration)}
                                    </div>
                                </div>
                                <div className="text-xs opacity-40 font-mono mt-1">
                                    #{idx + 1}
                                </div>
                            </div>
                        ))}
                    </div>

                    <div className={`p-4 border-t text-center ${theme === 'dark' ? 'border-gray-700 bg-gray-900' : 'border-stone-300 bg-stone-100'}`}>
                         <button 
                            onClick={() => setShowDirectionsModal(false)}
                            className="w-full py-2 bg-emerald-500 hover:bg-emerald-600 text-white rounded-lg text-sm font-medium transition-colors"
                        >
                            Close
                         </button>
                    </div>
                </div>
            </div>
        )}

        {/* Map Layer */}
        <div className={`flex-1 relative z-0 ${theme === 'dark' ? 'bg-gray-900' : 'bg-stone-100'}`}>
           <MapVisualization 
              userLocation={userLocation}
              inspectionLocation={inspectionLocation}
              selectedPlaceId={selectedPlaceId}
              quietPlaces={visiblePlaces} 
              noiseGrid={noiseGrid}
              showHeatmap={true}
              routePath={routePath}
              theme={theme}
              onUserLocationUpdate={handleUserLocationUpdate}
              onInspectLocation={handleInspectLocation}
              onRouteToLocation={handleRouteToLocation}
              onCenterUser={handleCenterUser}
              onBoundsChange={setMapBounds}
           />
        </div>

        {/* Floating Action Button (Mic) - Bottom Left */}
        <div className="absolute bottom-8 left-8 z-30">
            <button 
                onClick={toggleLive}
                disabled={status === 'connecting'}
                className={`relative w-16 h-16 rounded-full flex items-center justify-center transition-all duration-500 ${
                    isLiveActive 
                        ? 'bg-gradient-to-r from-pink-500 via-red-500 to-yellow-500 scale-110 shadow-[0_0_40px_rgba(239,68,68,0.6)] animate-pulse-fast' 
                        : 'bg-gradient-to-br from-emerald-400 to-cyan-600 shadow-[0_0_20px_rgba(16,185,129,0.4)] hover:scale-105'
                }`}
            >
                {status === 'connecting' ? (
                    <Loader2 className="w-8 h-8 text-white animate-spin" />
                ) : isLiveActive ? (
                    <>
                         {/* Animated Ring */}
                        <span className="absolute -inset-1 rounded-full border-2 border-white/30 animate-[spin_3s_linear_infinite]"></span>
                        <MicOff className="w-7 h-7 text-white relative z-10 drop-shadow-md" />
                    </>
                ) : (
                    <Mic className="w-7 h-7 text-white drop-shadow-md" />
                )}
            </button>
        </div>

      </main>
    </div>
  );
};

export default App;