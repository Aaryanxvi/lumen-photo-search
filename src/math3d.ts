// Pure maths for the globe. No DOM and no three.js, so it is easy to test.
const RAD = Math.PI / 180;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

/** Where the camera is: above this latitude and longitude, `dist` globe radii from the centre. */
export interface View { lat: number; lon: number; dist: number }

/**
 * Unit vector for a latitude and longitude, matching how three.js wraps an equirectangular texture on a sphere:
 * north is +Y, longitude 0 faces +X, and east turns towards −Z.
 */
export const toVec = (lat: number, lon: number): [number, number, number] => {
  const c = Math.cos(lat * RAD);
  return [c * Math.cos(lon * RAD), Math.sin(lat * RAD), -c * Math.sin(lon * RAD)];
};

/** Longitude folded into −180…180. */
export const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;

/** Angle between two places, in radians (0 to π). */
export const arc = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const [x, y, z] = toVec(a.lat, a.lon), [u, v, w] = toVec(b.lat, b.lon);
  return Math.acos(clamp(x * u + y * v + z * w, -1, 1));
};

export const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/**
 * The camera on its way from `a` to `b` at time t (0…1): eased, the short way round in longitude,
 * rising in the middle of long hops so the flight reads as a flight.
 */
export function flight(a: View, b: View, t: number): View {
  const e = ease(clamp(t, 0, 1));
  const lift = Math.min(1.1, arc(a, b) * 0.9);
  return {
    lat: a.lat + (b.lat - a.lat) * e,
    lon: wrapLon(a.lon + wrapLon(b.lon - a.lon) * e),
    dist: a.dist + (b.dist - a.dist) * e + Math.sin(Math.PI * e) * lift,
  };
}
/** Flight time in ms: short hops are quick, the far side of the world takes longer. */
export const flightMs = (a: View, b: View) => 900 + 1500 * Math.min(1, arc(a, b) / 2);

/** A point on the unit globe is in view when it is on the camera's side of the horizon. */
export const facing = (p: readonly number[], cam: readonly number[]) => p[0] * cam[0] + p[1] * cam[1] + p[2] * cam[2] > 1;

