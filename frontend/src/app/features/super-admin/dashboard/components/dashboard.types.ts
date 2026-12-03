export type DashboardTone =
  | 'blue'
  | 'purple'
  | 'green'
  | 'orange'
  | 'teal'
  | 'red'
  | 'indigo'
  | 'pink';

export interface DashboardMetricCard {
  label: string;
  value: string | number;
  sub: string;
  trendText: string;
  sparkline: string;
  tone: DashboardTone;
  link: string | null;
}

export interface DashboardPerformanceCard {
  label: string;
  value: string | number;
  sub: string;
  tone: DashboardTone;
}

export interface DashboardComparisonCard {
  label: string;
  current: string | number;
  previous: string | number;
  delta: number;
  deltaText: string;
  sparkline: string;
  tone: DashboardTone;
}

export interface DashboardActivityItem {
  id: string;
  title: string;
  meta: string;
  status: string;
  createdAt?: string | Date;
  tone: DashboardTone;
}

export interface DashboardActivityGroup {
  title: string;
  items: DashboardActivityItem[];
  empty: string;
  tone: DashboardTone;
}

export interface DashboardTopStack {
  stack: string;
  count: number;
}

export interface DashboardTopOrganization {
  _id?: string;
  id?: string;
  name: string;
  memberCount?: number;
  teamCount?: number;
  openJobs?: number;
  jobs?: number;
  matchesGenerated?: number;
}
