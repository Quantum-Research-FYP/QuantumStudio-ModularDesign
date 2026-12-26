import type { Implementation } from './types';

export function quantumClass(item: Implementation): 'Classical' | 'Post-quantum' | undefined {
  // Private and metadata-only submissions do not establish a verified classification.
  if (item.managed || (item.custom && item.id !== 'example-reviewed-ed25519')) return undefined;
  if (/^FIPS (203|204|205)$/.test(item.standardization)) return 'Post-quantum';
  if (item.standardization === 'Published classical specification') return 'Classical';
}
