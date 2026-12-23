import { describe, expect, it } from 'vitest';
import { misconfiguredEndpointReason } from '../scripts/lib/endpoint-sanity.mjs';

describe('misconfiguredEndpointReason (#2527)', () => {
  it.each([
    ['https://api.domain.com', 'placeholder host api.domain.com'],
    ['https://YOURDOMAIN.com/sep24', 'placeholder host yourdomain.com'],
    ['https://api.stellar.org/auth', 'Stellar network host api.stellar.org, not a transfer server'],
    ['https://localhost:8000/sep6', 'local or private host localhost'],
    ['https://anchor.internal/sep6', 'local or private host anchor.internal'],
    ['https://127.0.0.1/', 'local or private host 127.0.0.1'],
    ['https://0.0.0.0/', 'local or private host 0.0.0.0'],
    ['https://10.1.2.3/x', 'local or private host 10.1.2.3'],
    ['https://172.16.0.1/', 'local or private host 172.16.0.1'],
    ['https://172.31.255.1/', 'local or private host 172.31.255.1'],
    ['https://192.168.0.5', 'local or private host 192.168.0.5'],
    ['https://[::1]/', 'local or private host ::1'],
  ])('flags %s', (url, reason) => {
    expect(misconfiguredEndpointReason(url)).toBe(reason);
  });

  it.each([
    'https://sep6.example.com',
    'https://api.cowrie.exchange/sep6',
    'https://testanchor.stellar.org/sep24',
    'https://172.32.0.1/',
    'https://notdomain.com/sep6',
    'https://10.example.com/sep6',
    'not a url',
  ])('accepts %s', (url) => {
    expect(misconfiguredEndpointReason(url)).toBeNull();
  });
});
