import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { DigestBudget, DigestPayload, Profile } from '../models/digest.models';

@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = '/api/v1';

  getTodayDigest(budget: DigestBudget): Observable<DigestPayload> {
    const params = new HttpParams().set('budget', budget);
    return this.http.get<DigestPayload>(`${this.baseUrl}/digest/today`, { params });
  }

  getDigest(date: string, budget: DigestBudget): Observable<DigestPayload> {
    const params = new HttpParams().set('budget', budget);
    return this.http.get<DigestPayload>(`${this.baseUrl}/digest/${date}`, { params });
  }

  getProfile(): Observable<Profile> {
    return this.http.get<Profile>(`${this.baseUrl}/profile`);
  }

  updateProfile(payload: Partial<Pick<Profile, 'name' | 'timezone' | 'language' | 'onboarded'>> & { categories?: Profile['categories']; llm?: Partial<Profile['llm']> }): Observable<Profile> {
    return this.http.put<Profile>(`${this.baseUrl}/profile`, payload);
  }

  getHealth(): Observable<unknown> {
    return this.http.get(`${this.baseUrl}/health`);
  }
}
