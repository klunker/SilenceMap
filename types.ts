export enum TransportMode {
  WALKING = 'WALKING',
  BICYCLING = 'BICYCLING'
}

export interface GeoLocation {
  lat: number;
  lng: number;
}

export interface NoiseReading {
  id: string;
  location: GeoLocation;
  dbLevel: number; // Decibels
  timestamp: number;
  source: 'user' | 'sensor';
}

export interface Place {
  id: string;
  name: string;
  type: 'park' | 'cafe' | 'library' | 'street' | 'garden' | 'worship' | 'playground' | 'sports' | 'industrial' | 'retail' | 'construction' | 'school';
  rating: number; // 1-5 stars for quietness
  avgDb: number;
  location: GeoLocation;
  description: string;
}

export interface RouteStep {
  maneuver: {
    type: string;
    modifier?: string;
  };
  name: string;
  distance: number; // meters
  duration: number; // seconds
  instruction: string;
}

export interface RouteDetails {
  distance: number; // meters
  duration: number; // seconds
  steps: RouteStep[];
}

export interface SavedRoute {
  id: string;
  name: string;
  timestamp: number;
  start: GeoLocation;
  end: GeoLocation;
  path: GeoLocation[];
  details: RouteDetails;
}

export interface RouteSegment {
  start: GeoLocation;
  end: GeoLocation;
  noiseLevel: 'low' | 'medium' | 'high';
}

export interface ZenRoute {
  id: string;
  duration: number; // minutes
  distance: number; // meters
  avgNoise: number; // dB
  segments: RouteSegment[];
}