import { cryptoConfig, CryptoError } from './config.js';
import type { Implementation } from './types.js';

export interface CryptoService {
  request<T = unknown>(path: string, body?: unknown): Promise<T>;
  catalog(): Promise<Implementation[]>;
}
export function createCryptoService(fetcher: typeof fetch = fetch): CryptoService {
  async function request<T = unknown>(path: string, body?: unknown): Promise<T> {
    const config = cryptoConfig();
    if (!config.serviceToken) throw new CryptoError(503, 'CRYPTO_SERVICE_UNAVAILABLE', 'Cryptography service is not configured.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.serviceTimeoutMs);
    try {
      const response = await fetcher(`${config.serviceUrl.replace(/\/$/, '')}${path}`, {
        method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: controller.signal,
        headers: { Authorization: `Bearer ${config.serviceToken}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (response.status === 404) throw new CryptoError(404, 'CRYPTO_WORKER_JOB_LOST', 'The worker no longer has this job.');
      if (!response.ok) throw new CryptoError(503, 'CRYPTO_SERVICE_UNAVAILABLE', 'Cryptography service is unavailable.');
      const maxBytes = config.maxResultBytes + 256 * 1024;
      if (Number(response.headers.get('content-length')) > maxBytes) throw new CryptoError(502, 'CRYPTO_RESULT_TOO_LARGE', 'Service response exceeds the configured limit.');
      if (!response.body) throw new Error('empty response');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) { await reader.cancel(); throw new CryptoError(502, 'CRYPTO_RESULT_TOO_LARGE', 'Service response exceeds the configured limit.'); }
        chunks.push(value);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
    } catch (error) {
      if (error instanceof CryptoError) throw error;
      throw new CryptoError(503, 'CRYPTO_SERVICE_UNAVAILABLE', 'Cryptography service is unavailable.');
    } finally { clearTimeout(timer); }
  }
  return {
    request,
    async catalog() {
      const data = await request<{ items: Implementation[] }>('/implementations');
      if (!Array.isArray(data.items) || data.items.length > 200) throw new CryptoError(502, 'CRYPTO_INVALID_CATALOG', 'Invalid service catalog.');
      for (const item of data.items) {
        if (!item || item.contractVersion !== 1 || typeof item.available !== 'boolean' || !Array.isArray(item.operations) || item.operations.length > 20 || item.operations.some(op => typeof op !== 'string' || op.length > 100)) throw new CryptoError(502, 'CRYPTO_INVALID_CATALOG', 'Invalid service catalog.');
        for (const key of ['id', 'algorithmId', 'name', 'category', 'family', 'parameterSet', 'standardization', 'securityClaim', 'library', 'libraryVersion', 'language', 'sourceReference', 'sourceRevision', 'optimization'] as const) {
          if (typeof item[key] !== 'string' || item[key].length > 2000) throw new CryptoError(502, 'CRYPTO_INVALID_CATALOG', 'Invalid service catalog.');
        }
      }
      return data.items;
    },
  };
}
