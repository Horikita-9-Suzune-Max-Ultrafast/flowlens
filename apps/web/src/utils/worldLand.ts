/**
 * Offline compact world cartography & spherical geometry helpers for FlowLens Global Routes.
 * - Zero external network requests or CDN tile fetches.
 * - Simplified Natural-Earth-grade continent & major island polygons for crisp coastlines.
 * - Cached land-masked Fibonacci point cloud for 3D optical dot-matrix globe rendering.
 */

export type LonLat = readonly [lon: number, lat: number];

export interface LandPolygon {
  name: string;
  ring: readonly LonLat[];
  bbox: readonly [minLon: number, maxLon: number, minLat: number, maxLat: number];
}

export interface CameraPreset {
  id: "apac" | "americas" | "europe" | "global";
  label: string;
  lat: number;
  lon: number;
  distance: number;
}

export const CAMERA_PRESETS: readonly CameraPreset[] = [
  { id: "apac", label: "亚太枢纽", lat: 24, lon: 118, distance: 5.25 },
  { id: "americas", label: "北美航线", lat: 33, lon: -102, distance: 5.35 },
  { id: "europe", label: "欧洲航线", lat: 47, lon: 14, distance: 5.2 },
  { id: "global", label: "全球全景", lat: 18, lon: 145, distance: 6.15 },
];

