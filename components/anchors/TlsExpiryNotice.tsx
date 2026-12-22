export interface TlsExpiryView {
  daysRemaining: number;
  checkedAt: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

/** Warns when an anchor's certificate is near or past expiry. Renders nothing otherwise. */
export function TlsExpiryNotice({
  domain,
  view,
  warnBelowDays,
}: {
  domain: string;
  view: TlsExpiryView | null;
  warnBelowDays: number;
}) {
  if (view === null || view.daysRemaining >= warnBelowDays) return null;

  const { daysRemaining, checkedAt } = view;
  const expired = daysRemaining < 0;
  const expiresOn = new Date(Date.parse(checkedAt) + daysRemaining * DAY_MS)
    .toISOString()
    .slice(0, 10);

  let detail: string;
  if (expired) {
    detail = `The certificate for ${domain} expired ${days(-daysRemaining)} ago. Wallets and agents cannot connect to it until it is renewed.`;
  } else if (daysRemaining === 0) {
    detail = `The certificate for ${domain} expires today.`;
  } else {
    detail = `The certificate for ${domain} expires in ${days(daysRemaining)}, on ${expiresOn}.`;
  }

  return (
    <aside
      aria-labelledby="tls-expiry-heading"
      className={`bg-bg-subtle rounded-2xl border p-6 ${expired ? 'border-status-down/40' : 'border-status-unknown/40'}`}
    >
      <h2
        id="tls-expiry-heading"
        className={`text-lg font-semibold ${expired ? 'text-status-down' : 'text-status-unknown'}`}
      >
        {expired ? 'TLS certificate expired' : 'TLS certificate expires soon'}
      </h2>
      <p className="text-secondary-text mt-2 max-w-prose text-sm text-pretty">{detail}</p>
      <p className="text-fg-muted mt-2 text-xs">
        Checked <time dateTime={checkedAt}>{checkedAt}</time>
      </p>
    </aside>
  );
}
