// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Scrambled Sobol' points for the Monte Carlo (#14): randomized quasi-Monte Carlo.
 *
 * - Direction numbers: Joe & Kuo (2008), file new-joe-kuo-6.21201, dimensions 1–14.
 *   Unscrambled, the first 65,536 points match SciPy's `qmc.Sobol(scramble=False,
 *   bits=32)` bit for bit (test/sobol.test.ts pins a sample of them).
 * - Randomization: Matoušek's random linear scramble (a lower-triangular binary matrix
 *   with unit diagonal per dimension) followed by a random digital shift. The point set
 *   keeps its net structure; each seed gives an independent randomized replicate.
 * - Points come in Gray-code order; the first 2^m points are the same set as in
 *   natural order, so powers of two give the best balance.
 */

/** [degree s, coefficients a, initial m_1..m_s] for dimensions 2.. (dimension 1 is van der Corput). */
const JOE_KUO: readonly (readonly [number, number, readonly number[]])[] = [
  [1, 0, [1]],
  [2, 1, [1, 3]],
  [3, 1, [1, 3, 1]],
  [3, 2, [1, 1, 1]],
  [4, 1, [1, 1, 3, 3]],
  [4, 4, [1, 3, 5, 13]],
  [5, 2, [1, 1, 5, 5, 17]],
  [5, 4, [1, 1, 5, 5, 5]],
  [5, 7, [1, 1, 7, 11, 19]],
  [5, 11, [1, 1, 5, 1, 1]],
  [5, 13, [1, 1, 1, 3, 11]],
  [5, 14, [1, 3, 5, 5, 31]],
  [6, 1, [1, 3, 3, 9, 7, 49]],
];

export const SOBOL_MAX_DIMS = JOE_KUO.length + 1;

const BITS = 32;

/** The 32 direction numbers of dimension `dim` (0-based), most significant bit first. */
export function directionNumbers(dim: number): Uint32Array {
  const V = new Uint32Array(BITS);
  if (dim === 0) {
    for (let i = 0; i < BITS; i++) V[i] = 2 ** (BITS - 1 - i);
    return V;
  }
  const row = JOE_KUO[dim - 1];
  if (!row) throw new RangeError(`Sobol' points are available for up to ${SOBOL_MAX_DIMS} dimensions`);
  const [s, a, m0] = row;
  const m = new Uint32Array(BITS + 1);
  for (let i = 1; i <= s; i++) m[i] = m0[i - 1] as number;
  for (let i = s + 1; i <= BITS; i++) {
    let v = (m[i - s] as number) ^ ((m[i - s] as number) << s);
    for (let k = 1; k < s; k++) if ((a >>> (s - 1 - k)) & 1) v ^= (m[i - k] as number) << k;
    m[i] = v;
  }
  for (let i = 0; i < BITS; i++) V[i] = ((m[i + 1] as number) << (BITS - 1 - i)) >>> 0;
  return V;
}

function parity(x: number): number {
  x ^= x >>> 16;
  x ^= x >>> 8;
  x ^= x >>> 4;
  x ^= x >>> 2;
  x ^= x >>> 1;
  return x & 1;
}

/**
 * n points in [0, 1)^dims, laid out [point][dim]. `rnd` supplies the scramble; with
 * `scramble: false` it is not used and the points are the plain Sobol' sequence.
 */
export function sobolPoints(n: number, dims: number, rnd: () => number, scramble = true): Float64Array {
  if (dims > SOBOL_MAX_DIMS) throw new RangeError(`Sobol' points are available for up to ${SOBOL_MAX_DIMS} dimensions`);
  const word = () => (scramble ? Math.floor(rnd() * 2 ** BITS) >>> 0 : 0);
  const out = new Float64Array(n * dims);
  const W = new Uint32Array(BITS);
  for (let k = 0; k < dims; k++) {
    const V = directionNumbers(k);
    // Linear scramble: output bit b depends on input bit b and the bits above it.
    const L = new Uint32Array(BITS);
    for (let b = 0; b < BITS; b++) {
      const bit = BITS - 1 - b;
      const above = bit === BITS - 1 ? 0 : (~0 << (bit + 1)) >>> 0;
      L[b] = ((word() & above) | (1 << bit)) >>> 0;
    }
    for (let i = 0; i < BITS; i++) {
      let y = 0;
      for (let b = 0; b < BITS; b++) if (parity((L[b] as number) & (V[i] as number))) y |= 1 << (BITS - 1 - b);
      W[i] = y >>> 0;
    }
    let x = word(); // digital shift
    for (let i = 0; i < n; i++) {
      out[i * dims + k] = x / 2 ** BITS;
      let c = 0;
      for (let j = i; j & 1; j >>>= 1) c++;
      x = (x ^ (W[c] as number)) >>> 0;
    }
  }
  return out;
}
