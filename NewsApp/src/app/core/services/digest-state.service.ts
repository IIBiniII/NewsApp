import { Injectable, PLATFORM_ID, computed, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { catchError, of, tap } from 'rxjs';
import { ApiService } from './api.service';
import { DigestBudget, DigestPayload } from '../models/digest.models';

const STORAGE_KEY = 'newsapp.lastDigest';
const BUDGET_KEY = 'newsapp.budget';

@Injectable({ providedIn: 'root' })
export class DigestStateService {
  private readonly api = inject(ApiService);
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));

  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly digest = signal<DigestPayload | null>(this.readCached());
  readonly budget = signal<DigestBudget>(this.readBudget());
  readonly offline = signal(this.browser ? !navigator.onLine : false);

  readonly itemCount = computed(() => this.digest()?.itemCount ?? 0);
  readonly sections = computed(() => this.digest()?.sections ?? []);

  constructor() {
    if (this.browser) {
      window.addEventListener('online', () => this.offline.set(false));
      window.addEventListener('offline', () => this.offline.set(true));
    }
  }

  loadToday(): void {
    this.loading.set(true);
    this.error.set(null);
    this.api
      .getTodayDigest(this.budget())
      .pipe(
        tap((digest) => {
          this.digest.set(digest);
          this.cache(digest);
          this.loading.set(false);
        }),
        catchError((err) => {
          this.loading.set(false);
          const cached = this.readCached();
          if (cached && cached.budget === this.budget()) {
            this.digest.set({ ...cached, stale: true });
            this.error.set('Mode hors ligne : affichage du dernier digest en cache.');
          } else {
            this.error.set(this.friendlyError(err));
          }
          return of(null);
        }),
      )
      .subscribe();
  }

  setBudget(budget: DigestBudget): void {
    if (budget === this.budget()) return;
    this.budget.set(budget);
    if (this.browser) localStorage.setItem(BUDGET_KEY, budget);
    this.loadToday();
  }

  private friendlyError(err: unknown): string {
    const status = (err as { status?: number })?.status;
    if (status === 404) {
      return "Aucun digest prêt pour aujourd'hui. Lance l'ingestion puis la génération du digest.";
    }
    if (status === 0) {
      return "Impossible de joindre l'API locale. Vérifie que le backend tourne sur la même machine.";
    }
    return 'Erreur lors du chargement du digest.';
  }

  private cache(digest: DigestPayload): void {
    if (!this.browser) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(digest));
    } catch {
      // ignore quota
    }
  }

  private readCached(): DigestPayload | null {
    if (!this.browser) return null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? (JSON.parse(raw) as DigestPayload) : null;
    } catch {
      return null;
    }
  }

  private readBudget(): DigestBudget {
    if (!this.browser) return 'short';
    const value = localStorage.getItem(BUDGET_KEY);
    return value === 'long' ? 'long' : 'short';
  }
}
