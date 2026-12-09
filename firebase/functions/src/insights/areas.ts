import type { Firestore } from 'firebase-admin/firestore';
import { INSIGHTS_AREA_NOTICES } from '../analytics/contract.js';
import { isInternal } from '../analytics/rollup.js';
import { withDuck } from '../query/duck.js';
import { loadRoute } from '../query/workouts.js';
import type { RoutePoints } from '../query/calc.js';
import type { QueryDeps } from '../query/context.js';
import type { BlobStore, MetaStore, UserDoc } from '../store/types.js';
import { log } from '../log.js';

/**
 * Rough areas where people who said yes to the current "Help us build a better KROK" notice work out, over the last
 * year. The first and last 500 m of every route are dropped (where people live or work) and routes shorter than 1 km
 * are skipped. Two levels (owner decision, 9 Dec 2026):
 * - about 1 km squares (0.01°: ~1.1 km north-south, ~0.8 km east-west in Toronto), only for everyone together and only
 *   where at least AREA_MIN_PEOPLE different people worked out (analyticsAreas/latest);
 * - about 5 km squares (0.05°: ~5.5 km by ~4 km in Toronto) per person, in that person's insights profile
 *   (workoutAreasKm5), and summed over everyone in analyticsAreas/latest.
 * Never routes, points or times.
 */
export const AREA_CELL_DEG = 0.01;
export const AREA_PERSON_DEG = 0.05;
export const AREA_MIN_PEOPLE = 3;
export const AREA_TRIM_M = 500;
export const AREA_WINDOW_DAYS = 365;

