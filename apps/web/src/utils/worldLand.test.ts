import { describe, expect, it } from "vitest";
import {
  getLandFibonacciPoints,
  getWorldCoastlinePolygons,
  haversineKm,
  isLandCoordinate,
  latLonToGlobeRotation,
  shortestAngleDelta,
} from "./worldLand";

describe("worldLand offline cartography helpers", () => {
  it("recognizes major hub cities as land and mid-oceans as water", () => {
    expect(isLandCoordinate(121.47, 31.23)).toBe(true); // Shanghai
    expect(isLandCoordinate(139.69, 35.68)).toBe(true); // Tokyo
    expect(isLandCoordinate(-121.89, 37.33)).toBe(true); // San Jose
    expect(isLandCoordinate(8.68, 50.11)).toBe(true); // Frankfurt
    expect(isLandCoordinate(151.0, -33.8)).toBe(true); // Sydney area
    expect(isLandCoordinate(-0.13, 51.51)).toBe(true); // London

    expect(isLandCoordinate(-150, 10)).toBe(false); // Central Pacific
    expect(isLandCoordinate(-35, 25)).toBe(false); // Mid Atlantic
    expect(isLandCoordinate(75, -25)).toBe(false); // Indian Ocean
  });

  it("generates a non-empty cached land-masked Fibonacci dot cloud", () => {
    expect(getWorldCoastlinePolygons().length).toBeGreaterThanOrEqual(15);
    const pts = getLandFibonacciPoints(3000);
    expect(pts.length).toBeGreaterThan(1500);
    expect(pts.length % 3).toBe(0);
    // Cached reference identity
    expect(getLandFibonacciPoints(3000)).toBe(pts);
  });

  it("computes realistic Haversine great-circle distances", () => {
    const shanghaiToTokyo = haversineKm(31.23, 121.47, 35.68, 139.69);
    expect(shanghaiToTokyo).toBeGreaterThan(1650);
    expect(shanghaiToTokyo).toBeLessThan(1880);

    const shanghaiToSanJose = haversineKm(31.23, 121.47, 37.33, -121.89);
    expect(shanghaiToSanJose).toBeGreaterThan(9600);
    expect(shanghaiToSanJose).toBeLessThan(10200);
  });

  it("centers a target coordinate to +Z camera direction analytically", () => {
    const lat = 31.23;
    const lon = 121.47;
    const { rotX, rotY } = latLonToGlobeRotation(lat, lon);

    const phi = ((90 - lat) * Math.PI) / 180;
    const theta = ((lon + 180) * Math.PI) / 180;
    const x = -Math.sin(phi) * Math.cos(theta);
    const y = Math.cos(phi);
    const z = Math.sin(phi) * Math.sin(theta);

    // Apply Ry then Rx (Three.js default XYZ Euler)
    const x1 = x * Math.cos(rotY) + z * Math.sin(rotY);
    const z1 = -x * Math.sin(rotY) + z * Math.cos(rotY);
    const y2 = y * Math.cos(rotX) - z1 * Math.sin(rotX);
    const z2 = y * Math.sin(rotX) + z1 * Math.cos(rotX);

    expect(Math.abs(x1)).toBeLessThan(1e-6);
    expect(Math.abs(y2)).toBeLessThan(1e-6);
    expect(z2).toBeGreaterThan(0.99999);
  });

  it("wraps shortest angle deltas cleanly within [-pi, pi]", () => {
    const d = shortestAngleDelta(Math.PI - 0.1, -Math.PI + 0.1);
    expect(d).toBeCloseTo(0.2, 5);
  });
});
