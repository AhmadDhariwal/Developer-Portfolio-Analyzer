import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, forkJoin, map, catchError, of } from 'rxjs';
import { environment } from '../../../../environments/environment';
import { readPlatformDirectory } from './platform-directory-pages';
import {
  OrganizationDetail,
  PlatformActivityPage,
  PlatformCapacityResponse,
  PlatformSecuritySummary,
  PlatformSystemHealth,
} from './platform-read.models';

@Injectable({ providedIn: 'root' })
export class SuperAdminService {
  private readonly base = `${environment.apiBaseUrl}/super-admin`;

  constructor(private readonly http: HttpClient) {}

  getDashboard(): Observable<any> {
    return this.http.get(`${this.base}/dashboard`);
  }

  getDashboardBundle(params: Record<string, string> = {}): Observable<any> {
    return forkJoin({
      dashboard: this.getDashboard(),
      analytics: this.getAnalytics(params).pipe(catchError(() => of({ unavailable: true }))),
      health: this.getSystemHealth().pipe(catchError(() => of({ unavailable: true }))),
    });
  }

  getCapacity(params: Record<string, string | number> = {}): Observable<PlatformCapacityResponse> {
    return this.http.get<PlatformCapacityResponse>(`${this.base}/capacity`, { params });
  }

  getSecuritySummary(
    params: Record<string, string | number> = {},
  ): Observable<PlatformSecuritySummary> {
    return this.http.get<PlatformSecuritySummary>(`${this.base}/security-summary`, { params });
  }

  getSystemHealth(): Observable<PlatformSystemHealth> {
    return this.http.get<PlatformSystemHealth>(`${this.base}/health`);
  }

  getMetrics(): Observable<any> {
    return this.http.get(`${this.base}/metrics`);
  }

  getAnalytics(params: Record<string, string> = {}): Observable<any> {
    return this.http.get(`${this.base}/analytics`, { params });
  }

  getOrganizations(params: Record<string, string> = {}): Observable<any> {
    return this.http.get(`${this.base}/organizations`, { params });
  }

  getOrganizationOptions(): Observable<any[]> {
    return readPlatformDirectory<any>((params) =>
      this.getOrganizations(params).pipe(
        map((page) => ({ items: page.organizations || [], totalPages: page.totalPages })),
      ),
    );
  }

  getTeamOptions(): Observable<any[]> {
    return readPlatformDirectory<any>((params) =>
      this.getTeams(params).pipe(
        map((page) => ({ items: page.teams || [], totalPages: page.totalPages })),
      ),
    );
  }

  getOrganizationDetail(
    id: string,
    params: Record<string, number> = {},
  ): Observable<OrganizationDetail> {
    return this.http.get<OrganizationDetail>(
      `${this.base}/organizations/${encodeURIComponent(id)}`,
      { params },
    );
  }

  getPlatformActivity(params: Record<string, string | number>): Observable<PlatformActivityPage> {
    return this.http.get<PlatformActivityPage>(`${this.base}/activity-logs`, { params });
  }

  suspendOrganization(id: string): Observable<any> {
    return this.http.patch(`${this.base}/organizations/${id}/suspend`, {});
  }

  activateOrganization(id: string): Observable<any> {
    return this.http.patch(`${this.base}/organizations/${id}/activate`, {});
  }

  getAdmins(params: Record<string, string> = {}): Observable<any> {
    return this.http.get(`${this.base}/admins`, { params });
  }

  getRecruiters(params: Record<string, string> = {}): Observable<any> {
    return this.http.get(`${this.base}/recruiters`, { params });
  }

  getDevelopers(params: Record<string, string> = {}): Observable<any> {
    return this.http.get(`${this.base}/developers`, { params });
  }

  getTeams(params: Record<string, string> = {}): Observable<any> {
    return this.http.get(`${this.base}/teams`, { params });
  }

  toggleUserActive(id: string): Observable<any> {
    return this.http.patch(`${this.base}/users/${id}/toggle-active`, {});
  }

  getUserDetails(id: string): Observable<any> {
    return this.http.get(`${this.base}/users/${id}`);
  }

  createUser(payload: Record<string, any>): Observable<any> {
    return this.http.post(`${this.base}/users`, payload);
  }

  updateUser(id: string, payload: Record<string, any>): Observable<any> {
    return this.http.patch(`${this.base}/users/${id}`, payload);
  }

  getSettings(): Observable<any> {
    return this.http.get(`${this.base}/settings`);
  }

  updateSettings(payload: Record<string, any>): Observable<any> {
    return this.http.put(`${this.base}/settings`, payload);
  }

  deleteUser(id: string): Observable<any> {
    return this.http.delete(`${this.base}/users/${encodeURIComponent(id)}`);
  }

  getRecruiterAnalytics(recruiterId: string): Observable<any> {
    return this.http.get(`${this.base}/recruiters/${recruiterId}/analytics`);
  }

  assignTeamToRecruiter(recruiterId: string, teamId: string): Observable<any> {
    return this.http.post(`${this.base}/recruiters/${recruiterId}/teams`, { teamId });
  }

  removeRecruiterTeam(recruiterId: string, teamId: string): Observable<any> {
    return this.http.delete(`${this.base}/recruiters/${recruiterId}/teams/${teamId}`);
  }
}
