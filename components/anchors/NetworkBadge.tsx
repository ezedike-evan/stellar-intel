import { Badge } from '@/components/ui/Badge';
import type { AnchorNetwork } from '@/types';

export function NetworkBadge({ network }: { network: AnchorNetwork }) {
  return network === 'testnet' ? (
    <Badge variant="warning">Testnet</Badge>
  ) : (
    <Badge variant="default">Mainnet</Badge>
  );
}
