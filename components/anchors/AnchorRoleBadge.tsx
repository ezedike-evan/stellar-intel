import { Badge } from '@/components/ui/Badge';
import type { AnchorRole } from '@/constants/anchors';

interface AnchorRoleBadgeProps {
  role: AnchorRole;
  className?: string;
}

export function AnchorRoleBadge({ role, className }: AnchorRoleBadgeProps) {
  return (
    <span className={className}>
      <Badge variant={role === 'routable' ? 'success' : 'default'}>
        {role === 'routable' ? 'Routable' : 'Watch-only'}
      </Badge>
    </span>
  );
}
