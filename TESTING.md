# Tests

Les tests s'exécutent **dans le runtime Cloudflare Workers** (Miniflare via `@cloudflare/vitest-plugin`) avec une vraie base D1 locale : toutes les migrations sont appliquées, et la base est remise à zéro avant chaque test.

```bash
npm test            # tous les tests
npm run test:watch  # mode surveillance
npm run typecheck   # vérification TypeScript
```

## Couverture actuelle (41 tests serveur)

| Fichier | Vérifie |
|---|---|
| `test/auth.test.ts` (17) | hachage, politique de mot de passe, données de référence (aucune donnée inventée), installation unique du propriétaire, inscription, connexion, déconnexion, profil, adresses et isolation entre clients, réinitialisation à usage unique, contrôle d'origine, CSRF, limitation des tentatives, cookie HttpOnly/SameSite, permissions et hiérarchie des rôles, révocation des sessions, santé D1 |
| `test/orders.test.ts` (15) | menu réel, prix et calories recalculés par le serveur, TPS/TVQ, coupons, livraison (rayon, frais), créneaux et capacité (surréservation impossible), stock (vente impossible refusée), idempotence, transitions de statut, **scénario de référence : commande à 9 h pour une livraison à 19 h** (créneau réservé, rappel, lancement en cuisine une seule fois à l'heure calculée, livreur, livraison, encaissement, fin automatique), changement d'heure |
| `test/features.test.ts` (9) | paiement Stripe (commande invisible en cuisine tant que le webhook signé n'est pas reçu, signature refusée, idempotence, remboursement), réservations, avis vérifiés, fidélité, finances, notifications, assistant, intégrations (« opérationnel » seulement après un test réel) |

## Test de bout en bout dans un vrai navigateur

`scripts/e2e-navigateur.cjs` pilote Chromium (Playwright) sur le site complet, contre une base locale **vide** :
création du compte propriétaire, démarrage guidé, création d'une catégorie et d'un produit (prix, nutrition, option payante avec calories),
horaires, toutes les sections de l'administration, menu public, prix et calories en direct, panier, commande immédiate au ramassage,
commande programmée (calendrier et créneau), écran cuisine (colonne « Programmées », accepter → préparer → prête → remise),
suivi client jusqu'à « Terminée », liste des commandes programmées, espace livreur, arabe (RTL) et téléphone (iPhone 13). Le script échoue si la console du navigateur affiche une erreur.

```bash
npm run dev                                   # terminal 1 (base locale vide, SETUP_TOKEN dans .dev.vars)
SETUP_TOKEN=la-valeur-de-.dev.vars npm run test:e2e   # terminal 2 ; captures d'écran dans e2e-captures/
```

Non couvert automatiquement (exige vos vrais comptes) : livraison avec vérification d'adresse Google Maps, paiement Stripe Payment Element dans le navigateur, envois réels Resend/Twilio, Turnstile. Ces parties se vérifient en production avec les boutons « Tester la connexion » (Administration › Intégrations) et une commande de test (carte 4242 4242 4242 4242 en mode test).

## Conventions
- Un test = un comportement observable via l'API, comme le ferait un navigateur (cookie et jeton CSRF gérés par `test/helpers.ts`).
- Aucun appel réseau réel vers Stripe, Resend, Twilio ou Google pendant les tests : les intégrations sont testées avec des réponses enregistrées et, en production, par le bouton « Tester la connexion » de l'administration.