const RAW_POLYGONS: readonly { name: string; ring: readonly LonLat[] }[] = [
  {
    name: "Eurasia",
    ring: [
      [-9.5, 37.0], [-9.0, 43.0], [-2.0, 43.5], [-4.5, 48.2], [2.0, 51.0],
      [8.5, 54.0], [9.5, 57.5], [11.0, 55.5], [16.5, 54.5], [20.5, 55.0],
      [24.0, 59.5], [29.5, 60.0], [22.0, 61.5], [25.0, 65.5], [18.0, 60.5],
      [13.0, 55.5], [10.5, 59.5], [5.0, 61.0], [10.5, 64.5], [18.5, 69.5],
      [28.5, 71.0], [40.0, 67.5], [44.0, 66.0], [58.0, 69.5], [68.0, 72.5],
      [86.0, 73.5], [105.0, 77.0], [126.0, 73.0], [148.0, 71.5], [176.0, 66.5],
      [172.0, 61.0], [161.0, 59.0], [160.0, 52.0], [156.0, 51.5], [155.5, 59.0],
      [142.0, 59.0], [137.0, 54.5], [140.5, 49.0], [135.5, 44.0], [131.0, 42.5],
      [129.0, 38.0], [129.0, 35.1], [126.5, 34.8], [126.2, 37.5], [124.2, 39.8],
      [121.5, 38.9], [122.0, 40.8], [118.0, 39.0], [120.5, 37.5], [122.4, 37.0],
      [119.5, 35.0], [121.8, 31.2], [121.5, 28.0], [119.5, 25.0], [114.2, 22.2],
      [110.2, 20.3], [108.0, 21.5], [106.0, 18.0], [109.2, 13.0], [105.0, 9.0],
      [101.0, 13.5], [100.2, 8.0], [103.8, 1.3], [100.0, 5.5], [98.5, 11.5],
      [96.5, 16.5], [92.5, 21.0], [88.5, 22.0], [85.0, 19.5], [80.2, 13.0],
      [77.5, 8.1], [75.0, 12.5], [72.8, 19.0], [70.0, 22.8], [67.0, 24.8],
      [61.5, 25.2], [56.5, 26.8], [50.0, 29.8], [51.0, 25.5], [56.2, 25.5],
      [59.8, 22.5], [54.0, 17.0], [45.0, 12.8], [43.3, 12.7], [39.0, 21.5],
      [35.0, 29.5], [32.5, 31.2], [35.5, 33.8], [36.0, 36.8], [30.5, 36.5],
      [26.5, 38.5], [27.0, 40.5], [29.0, 41.2], [35.0, 42.0], [41.5, 41.5],
      [39.0, 44.5], [34.0, 44.5], [30.5, 46.2], [28.5, 43.0], [26.0, 40.5],
      [23.5, 37.8], [20.5, 39.5], [18.5, 42.5], [13.8, 45.5], [12.5, 44.0],
      [16.0, 41.5], [18.2, 40.0], [15.8, 38.0], [13.0, 41.5], [9.0, 44.3],
      [5.0, 43.3], [3.0, 42.0], [-0.5, 38.0], [-5.5, 36.0], [-9.5, 37.0],
    ],
  },
  {
    name: "Africa",
    ring: [
      [-17.2, 14.7], [-16.0, 21.0], [-13.2, 27.5], [-9.8, 31.5], [-5.8, 35.8],
      [0.0, 35.8], [7.5, 37.0], [11.0, 37.0], [11.5, 33.0], [15.5, 32.2],
      [20.0, 32.5], [25.0, 31.5], [32.3, 31.2], [34.5, 27.5], [37.5, 21.5],
      [40.0, 15.5], [43.3, 12.5], [45.5, 10.5], [51.2, 11.8], [49.0, 6.0],
      [41.5, -1.5], [39.5, -6.5], [40.5, -14.5], [35.0, -20.0], [32.8, -26.0],
      [28.0, -33.0], [20.0, -34.8], [18.3, -34.0], [15.0, -26.0], [12.0, -17.0],
      [13.2, -9.0], [9.5, -2.0], [9.2, 4.0], [4.5, 4.5], [-1.0, 5.2],
      [-7.5, 4.5], [-11.0, 6.8], [-15.5, 11.5], [-17.2, 14.7],
    ],
  },
  {
    name: "North America",
    ring: [
      [-168.0, 65.5], [-162.0, 70.0], [-141.0, 69.8], [-126.0, 70.5], [-110.0, 68.5],
      [-94.0, 68.5], [-84.0, 66.5], [-92.0, 61.5], [-90.0, 57.0], [-81.0, 52.0],
      [-77.0, 55.5], [-77.5, 62.5], [-66.0, 60.5], [-63.0, 58.5], [-55.5, 52.5],
      [-60.0, 49.5], [-66.0, 49.0], [-61.0, 45.5], [-66.5, 44.5], [-70.5, 42.0],
      [-74.0, 40.5], [-75.5, 35.5], [-81.0, 31.0], [-80.1, 25.5], [-82.5, 27.5],
      [-84.0, 30.0], [-90.0, 29.0], [-97.2, 26.0], [-96.5, 19.5], [-91.0, 18.8],
      [-89.5, 21.5], [-87.0, 21.2], [-88.2, 16.0], [-83.5, 15.0], [-83.0, 10.0],
      [-78.0, 8.5], [-80.5, 7.5], [-85.5, 10.5], [-92.0, 14.5], [-100.0, 16.8],
      [-105.5, 20.5], [-110.0, 25.5], [-114.5, 31.5], [-110.0, 23.0], [-112.5, 26.0],
      [-117.1, 32.5], [-120.8, 35.2], [-122.5, 37.8], [-124.5, 42.5], [-124.5, 48.5],
      [-130.5, 54.5], [-139.0, 59.5], [-151.0, 60.5], [-157.0, 56.5], [-163.5, 55.0],
      [-161.5, 59.5], [-166.0, 62.5], [-168.0, 65.5],
    ],
  },
  {
    name: "South America",
    ring: [
      [-78.0, 8.5], [-75.5, 10.8], [-71.5, 11.8], [-62.0, 10.5], [-52.0, 5.0],
      [-49.5, 0.0], [-41.0, -2.8], [-35.0, -6.0], [-35.0, -10.0], [-39.0, -15.0],
      [-41.0, -22.5], [-48.5, -26.5], [-53.5, -34.0], [-58.0, -38.5], [-64.5, -42.0],
      [-67.5, -48.0], [-68.5, -54.5], [-72.5, -54.5], [-75.0, -47.5], [-73.5, -39.0],
      [-71.5, -30.0], [-70.5, -18.5], [-76.5, -14.0], [-81.3, -4.8], [-79.8, 1.5],
      [-78.0, 8.5],
    ],
  },
  {
    name: "Australia",
    ring: [
      [113.5, -22.0], [114.5, -27.5], [115.2, -34.0], [122.0, -34.0], [129.0, -31.8],
      [135.5, -34.8], [140.5, -37.8], [146.5, -38.8], [150.2, -37.0], [153.5, -28.0],
      [150.5, -22.5], [145.5, -15.5], [142.5, -10.8], [141.0, -16.5], [136.5, -15.5],
      [136.5, -12.0], [130.5, -12.2], [126.5, -14.2], [122.2, -18.0], [117.0, -20.6],
      [113.5, -22.0],
    ],
  },
  {
    name: "Greenland",
    ring: [
      [-44.0, 60.0], [-52.0, 64.0], [-54.0, 70.5], [-60.0, 76.0], [-70.0, 77.5],
      [-56.0, 81.5], [-34.0, 83.2], [-18.0, 81.0], [-19.0, 74.0], [-22.0, 70.0],
      [-34.0, 68.0], [-41.0, 63.0], [-44.0, 60.0],
    ],
  },
  {
    name: "United Kingdom",
    ring: [
      [-5.5, 50.1], [-2.5, 50.6], [1.6, 51.4], [1.7, 52.8], [-0.2, 54.0],
      [-2.0, 56.0], [-1.8, 57.7], [-3.2, 58.6], [-5.2, 58.5], [-5.8, 56.2],
      [-4.8, 54.7], [-3.2, 53.4], [-5.2, 51.8], [-5.5, 50.1],
    ],
  },
  {
    name: "Ireland",
    ring: [
      [-10.2, 51.8], [-8.0, 51.8], [-6.1, 52.3], [-6.0, 54.0], [-7.5, 55.2],
      [-9.8, 54.3], [-10.2, 51.8],
    ],
  },
  {
    name: "Iceland",
    ring: [
      [-24.0, 65.5], [-22.0, 63.9], [-14.0, 64.5], [-14.0, 66.2], [-22.5, 66.3],
      [-24.0, 65.5],
    ],
  },
  {
    name: "Japan Honshu",
    ring: [
      [130.0, 31.2], [131.5, 31.6], [132.5, 33.4], [135.5, 33.5], [137.0, 34.7],
      [140.8, 35.6], [141.6, 38.5], [141.5, 41.3], [140.0, 41.0], [139.6, 38.2],
      [136.8, 37.2], [134.5, 35.6], [131.0, 34.2], [129.8, 33.0], [130.0, 31.2],
    ],
  },
  {
    name: "Japan Hokkaido",
    ring: [
      [140.0, 41.8], [141.5, 42.2], [145.4, 43.3], [144.8, 44.2], [141.8, 45.4],
      [140.4, 43.2], [140.0, 41.8],
    ],
  },
  {
    name: "Taiwan",
    ring: [
      [120.2, 22.0], [121.0, 22.0], [121.9, 25.1], [121.4, 25.3], [120.1, 23.4],
      [120.2, 22.0],
    ],
  },
  {
    name: "Philippines",
    ring: [
      [120.0, 14.0], [122.4, 13.5], [124.2, 12.5], [126.2, 8.2], [125.2, 5.8],
      [122.0, 7.2], [122.5, 11.5], [120.0, 15.5], [120.6, 18.4], [122.3, 18.2],
      [122.3, 15.0], [120.0, 14.0],
    ],
  },
  {
    name: "Sumatra",
    ring: [
      [95.3, 5.5], [99.0, 3.5], [103.5, 0.5], [105.8, -5.8], [103.5, -5.0],
      [100.0, -0.5], [96.5, 3.5], [95.3, 5.5],
    ],
  },
  {
    name: "Java",
    ring: [
      [105.4, -6.4], [108.5, -6.7], [114.4, -7.8], [114.2, -8.7], [109.5, -7.8],
      [105.5, -7.0], [105.4, -6.4],
    ],
  },
  {
    name: "Borneo",
    ring: [
      [109.2, 1.5], [113.0, 3.2], [117.0, 6.8], [119.0, 5.0], [117.8, 0.8],
      [116.0, -3.8], [111.0, -3.2], [109.0, -1.0], [109.2, 1.5],
    ],
  },
  {
    name: "New Guinea",
    ring: [
      [131.0, -1.4], [136.5, -2.0], [141.0, -2.6], [147.0, -6.5], [150.6, -10.2],
      [146.5, -9.2], [142.0, -8.5], [137.5, -5.2], [132.5, -3.6], [131.0, -1.4],
    ],
  },
  {
    name: "Madagascar",
    ring: [
      [44.2, -25.0], [47.0, -25.2], [49.8, -16.0], [49.4, -12.0], [46.5, -15.5],
      [44.0, -20.5], [44.2, -25.0],
    ],
  },
  {
    name: "Sri Lanka",
    ring: [
      [79.8, 9.6], [81.6, 8.2], [81.6, 6.2], [80.1, 6.0], [79.8, 7.8], [79.8, 9.6],
    ],
  },
  {
    name: "New Zealand North",
    ring: [
      [172.8, -34.5], [174.5, -36.5], [178.4, -37.7], [177.2, -39.5], [175.2, -41.4],
      [174.0, -39.2], [172.8, -34.5],
    ],
  },
  {
    name: "New Zealand South",
    ring: [
      [166.5, -45.8], [168.5, -46.6], [171.2, -44.6], [174.1, -41.6], [172.4, -40.7],
      [170.0, -43.4], [166.5, -45.8],
    ],
  },
  {
    name: "Cuba",
    ring: [
      [-84.9, 21.9], [-81.5, 23.1], [-77.5, 21.6], [-74.2, 20.2], [-76.5, 19.8],
      [-80.5, 21.8], [-84.9, 21.9],
    ],
  },
  {
    name: "Baffin Island",
    ring: [
      [-80.0, 72.0], [-72.0, 71.0], [-62.0, 66.5], [-66.0, 62.5], [-74.0, 64.5],
      [-79.0, 68.0], [-80.0, 72.0],
    ],
  },
];

