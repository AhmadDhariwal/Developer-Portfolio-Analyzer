import { Injectable, Optional } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from '../../../shared/services/api.service';
import { RecruiterProfileCacheService } from '../../../shared/services/recruiter-profile-cache.service';

@Injectable({ providedIn: 'root' })
export class RecruiterHubService {
  constructor(
    private readonly api: ApiService,
    @Optional() private readonly profileCache?: RecruiterProfileCacheService,
  ) {}

  getDashboard(): Observable<any> {
    return this.api.getRecruiterHubDashboard();
  }

  getAnalytics(): Observable<any> {
    return this.api.getRecruiterHubAnalytics();
  }

  getActivity(params: Record<string, string | number> = {}): Observable<any> {
    return this.api.getRecruiterHubActivity(params);
  }

  getProfile(): Observable<any> {
    return this.profileCache ? this.profileCache.getProfile() : this.api.getRecruiterHubProfile();
  }

  updateProfile(payload: Record<string, unknown>): Observable<any> {
    return this.profileCache
      ? this.profileCache.updateProfile(payload)
      : this.api.updateRecruiterHubProfile(payload);
  }
}
