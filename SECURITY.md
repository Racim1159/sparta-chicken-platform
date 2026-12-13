# Sécurité

## Authentification
- Mots de passe hachés en **PBKDF2-SHA256** (100 000 itérations, sel aléatoire de 16 octets), comparaison à temps constant, calcul factice quand le compte n'existe pas (pas d'indice temporel).
- Politique : 10 caractères minimum, au moins une lettre et un chiffre.
- Sessions : jeton aléatoire de 256 bits dans un cookie `__Host-sc_session` **HttpOnly, Secure, SameSite=Lax** ; seule son empreinte SHA-256 est stockée. Clients : 30 jours glissants. Personnel : 12 heures.
- Changement ou réinitialisation de mot de passe, désactivation ou changement de rôle : révocation des sessions.
- Réinitialisation : jeton à usage unique valable 1 heure, réponse identique que le compte existe ou non.

## Requêtes
- **CSRF** : toute requête modifiante doit provenir de l'origine du site (en-tête `Origin`) et, si l'utilisateur est connecté, porter l'en-tête `X-CSRF-Token` lié à la session. Les webhooks sont exclus et vérifiés par signature.
- Validation de toutes les entrées avec Zod ; requêtes SQL exclusivement paramétrées.
- Limitation des tentatives (D1) : connexion par IP et par compte, inscription, mot de passe oublié, installation.
- Turnstile sur l'inscription, la connexion et les formulaires publics dès que `TURNSTILE_SECRET_KEY` est configuré.
- En-têtes : `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `Cache-Control: no-store` sur l'API.

## Autorisations
- Permissions par rôle vérifiées côté serveur sur chaque route.
- Hiérarchie : un rôle ne gère que des rôles inférieurs ; le dernier propriétaire ne peut être retiré.
- Un livreur n'a que `delivery.drive` : aucun accès aux finances, aux clients ni aux commandes non affectées.
- Un client n'accède qu'à ses propres données (requêtes filtrées par `user_id`) ; le suivi invité utilise un jeton aléatoire dont seule l'empreinte est stockée.

## Paiements
- Aucune donnée de carte ne transite par nos serveurs (Stripe Payment Element).
- Un paiement n'est confirmé que par un **webhook Stripe signé**, jamais par une redirection du navigateur.

## Secrets et données
- Secrets uniquement dans Cloudflare (`wrangler secret put`), jamais dans le dépôt (`.dev.vars` ignoré).
- Journal d'activité (`audit_logs`) des actions sensibles : connexions, échecs, personnel, consentements, remboursements, corrections de stock.
- Consentements marketing horodatés (LCAP / Loi 25) ; demande de suppression de compte enregistrée et traitée sous 30 jours.

## Signaler une vulnérabilité
Écrire au propriétaire du restaurant ; ne pas publier de détails avant correction.
