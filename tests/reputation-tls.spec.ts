import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const connect = vi.hoisted(() => vi.fn());
vi.mock('node:tls', () => ({ default: { connect }, connect }));

import { readCertificate } from '@/lib/reputation/tls';

const NOW = Date.parse('2026-12-15T00:00:00.000Z');

class FakeSocket extends EventEmitter {
  authorized = true;
  authorizationError: string | null = null;
  destroy = vi.fn();
  onTimeout: () => void = () => {};
  constructor(private readonly validTo?: string) {
    super();
  }
  getPeerCertificate() {
    return this.validTo ? { valid_to: this.validTo } : {};
  }
  setTimeout(_ms: number, cb: () => void) {
    this.onTimeout = cb;
  }
}

function open(socket: FakeSocket, event: 'secureConnect' | 'timeout') {
  connect.mockReturnValue(socket);
  const result = readCertificate('a.example', { now: () => NOW });
  if (event === 'timeout') socket.onTimeout();
  else socket.emit('secureConnect');
  return result;
}

describe('readCertificate', () => {
  beforeEach(() => connect.mockReset());

  it('counts the days left and connects without verification', async () => {
    const socket = new FakeSocket('Mar 15 00:00:00 2027 GMT');
    await expect(open(socket, 'secureConnect')).resolves.toMatchObject({
      daysRemaining: 90,
      authorized: true,
      validTo: '2027-03-15T00:00:00.000Z',
    });
    expect(connect).toHaveBeenCalledWith(
      expect.objectContaining({ servername: 'a.example', rejectUnauthorized: false })
    );
    expect(socket.destroy).toHaveBeenCalled();
  });

  it('reads an expired certificate', async () => {
    const socket = new FakeSocket('Nov 23 23:59:59 2026 GMT');
    socket.authorized = false;
    socket.authorizationError = 'CERT_HAS_EXPIRED';
    const info = await open(socket, 'secureConnect');
    expect(info.daysRemaining).toBeLessThan(0);
    expect(info.authorized).toBe(false);
  });

  it('rejects when there is no certificate', async () => {
    await expect(open(new FakeSocket(), 'secureConnect')).rejects.toThrow('no peer certificate');
  });

  it('rejects and destroys the socket on timeout', async () => {
    const socket = new FakeSocket();
    await expect(open(socket, 'timeout')).rejects.toThrow('TLS handshake timeout after 10000ms');
    expect(socket.destroy).toHaveBeenCalled();
  });
});
