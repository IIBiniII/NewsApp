import { Component } from '@angular/core';
import { Card } from '../../components/card/card';

@Component({
  selector: 'app-accueil',
  imports: [Card],
  templateUrl: './accueil.html',
  styleUrl: './accueil.css',
})


export class Accueil {}

try{
  const response = await fetch("http://localhost:8002/news");
  
  if (!response.ok) {
      throw new Error(`Erreur HTTP : ${response.status}`);
  }
  
  const news = await response.json();
  console.log(news);

}catch{
  console.log("Erreur")
}