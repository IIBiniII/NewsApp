import { Component, OnInit, inject } from '@angular/core';
import { DatePipe } from '@angular/common';
import { DigestStateService } from '../../core/services/digest-state.service';
import { DigestItem } from '../../core/models/digest.models';

@Component({
  selector: 'app-aujourdhui',
  imports: [DatePipe],
  templateUrl: './aujourdhui.html',
  styleUrl: './aujourdhui.css',
})
export class Aujourdhui implements OnInit {
  readonly state = inject(DigestStateService);
  readonly today = localDateString();

  ngOnInit(): void {
    this.state.loadToday();
  }

  setBudget(budget: 'short' | 'long'): void {
    this.state.setBudget(budget);
  }

  trackSection = (_: number, section: { id: string }) => section.id;
  trackItem = (_: number, item: DigestItem) => item.storyId;

  impactDots(impact: number): string[] {
    return Array.from({ length: 5 }, (_, i) =>
      i < Math.max(0, Math.min(5, impact)) ? 'full' : 'empty',
    );
  }

  readingMinutes(item: DigestItem): number {
    const words =
      (item.summary?.tldr?.split(/\s+/).length ?? 20) +
      (item.summary?.keyPoints?.join(' ').split(/\s+/).length ?? 0);
    return Math.max(1, Math.round(words / 180));
  }

  formatCategory(category: string | null): string {
    const map: Record<string, string> = {
      tech: 'Tech',
      ai: 'IA',
      cyber: 'Cyber',
      france: 'France',
      world: 'Monde',
      economy: 'Éco',
      science: 'Science',
    };
    return category ? (map[category] ?? category) : 'Actu';
  }
}

/** Date locale (pas UTC) au format YYYY-MM-DD, alignée sur le backend. */
function localDateString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
