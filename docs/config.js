/**
 * Configuration des notifications Push natives de KléberMeal.
 *
 * Après le déploiement gratuit du Cloudflare Worker (dossier worker/),
 * collez simplement l'URL de votre Worker ci-dessous (ex: "https://klebermeal-push.xxx.workers.dev").
 * La clé publique VAPID est récupérée automatiquement sur /vapid-public-key.
 */
window.KLEBERMEAL_CONFIG = {
  pushApiUrl: "",
  vapidPublicKey: "",
  ntfyTopic: "",
};
