import { Routes } from '@angular/router';
import { Aujourdhui } from './pages/aujourdhui/aujourdhui';
import { Profil } from './pages/profil/profil';

export const routes: Routes = [
  { path: '', component: Aujourdhui, title: "Aujourd'hui — NewsApp" },
  { path: 'profil', component: Profil, title: 'Profil — NewsApp' },
  { path: '**', redirectTo: '' },
];
