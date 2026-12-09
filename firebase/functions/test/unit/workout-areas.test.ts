import { describe, expect, it } from 'vitest';
import { AREA_CELL_DEG, AREA_REGION_DEG, aggregateSquares, routeSquares } from '../../src/insights/areas.js';

// A straight 3 km run due north from 43.65,-79.38 (one point every ~11 m).
const run = (lat0: number, lon0: number, km: number) => {
  const n = Math.round(km * 90), lat: number[] = [], lon: number[] = [], t: number[] = [];
  for (let i = 0; i <= n; i++) { lat.push(lat0 + (i / n) * (km / 111.2)); lon.push(lon0); t.push(i * 1000); }
  return { t, lat, lon };
};

describe('rough workout areas', () => {
  it('drops the first and last 500 m of a route and skips routes under 1 km', () => {
    // Starts just inside the square below 43.65: that square only holds the first few metres, so it is not counted.
    const r = run(43.6499, -79.38, 3);
    const squares = routeSquares(r, AREA_CELL_DEG);
    expect(squares.has(`4364:${Math.floor(-79.38 / AREA_CELL_DEG)}`)).toBe(false);
    expect(squares.has(`4365:${Math.floor(-79.38 / AREA_CELL_DEG)}`)).toBe(true);
    expect(squares.size).toBeGreaterThan(0);
    expect(routeSquares(run(43.65, -79.38, 0.9), AREA_CELL_DEG).size).toBe(0);
    expect(routeSquares({ t: [0, 1], lat: [null, null], lon: [null, null] }, AREA_CELL_DEG).size).toBe(0);
  });

  it('keeps only squares with at least 5 different people and stores no individual data', () => {
    const person = () => new Map([['4365:-7938', 2], ['4400:-7900', 1]]);
    const four = aggregateSquares([person(), person(), person(), person()], AREA_CELL_DEG);
    expect(four).toEqual([]);
    const five = aggregateSquares([person(), person(), person(), person(), new Map([['4365:-7938', 1]])], AREA_CELL_DEG);
    expect(five).toEqual([{ lat: 43.655, lon: -79.375, people: 5, workouts: 9 }]);
    expect(aggregateSquares(Array.from({ length: 5 }, () => new Map([['436:-794', 1]])), AREA_REGION_DEG)[0]).toEqual({ lat: 43.65, lon: -79.35, people: 5, workouts: 5 });
  });
});
