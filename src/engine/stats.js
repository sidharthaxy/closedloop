// Statistics for ClosedLoop (guide part 4). Pure JavaScript: no Forge imports, no libraries.

// ---------------------------------------------------------------------------------------------
// log-factorial
// ---------------------------------------------------------------------------------------------

// Lanczos approximation of log Gamma (g = 7, n = 9). Relative error ~1e-15 for x > 0.
const LANCZOS_G = 7;
const LANCZOS_C = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
  -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
  1.5056327351493116e-7,
];

function logGamma(x) {
  if (x < 0.5) {
    // Reflection formula; not needed for factorials but keeps the function total for x > 0.
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  }
  const z = x - 1;
  let a = LANCZOS_C[0];
  const t = z + LANCZOS_G + 0.5;
  for (let i = 1; i < LANCZOS_G + 2; i++) a += LANCZOS_C[i] / (z + i);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

// Exact cumulative sums for small n (the common case for weekly counts), Lanczos above.
const TABLE_SIZE = 1024;
const LOG_FACT_TABLE = (() => {
  const t = new Float64Array(TABLE_SIZE);
  t[0] = 0;
  for (let i = 1; i < TABLE_SIZE; i++) t[i] = t[i - 1] + Math.log(i);
  return t;
})();

/** ln(n!) for a non-negative integer n. */
export function logFactorial(n) {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`logFactorial needs a non-negative integer, got ${n}`);
  return n < TABLE_SIZE ? LOG_FACT_TABLE[n] : logGamma(n + 1);
}

function logBinomPmf(k, n, logP, logQ) {
  return logFactorial(n) - logFactorial(k) - logFactorial(n - k) + k * logP + (n - k) * logQ;
}

// ---------------------------------------------------------------------------------------------
// Exact binomial upper tail
// ---------------------------------------------------------------------------------------------

/**
 * P(X >= x) for X ~ Binomial(n, p), summed in log space.
 *
 * Terms are summed from the side of x away from the mode, where they shrink monotonically, so the
 * loop stops once the remaining terms cannot change the sum (relative 1e-17). If x is above the
 * mode the upper tail is summed directly (accurate for tiny p-values); otherwise the lower tail
 * P(X <= x-1) is summed and subtracted from 1 (the upper tail is then at least about 0.5, so
 * absolute accuracy is what matters).
 */
export function binomUpperTail(x, n, p) {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`n must be a non-negative integer, got ${n}`);
  if (!Number.isInteger(x)) throw new RangeError(`x must be an integer, got ${x}`);
  if (!(p >= 0 && p <= 1)) throw new RangeError(`p must be in [0, 1], got ${p}`);
  if (x <= 0) return 1;
  if (x > n) return 0;
  if (p === 0) return 0; // X is always 0 and x >= 1
  if (p === 1) return 1; // X is always n and x <= n

  const logP = Math.log(p);
  const logQ = Math.log1p(-p);
  const mode = Math.floor((n + 1) * p);

  // Sum exp(logTerm_k - logFirst) over k, scaling by the first (largest) term to stay in range.
  const sumFrom = (start, step, stop) => {
    const logFirst = logBinomPmf(start, n, logP, logQ);
    let s = 0;
    for (let k = start; step > 0 ? k <= stop : k >= stop; k += step) {
      const term = Math.exp(logBinomPmf(k, n, logP, logQ) - logFirst);
      s += term;
      if (term < 1e-17 * s) break;
    }
    return Math.exp(logFirst + Math.log(s));
  };

  if (x > mode) {
    return Math.min(1, sumFrom(x, +1, n));
  }
  const lower = sumFrom(x - 1, -1, 0);
  return Math.min(1, Math.max(0, 1 - lower));
}

// ---------------------------------------------------------------------------------------------
// Wilson score interval
// ---------------------------------------------------------------------------------------------

/**
 * Upper bound of the Wilson score interval for x successes in n trials.
 * z = 1.96 gives the two-sided 95% interval's upper bound.
 * With n = 0 nothing is known, so the bound is 1.
 */
export function wilsonUpper(x, n, z = 1.96) {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`n must be a non-negative integer, got ${n}`);
  if (!Number.isInteger(x) || x < 0 || x > n) throw new RangeError(`x must be an integer in [0, n], got ${x}`);
  if (n === 0) return 1;
  const phat = x / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = phat + z2 / (2 * n);
  const margin = z * Math.sqrt((phat * (1 - phat)) / n + z2 / (4 * n * n));
  return Math.min(1, (centre + margin) / denom);
}

// ---------------------------------------------------------------------------------------------
// p-chart limits
// ---------------------------------------------------------------------------------------------

/**
 * p-chart limits for one subgroup of n parts: centre p0, limits p0 +/- k * sqrt(p0 (1 - p0) / n),
 * clipped to [0, 1].
 */
export function pChartLimits(p0, n, k) {
  if (!(p0 >= 0 && p0 <= 1)) throw new RangeError(`p0 must be in [0, 1], got ${p0}`);
  if (!(n > 0)) throw new RangeError(`n must be positive, got ${n}`);
  const sigma = Math.sqrt((p0 * (1 - p0)) / n);
  return {
    centre: p0,
    sigma,
    lower: Math.max(0, p0 - k * sigma),
    upper: Math.min(1, p0 + k * sigma),
  };
}
