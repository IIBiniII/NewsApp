import { Component } from '@angular/core';

@Component({
  selector: 'app-accueil',
  imports: [],
  templateUrl: './accueil.html',
  styleUrl: './accueil.css',
})


export class Accueil {}

const response = await fetch("http://localhost:8002/news");

if (!response.ok) {
    throw new Error(`Erreur HTTP : ${response.status}`);
}

const news = await response.json();
console.log(news);