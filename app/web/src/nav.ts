import type { IconName } from './components/Icon';

export type View =
  | 'leads'
  | 'business'
  | 'bookings'
  | 'pipeline'
  | 'dashboard'
  | 'inbox'
  | 'calls'
  | 'live'
  | 'voice'
  | 'dialer'
  | 'jdi'
  | 'email'
  | 'assistant'
  | 'coach'
  | 'automations'
  | 'growth'
  | 'media'
  | 'reports'
  | 'settings'
  | 'soon';

export interface NavItem {
  id: string;
  view: View;
  key: string;
  icon: IconName;
  later?: boolean;
}

export interface NavGroup {
  key: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    key: 'nav.group.workspace',
    items: [
      { id: 'dashboard', view: 'dashboard', key: 'nav.dashboard', icon: 'home' },
      { id: 'leads', view: 'leads', key: 'nav.leads', icon: 'users' },
      { id: 'business', view: 'business', key: 'nav.business', icon: 'building' },
      { id: 'pipeline', view: 'pipeline', key: 'nav.pipeline', icon: 'columns' },
      { id: 'bookings', view: 'bookings', key: 'nav.bookings', icon: 'calendar' },
    ],
  },
  {
    key: 'nav.group.conversations',
    items: [
      { id: 'inbox', view: 'inbox', key: 'nav.inbox', icon: 'inbox' },
      { id: 'calls', view: 'calls', key: 'nav.calls', icon: 'phone' },
      { id: 'live', view: 'live', key: 'nav.live', icon: 'mic' },
      { id: 'dialer', view: 'dialer', key: 'nav.dialer', icon: 'phoneOut' },
      { id: 'voice', view: 'voice', key: 'nav.voice', icon: 'headset' },
      { id: 'jdi', view: 'jdi', key: 'nav.jdi', icon: 'voicemail' },
      { id: 'email', view: 'email', key: 'nav.email', icon: 'mail' },
    ],
  },
  {
    key: 'nav.group.growth',
    items: [
      { id: 'growth', view: 'growth', key: 'nav.growth', icon: 'bolt' },
      { id: 'coach', view: 'coach', key: 'nav.coach', icon: 'target' },
      { id: 'automations', view: 'automations', key: 'nav.automations', icon: 'sparkles' },
      { id: 'assistant', view: 'assistant', key: 'nav.assistant', icon: 'sparkles' },
      { id: 'media', view: 'media', key: 'nav.media', icon: 'film' },
      { id: 'reports', view: 'reports', key: 'nav.reports', icon: 'chart' },
    ],
  },
  {
    key: 'nav.group.later',
    items: [
      { id: 'applications', view: 'soon', key: 'nav.applications', icon: 'file', later: true },
      { id: 'policies', view: 'soon', key: 'nav.policies', icon: 'shield', later: true },
      { id: 'commissions', view: 'soon', key: 'nav.commissions', icon: 'dollar', later: true },
    ],
  },
];

export const SETTINGS_ITEM: NavItem = { id: 'settings', view: 'settings', key: 'nav.settings', icon: 'settings' };

export const ALL_NAV_ITEMS: NavItem[] = [...NAV_GROUPS.flatMap((g) => g.items), SETTINGS_ITEM];

export type Go = (view: View, params?: Record<string, string>) => void;
