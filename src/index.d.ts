export type SensorDomain = 'air' | 'river' | 'radiation';

export interface AirReadings {
  pm25: number | null;
  pm10: number | null;
  no2: number | null;
  o3: number | null;
}

export interface RiverReadings {
  levelCm: number | null;
  dischargeM3s: number | null;
}

export interface RadiationReadings {
  doseUsvH: number | null;
}

export interface EnvSensor {
  id: string;
  upstreamId?: string;
  domain: SensorDomain;
  name: string;
  lat: number;
  lng: number;
  country: string | null;
  source: string;
  license: string;
  officialUrl?: string;
  measuredAt: string | null;
  readings: AirReadings | RiverReadings | RadiationReadings;
  aqi?: number | null;
  aqiCategory?: string | null;
  aqiDominant?: string | null;
  water?: string | null;
  riverKm?: number | null;
  distanceKm?: number;
}

export interface AqiResult {
  aqi: number;
  category: string;
  dominant: 'pm25' | 'pm10' | 'no2' | 'o3';
  subIndices: Partial<Record<'pm25' | 'pm10' | 'no2' | 'o3', number>>;
}

export interface NearOptions {
  domain?: SensorDomain;
  source?: string;
  radiusKm?: number;
  limit?: number;
  live?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  pool?: EnvSensor[];
}

export type SensorMatchList = EnvSensor[] & {
  isLive: boolean;
  fallback: boolean;
  errors: Array<{ source: string; error: string }>;
};

export declare const SOURCES: {
  schema: number;
  name: string;
  description: string;
  sources: Array<{
    id: string;
    name: string;
    domain: SensorDomain;
    host: string;
    url: string;
    liveUrl?: string;
    license: string;
    attribution: string;
  }>;
  allowedHosts: string[];
};

export declare const DOMAINS: SensorDomain[];
export declare const ALLOWED_HOSTS: string[];
export declare const DEFAULT_LIVE_SOURCES: string[];
export declare const LIVE_URLS: Record<string, string>;

export declare function computeBbox(
  lat?: number,
  lng?: number,
  radiusKm?: number,
  maxHalfSpanDeg?: number
): { west: number; south: number; east: number; north: number };

export declare function buildLiveUrl(
  source: string,
  opts?: { lat?: number; lng?: number; radiusKm?: number }
): string | null;

export declare function computeAqi(
  pm25?: number | null,
  pm10?: number | null,
  no2?: number | null,
  o3?: number | null
): AqiResult | null;

export declare function subIndex(pollutant: 'pm25' | 'pm10' | 'no2' | 'o3', ugm3: number | null | undefined): number | null;
export declare function aqiCategory(aqi: number): string;
export declare function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number;
export declare function isAllowedUrl(url: string): boolean;
export declare function fetchAllowed(url: string, opts?: { fetchImpl?: typeof fetch; timeoutMs?: number }): Promise<unknown>;
export declare function seedSensors(): EnvSensor[];
export declare function getSensor(id: string, pool?: EnvSensor[]): EnvSensor | null;
export declare function querySensors(pool?: EnvSensor[], opts?: { domain?: SensorDomain; source?: string; country?: string; limit?: number }): EnvSensor[];
export declare function sensorsNear(lat: number, lng: number, opts?: NearOptions): Promise<SensorMatchList>;
export declare function parsePegelonline(payload: unknown): EnvSensor[];
export declare function parseSensorCommunity(payload: unknown): EnvSensor[];
export declare function parseUsgsWater(payload: unknown): EnvSensor[];
export declare function parseBfsOdl(payload: unknown): EnvSensor[];
export declare function fetchLive(
  sources?: string[],
  opts?: { lat?: number; lng?: number; radiusKm?: number; fetchImpl?: typeof fetch; timeoutMs?: number }
): Promise<{
  sensors: EnvSensor[];
  isLive: boolean;
  fallback: boolean;
  errors: Array<{ source: string; error: string }>;
}>;

export declare function createEnvSensors(opts?: { dbPath?: string; sensors?: EnvSensor[] }): {
  db: unknown;
  computeAqi: typeof computeAqi;
  getSensor(id: string): EnvSensor | null;
  querySensors(opts?: { domain?: SensorDomain; source?: string; country?: string; limit?: number }): EnvSensor[];
  sensorsNear(lat: number, lng: number, opts?: NearOptions): Promise<SensorMatchList>;
  close(): void;
};
