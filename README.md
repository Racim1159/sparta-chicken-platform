# Sparta Chicken — plateforme de restauration

Plateforme complète pour un restaurant de poulet halal premium à Montréal : site public, commande immédiate et programmée, livraison, réservation, cuisine, livreurs, fidélité, stocks, nutrition, finances et administration.

**Technologies** : Cloudflare Workers (Hono), D1, R2, Queues, Cron Triggers, Turnstile · TypeScript · tests Vitest exécutés dans le runtime Workers (Miniflare).

> 👉 **Débutant ? Commencez par [GUIDE-DEMARRAGE.md](GUIDE-DEMARRAGE.md)** : ce que vous devez faire vous-même, étape par étape.

## État d'avancement

| Phase | Contenu | État |
|---|---|---|
| 1 | Architecture, infrastructure, configuration Cloudflare, CI, documentation | ✅ terminé |
| 2 | Base de données D1 (schéma complet), authentification, rôles et permissions, sécurité | ✅ terminé |
| 3 | Site public et identité visuelle | ✅ terminé |
| 4 | Menu, produits, nutrition | ✅ terminé |
| 5 | Panier et commandes | ✅ terminé |
| 6 | Commandes programmées | ✅ terminé |
| 7 | Livraison | ✅ terminé |
| 8 | Administration | ✅ terminé |
| 9 | Cuisine et livreurs | ✅ terminé |
| 10 | Stripe | ✅ terminé |
| 11 | Réservations et avis | ✅ terminé |
| 12 | Fidélité et marketing | ✅ terminé |
| 13 | Finances et stocks | ✅ terminé |
| 14 | Notifications et intégrations | ✅ terminé |
| 15 | Sécurité, tests de bout en bout, lancement | ✅ code terminé — le lancement dépend de vos comptes (voir GUIDE-DEMARRAGE.md) |

Une fonctionnalité n'est marquée terminée que lorsqu'elle est reliée à D1, validée côté serveur, protégée par les permissions et couverte par des tests.

## Démarrage rapide

```bash
npm install
cp .dev.vars.example .dev.vars        # puis renseigner SETUP_TOKEN
npm run db:migrate:local
npm run dev                            # http://localhost:8787
npm test
```

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) — conception générale
- [INSTALLATION.md](INSTALLATION.md) — création des ressources Cloudflare et du compte propriétaire
- [DEPLOYMENT.md](DEPLOYMENT.md) — déploiement automatique depuis GitHub
- [ENVIRONMENT.md](ENVIRONMENT.md) — variables et secrets
- [DATABASE.md](DATABASE.md) — schéma, migrations, sauvegardes
- [SECURITY.md](SECURITY.md) — mesures de sécurité
- [TESTING.md](TESTING.md) — stratégie et exécution des tests

## Interface

Fichiers statiques sans étape de compilation dans `public/` (modules JavaScript natifs) : `assets/site.js` (site public FR/EN/AR avec RTL), `assets/admin.js` (/admin), `assets/ops.js` (/restaurant et /livreur), `assets/core.js` (API, routeur, sécurité), `assets/i18n.js`, `assets/styles.css`. Polices Cinzel, Jost et Cairo auto-hébergées (licence SIL Open Font License). En-têtes de sécurité (CSP stricte) dans `public/_headers`.
