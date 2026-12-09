import { describe, expect, it } from 'vitest';
import { AREA_CELL_DEG, AREA_PERSON_DEG, aggregateSquares, routeSquares } from '../../src/insights/areas.js';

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

  it('keeps 1 km squares only with at least 3 different people; 5 km squares per person', () => {
    const person = () => new Map([['4365:-7938', 2], ['4400:-7900', 1]]);
    expect(aggregateSquares([person(), person()], AREA_CELL_DEG)).toEqual([]);
    expect(aggregateSquares([person(), person(), new Map([['4365:-7938', 1]])], AREA_CELL_DEG)).toEqual([{ lat: 43.655, lon: -79.375, people: 3, workouts: 5 }]);
    expect(aggregateSquares([new Map([['873:-1588', 4]])], AREA_PERSON_DEG, 1)).toEqual([{ lat: 43.68, lon: -79.38, people: 1, workouts: 4 }]);
  });
});
