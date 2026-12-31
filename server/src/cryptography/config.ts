function integer(name: string, fallback: number, maximum: number): number {
  const primary = name.replace(/^CRYPTOGRAPHY_/, 'CRYPTO_');
  const value = Number(process.env[primary] ?? process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, maximum) : fallback;
}
export function cryptoConfig() {
  return {
    enabled: process.env.ENABLE_CRYPTOGRAPHY_LAB === 'true',
    serviceUrl: process.env.CRYPTO_SERVICE_URL || process.env.CRYPTOGRAPHY_SERVICE_URL || 'http://localhost:8001',
    serviceToken: process.env.CRYPTO_SERVICE_TOKEN || process.env.CRYPTOGRAPHY_SERVICE_TOKEN || '',
    maxResultBytes: integer('CRYPTOGRAPHY_MAX_RESULT_BYTES', 10 * 1024 * 1024, 10 * 1024 * 1024),
    maxExperiments: integer('CRYPTOGRAPHY_MAX_EXPERIMENTS', 100, 1000),
    maxActiveJobs: integer('CRYPTO_MAX_CONCURRENT_JOBS', 1, 4),
    maxRuns: integer('CRYPTOGRAPHY_MAX_RUNS_PER_EXPERIMENT', 50, 200),
    maxIterations: integer('CRYPTO_MAX_ITERATIONS', 10000, 10000),
    maxRepetitions: integer('CRYPTOGRAPHY_MAX_REPETITIONS', 10, 30),
    maxCases: integer('CRYPTOGRAPHY_MAX_CASES', 128, 512),
    maxSamples: integer('CRYPTOGRAPHY_MAX_SAMPLES', 100000, 200000),
    timeoutSeconds: Math.max(1, Math.floor(integer('CRYPTO_JOB_TIMEOUT_MS', 120000, 600000) / 1000)),
    requestsPerMinute: integer('CRYPTOGRAPHY_REQUESTS_PER_MINUTE', 120, 1000),
    writesPerMinute: integer('CRYPTOGRAPHY_WRITES_PER_MINUTE', 30, 120),
    serviceTimeoutMs: integer('CRYPTOGRAPHY_SERVICE_TIMEOUT_MS', 5000, 15000),
    leaseMs: 30000,
  };
}
export class CryptoError extends Error {
  constructor(public status: number, public errorCode: string, message: string) { super(message); }
}
export const missing = () => new CryptoError(404, 'CRYPTO_NOT_FOUND', 'Resource not found.');
