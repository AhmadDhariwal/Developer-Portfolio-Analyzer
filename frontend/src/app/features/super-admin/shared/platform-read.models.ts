export interface OrganizationDirectoryPage {
  records: {
    _id: string;
    name: string;
    isActive: boolean;
    hasDirectOrganizationMembership?: boolean;
    directOrganizationMembershipStatus?: 'active' | 'invited' | 'disabled' | null;
  }[];
  page: number;
  total: number;
  totalPages: number;
}

export interface OrganizationDetail {
  organization: {
    _id: string;
    name: string;
    slug: string;
    description: string;
    industry: string;
    isSuspended: boolean;
    createdAt: string;
    ownerId?: { _id: string; name?: string } | null;
  };
  teams: OrganizationDirectoryPage;
  admins: OrganizationDirectoryPage;
  recruiters: OrganizationDirectoryPage;
  statistics: { openJobs: number };
}

export interface PlatformActivityPage {
  logs: { _id: string; action: string; method: string; statusCode: number; timestamp: string }[];
  page: number;
  total: number;
  totalPages: number;
}
