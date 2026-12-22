import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { OfflineBar } from '@/components/layout/OfflineBar';

describe('OfflineBar on the server', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('renders nothing when navigator has no onLine, as on Node 21+', () => {
    vi.stubGlobal('navigator', {});
    expect(renderToString(<OfflineBar />)).toBe('');
  });

  it('renders the bar when the browser reports it is offline', () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(renderToString(<OfflineBar />)).toContain('You are offline');
  });
});
