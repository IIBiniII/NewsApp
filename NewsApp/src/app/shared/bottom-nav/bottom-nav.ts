import { Component } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';

@Component({
  selector: 'app-bottom-nav',
  imports: [RouterLink, RouterLinkActive],
  template: `
    <nav class="bottom-nav" aria-label="Navigation principale">
      <a routerLink="/" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }">
        <span class="icon">◉</span><span class="label">Aujourd’hui</span>
      </a>
      <a routerLink="/profil" routerLinkActive="active">
        <span class="icon">⚙</span><span class="label">Profil</span>
      </a>
    </nav>
  `,
  styles: [`
    .bottom-nav {
      position: fixed; left: 0; right: 0; bottom: 0; height: 72px;
      background: rgba(15,19,24,0.94); backdrop-filter: blur(10px);
      border-top: 1px solid #2a3340; display:flex; justify-content:center; gap:8px; padding: 8px 16px calc(8px + env(safe-area-inset-bottom));
      z-index: 20;
    }
    a {
      flex:1; max-width: 220px; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:4px;
      color:#97a4b3; text-decoration:none; border-radius:14px; font-size:12px; font-weight:600;
    }
    a.active { color:#f3f6fa; background:#1a2029; }
    .icon { font-size:18px; line-height:1; }
  `],
})
export class BottomNav {}
