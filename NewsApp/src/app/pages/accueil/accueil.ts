import { Component, OnInit, signal } from '@angular/core';
import { Card } from '../../components/card/card';

@Component({
  selector: 'app-accueil',
  imports: [Card],
  templateUrl: './accueil.html',
  styleUrl: './accueil.css',
})


export class Accueil implements OnInit {
  news = signal<any[]>([]);

  async ngOnInit() {
    try {
      const response = await fetch('http://localhost:8002/news/tri');

      if (!response.ok) {
        throw new Error(`Erreur HTTP : ${response.status}`);
      }

      const data = await response.json();
      console.log(data);
      this.news.set(data);
    } catch (error) {
      console.error('Erreur lors de la récupération des news :', error);
    }
  }
}

