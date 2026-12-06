import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../../core/services/api.service';
import { Profile } from '../../core/models/digest.models';

@Component({
  selector: 'app-profil',
  imports: [FormsModule],
  templateUrl: './profil.html',
  styleUrl: './profil.css',
})
export class Profil implements OnInit {
  private readonly api = inject(ApiService);
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly saved = signal(false);
  readonly error = signal<string | null>(null);
  readonly profile = signal<Profile | null>(null);

  ngOnInit(): void {
    this.api.getProfile().subscribe({
      next: (profile) => { this.profile.set(profile); this.loading.set(false); },
      error: () => { this.error.set("Impossible de charger le profil local."); this.loading.set(false); },
    });
  }

  updateLevel(category: string, level: number): void {
    const p = this.profile();
    if (!p) return;
    this.profile.set({
      ...p,
      categories: p.categories.map((c) => c.category === category ? { ...c, level } : c),
    });
  }

  toggleCategory(category: string): void {
    const p = this.profile();
    if (!p) return;
    this.profile.set({
      ...p,
      categories: p.categories.map((c) => c.category === category ? { ...c, enabled: !c.enabled } : c),
    });
  }

  save(): void {
    const p = this.profile();
    if (!p) return;
    this.saving.set(true);
    this.saved.set(false);
    this.error.set(null);
    this.api.updateProfile({ name: p.name, categories: p.categories }).subscribe({
      next: (updated) => { this.profile.set(updated); this.saving.set(false); this.saved.set(true); setTimeout(() => this.saved.set(false), 2000); },
      error: () => { this.error.set('Sauvegarde impossible.'); this.saving.set(false); },
    });
  }

  label(category: string): string {
    const map: Record<string, string> = { tech: 'Tech & dev', ai: 'IA', cyber: 'Cyber', france: 'France', world: 'Monde', economy: 'Économie', science: 'Science' };
    return map[category] ?? category;
  }
}
