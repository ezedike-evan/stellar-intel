import { connect } from 'node:tls';

export interface CertificateInfo {
  /** ISO 8601. */
  validTo: string;
  /** Whole days left; negative once expired. */
  daysRemaining: number;
  authorized: boolean;
  authorizationError: string | null;
}

export function readCertificate(
  host: string,
  opts: { port?: number; timeoutMs?: number; now?: () => number } = {}
): Promise<CertificateInfo> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const now = opts.now ?? Date.now;

  return new Promise((resolve, reject) => {
    // Verification is off only so an expired or untrusted certificate can still
    // be read; the socket sends no application data and is destroyed right
    // after `secureConnect`.
    const socket = connect({
      host,
      port: opts.port ?? 443,
      servername: host,
      rejectUnauthorized: false,
    });

    socket.on('secureConnect', () => {
      const cert = socket.getPeerCertificate();
      if (!cert?.valid_to) {
        socket.destroy();
        reject(new Error('no peer certificate'));
        return;
      }
      const validTo = Date.parse(cert.valid_to);
      const info: CertificateInfo = {
        validTo: new Date(validTo).toISOString(),
        daysRemaining: Math.floor((validTo - now()) / 86_400_000),
        authorized: socket.authorized,
        authorizationError: socket.authorizationError ? String(socket.authorizationError) : null,
      };
      socket.destroy();
      resolve(info);
    });

    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      reject(new Error(`TLS handshake timeout after ${timeoutMs}ms`));
    });
    socket.on('error', reject);
  });
}
