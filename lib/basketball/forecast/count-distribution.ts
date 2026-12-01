import type { CountDistribution } from "./contracts";

/** Stable log PMF avoids underflow when shape is large or the requested line is deep in a tail. */
function logGamma(value: number): number {
  const coefficients = [676.5203681218851, -1259.1392167224028, 771.3234287776531, -176.6150291621406, 12.507343278686905, -0.13857109526572012, 9.984369578019572e-6, 1.5056327351493116e-7];
  const z = value - 1;
  let x = 0.9999999999998099;
  for (let index = 0; index < coefficients.length; index++) x += coefficients[index] / (z + index + 1);
  const t = z + coefficients.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}
function addLogs(left: number, right: number): number {
  if (left === -Infinity) return right;
  const high = Math.max(left, right);
  return high + Math.log1p(Math.exp(Math.min(left, right) - high));
}
export function countCdf(distribution: CountDistribution, threshold: number): number {
  if (threshold < 0) return 0;
  if (distribution.mean === 0) return 1;
  const n = Math.floor(threshold);
  // Product lines are bounded at 300; count ranges are bounded at 2,000.
  if (!Number.isFinite(n) || n > 2_000) throw new RangeError("Count CDF threshold exceeds its computation bound.");
  const { mean, shape } = distribution;
  const logSuccess = -Math.log1p(mean / shape);
  const logFailure = Math.log(mean) - Math.log(shape + mean);
  let logMass = shape * logSuccess;
  let total = logMass;
  for (let count = 1; count <= n; count++) {
    logMass += Math.log(shape + count - 1) - Math.log(count) + logFailure;
    total = addLogs(total, logMass);
  }
  return Math.min(1, Math.max(0, Math.exp(total)));
}
export function countPointMass(distribution: CountDistribution, count: number): number {
  if (!Number.isInteger(count) || count < 0) return 0;
  const { mean, shape } = distribution;
  if (mean === 0) return count === 0 ? 1 : 0;
  const log = logGamma(count + shape) - logGamma(shape) - logGamma(count + 1)
    - shape * Math.log1p(mean / shape) + count * (Math.log(mean) - Math.log(shape + mean));
  return Math.min(1, Math.max(0, Math.exp(log)));
}
/** Sum a small upper tail directly instead of subtracting a rounded CDF from one. */
export function countSurvival(distribution: CountDistribution, threshold: number): number {
  if (threshold < 0) return 1;
  if (distribution.mean === 0) return 0;
  if (!Number.isFinite(threshold) || threshold > 300) throw new RangeError("Count survival threshold exceeds its line bound.");
  const start = Math.floor(threshold) + 1;
  const { mean, shape } = distribution;
  const logFailure = Math.log(mean) - Math.log(shape + mean);
  let logMass = logGamma(start + shape) - logGamma(shape) - logGamma(start + 1)
    - shape * Math.log1p(mean / shape) + start * logFailure;
  let total = logMass;
  for (let count = start + 1; count <= 2_000; count++) {
    const previous = logMass;
    logMass += Math.log(shape + count - 1) - Math.log(count) + logFailure;
    total = addLogs(total, logMass);
    if (logMass < previous && logMass - total < -36) return Math.min(1, Math.max(0, Math.exp(total)));
  }
  // A tail still carrying mass beyond the computation bound is not a tiny tail;
  // its complement is numerically safe and does not silently discard that mass.
  return Math.max(0, 1 - countCdf(distribution, Math.floor(threshold)));
}
export function countLineProbabilities(distribution: CountDistribution, line: number) {
  if (!Number.isFinite(line) || line < 0 || line > 300) throw new RangeError("A count line must be between zero and 300.");
  const under = countCdf(distribution, Math.ceil(line) - 1);
  const push = Number.isInteger(line) ? countPointMass(distribution, line) : 0;
  const over = countSurvival(distribution, Math.floor(line));
  const total = under + push + over;
  return { over: over / total, under: under / total, push: push / total };
}
export function countQuantile(distribution: CountDistribution, probability: number): number | null {
  let low = 0; let high = 2_000;
  if (countCdf(distribution, high) < probability) return null;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (countCdf(distribution, middle) >= probability) high = middle;
    else low = middle + 1;
  }
  return low;
}
