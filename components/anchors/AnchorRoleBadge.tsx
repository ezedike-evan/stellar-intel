import { Badge } from '@/components/ui/Badge';
import type { AnchorRole } from '@/constants/anchors';

interface AnchorRoleBadgeProps {
  role: AnchorRole;
  className?: string;
}

export function AnchorRoleBadge({ role, className }: AnchorRoleBadgeProps) {
    return (
        <Badge variant={role === 'routable' ? 'success' : 'default'} className={className}>
            {role === 'routable' ? 'Routable' : 'Watch-only'}
        </Badge>
    );
}
