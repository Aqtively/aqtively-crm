import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

/** Shared empty state: icon, title, one short body line and up to two actions. */
export function EmptyState({
  icon = 'sparkles',
  title,
  body,
  actions,
}: {
  icon?: IconName;
  title: string;
  body?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-ico" aria-hidden="true">
        <Icon name={icon} size={26} />
      </div>
      <b>{title}</b>
      {body && <p>{body}</p>}
      {actions && <div className="empty-actions">{actions}</div>}
    </div>
  );
}