const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;
function metres(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = rad(bLat - aLat), dLon = rad(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
const key = (lat: number, lon: number, deg: number) => `${Math.floor(lat / deg)}:${Math.floor(lon / deg)}`;

/** The squares (of `deg` degrees) a route passes through after its first and last AREA_TRIM_M metres are removed. */
export function routeSquares(route: RoutePoints, deg: number, trim = AREA_TRIM_M): Set<string> {
  const pts: [number, number][] = [];
  for (let i = 0; i < route.lat.length; i++) {
    const la = route.lat[i], lo = route.lon[i];
    if (typeof la === 'number' && typeof lo === 'number' && Number.isFinite(la) && Number.isFinite(lo) && Math.abs(la) <= 90 && Math.abs(lo) <= 180) pts.push([la, lo]);
  }
  const out = new Set<string>();
  if (pts.length < 2) return out;
  const along = [0];
  for (let i = 1; i < pts.length; i++) along.push(along[i - 1]! + metres(pts[i - 1]![0], pts[i - 1]![1], pts[i]![0], pts[i]![1]));
  const total = along.at(-1)!;
  if (total < 2 * trim) return out;
  for (let i = 0; i < pts.length; i++) if (along[i]! >= trim && along[i]! <= total - trim) out.add(key(pts[i]![0], pts[i]![1], deg));
  return out;
}

export interface AreaSquare { lat: number; lon: number; people: number; workouts: number }
export interface WorkoutAreas { builtAt: number; windowDays: number; minPeople: number; peopleWithRoutes: number; squaresKm1: AreaSquare[]; squaresKm5: AreaSquare[] }

/** Per person: workouts per square. Returns only squares with at least `min` people; centres are rounded. */
export function aggregateSquares(perPerson: Map<string, number>[], deg: number, min = AREA_MIN_PEOPLE): AreaSquare[] {
  const people = new Map<string, number>(), workouts = new Map<string, number>();
  for (const squares of perPerson) for (const [k, n] of squares) { people.set(k, (people.get(k) ?? 0) + 1); workouts.set(k, (workouts.get(k) ?? 0) + n); }
  const digits = deg >= 0.05 ? 2 : 3;
  const round = (v: number) => Number(v.toFixed(digits));
  return [...people].filter(([, n]) => n >= min).map(([k, n]) => {
    const [a, b] = k.split(':').map(Number) as [number, number];
    return { lat: round((a + 0.5) * deg), lon: round((b + 0.5) * deg), people: n, workouts: workouts.get(k)! };
  }).sort((x, y) => y.people - x.people || y.workouts - x.workouts);
}

export interface AreaJobDeps { db: Firestore; meta: MetaStore; data: BlobStore }

/** Daily, after the profiles: rebuilds analyticsAreas/latest from the routes of people who agreed to a notice with areas. */
export async function buildWorkoutAreas(d: AreaJobDeps, now = Date.now()): Promise<WorkoutAreas> {
  const snap = await d.db.collection('users').where('insights.on', '==', true).get();
  const since = now - AREA_WINDOW_DAYS * 86_400_000;
  const km1: Map<string, number>[] = [], km5: Map<string, number>[] = [];
  for (const doc of snap.docs) {
    const user = doc.data() as UserDoc;
    if (user.deleting || !INSIGHTS_AREA_NOTICES.has(user.insights?.noticeVersion ?? '') || isInternal({ uid: doc.id, analytics: user.analytics })) continue;
    try {
      const docs = (await d.meta.listWorkoutData(doc.id)).filter((w) => w.streams.route && (w.firstT ?? 0) >= since);
      if (!docs.length) continue;
      const fine = new Map<string, number>(), person = new Map<string, number>();
      await withDuck(async (c, dir) => {
        const q: QueryDeps = { uid: doc.id, meta: d.meta, data: d.data, now: () => now, tz: user.tz ?? 'UTC' };
        for (const w of docs) {
          const route = await loadRoute(c, dir, q, w).catch(() => null);
          if (!route) continue;
          for (const k of routeSquares(route, AREA_CELL_DEG)) fine.set(k, (fine.get(k) ?? 0) + 1);
          for (const k of routeSquares(route, AREA_PERSON_DEG)) person.set(k, (person.get(k) ?? 0) + 1);
        }
      }, { memoryLimit: '512MB' });
      if (!fine.size && !person.size) continue;
      km1.push(fine); km5.push(person);
      // This person's own ~5 km areas, added to their profile only while their consent (to a notice with areas) still holds.
      const own = aggregateSquares([person], AREA_PERSON_DEG, 1).map(({ lat, lon, workouts }) => ({ lat, lon, workouts }));
      const userRef = d.db.collection('users').doc(doc.id), profileRef = userRef.collection('insights').doc('profile');
      await d.db.runTransaction(async (tx) => {
        const [fresh, profile] = await Promise.all([tx.get(userRef), tx.get(profileRef)]);
        const f = fresh.data() as UserDoc | undefined;
        if (!f || f.deleting || f.insights?.on !== true || !INSIGHTS_AREA_NOTICES.has(f.insights.noticeVersion ?? '') || !profile.exists) return;
        tx.set(profileRef, { workoutAreasKm5: own, workoutAreasNote: 'Squares of about 5 km (0.05°) the person worked out in over the last 12 months (centres, not places they visited); first and last 500 m of every route left out.' }, { merge: true });
      });
    } catch (err) {
      log.error('workout areas failed', { uid: doc.id, code: (err as { code?: string }).code ?? 'internal' });
    }
  }
  const out: WorkoutAreas = { builtAt: now, windowDays: AREA_WINDOW_DAYS, minPeople: AREA_MIN_PEOPLE, peopleWithRoutes: km1.length,
    squaresKm1: aggregateSquares(km1, AREA_CELL_DEG), squaresKm5: aggregateSquares(km5, AREA_PERSON_DEG, 1) };
  await d.db.collection('analyticsAreas').doc('latest').set(out);
  log.info('workout areas built', { count: out.peopleWithRoutes, op: `km1=${out.squaresKm1.length} km5=${out.squaresKm5.length}` });
  return out;
}

export async function workoutAreas(db: Firestore) {
  const snap = await db.collection('analyticsAreas').doc('latest').get();
  const a = snap.exists ? (snap.data() as WorkoutAreas) : null;
  return {
    built_at: a ? new Date(a.builtAt).toISOString() : null,
    people_with_routes: a?.peopleWithRoutes ?? 0,
    squares_about_1km: a?.squaresKm1 ?? [],
    squares_about_5km: a?.squaresKm5 ?? [],
    notes: [`Only people who said yes to the notice that includes rough workout areas; internal accounts excluded. Last ${AREA_WINDOW_DAYS} days.`,
      `About 1 km squares are listed only where at least ${AREA_MIN_PEOPLE} different people worked out; about 5 km squares are listed for everyone (one person's own 5 km areas are in user_detail). The first and last ${AREA_TRIM_M} m of every route are left out. lat/lon are square centres, not points anyone visited.`,
      'people = distinct people in the square; workouts = workouts that passed through it.'],
  };
}
