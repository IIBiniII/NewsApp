/**
 * Date locale au format YYYY-MM-DD.
 *
 * `toISOString()` renvoie la date UTC : autour de minuit (Europe/Paris), cela
 * peut produire un décalage d'un jour avec la date du digest et provoquer un
 * 404 sur `/api/v1/digest/today`. On utilise donc les getters locaux, alignés
 * sur le fuseau configuré par `TZ`.
 */
export function localDateString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