const LAND_POLYGONS: readonly LandPolygon[] = RAW_POLYGONS.map(({ name, ring }) => {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of ring) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return { name, ring, bbox: [minLon, maxLon, minLat, maxLat] as const };
});

export function getWorldCoastlinePolygons(): readonly LandPolygon[] {
  return LAND_POLYGONS;
}

function pointInRing(lon: number, lat: number, ring: readonly LonLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersects =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Tests whether a geographic `(lon, lat)` falls inside our simplified offline world landmass.
 */
export function isLandCoordinate(lon: number, lat: number): boolean {
  if (lat < -56 || lat > 84) return false;
  for (const poly of LAND_POLYGONS) {
    const [minLon, maxLon, minLat, maxLat] = poly.bbox;
    if (lon < minLon || lon > maxLon || lat < minLat || lat > maxLat) continue;
    if (pointInRing(lon, lat, poly.ring)) return true;
  }
  return false;
}

const landDotsCache = new Map<number, Float32Array>();

/**
 * Generates (and memoizes) unit-sphere XYZ points for land-masked Fibonacci dot-matrix rendering.
 * Coordinates follow the exact `latLonToVec3` convention used by Three.js in `GlobalGlobeLens`.
 */
export function getLandFibonacciPoints(totalSamples = 6800): Float32Array {
  const cached = landDotsCache.get(totalSamples);
  if (cached) return cached;

  const coords: number[] = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < totalSamples; i++) {
    const y = 1 - (i / (totalSamples - 1)) * 2;
    const lat = (Math.asin(Math.max(-1, Math.min(1, y))) * 180) / Math.PI;
    if (lat < -56 || lat > 84) continue;
    const rawTheta = (goldenAngle * i) % (Math.PI * 2);
    const lon = (rawTheta * 180) / Math.PI - 180;
    if (!isLandCoordinate(lon, lat)) continue;

    const phi = ((90 - lat) * Math.PI) / 180;
    const theta = ((lon + 180) * Math.PI) / 180;
    const sx = -Math.sin(phi) * Math.cos(theta);
    const sy = Math.cos(phi);
    const sz = Math.sin(phi) * Math.sin(theta);
    coords.push(sx, sy, sz);
  }

  const out = new Float32Array(coords);
  landDotsCache.set(totalSamples, out);
  return out;
}

/**
 * Computes great-circle distance in kilometers between two coordinates via the Haversine formula.
 */
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return Math.round(6371 * c);
}

/**
 * Converts a target `(lat, lon)` into the exact `globeGroup` Euler `(rotX, rotY)` angles
 * that bring that coordinate directly to the front center (`+Z`) facing the camera.
 */
export function latLonToGlobeRotation(lat: number, lon: number): { rotX: number; rotY: number } {
  const rotX = Math.max(-1.05, Math.min(1.05, (lat * Math.PI) / 180));
  let rotY = -Math.PI / 2 - (lon * Math.PI) / 180;
  while (rotY > Math.PI) rotY -= Math.PI * 2;
  while (rotY < -Math.PI) rotY += Math.PI * 2;
  return { rotX, rotY };
}

/**
 * Shortest angular delta from `from` to `to` in radians (`[-π, π]`).
 */
export function shortestAngleDelta(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}
