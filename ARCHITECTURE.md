# Architecture

## Vue d'ensemble

```
Navigateur (site public, /admin, /restaurant, /livreur)
        │  HTTPS
        ▼
Cloudflare Worker « sparta-chicken-platform »
  ├─ Static Assets  → fichiers de l'interface (public/)
  ├─ /api/*         → API Hono (validation Zod, sessions, permissions)
  ├─ scheduled()    → Cron : commandes programmées, rappels, relances, purge
  └─ queue()        → File « sparta-chicken-jobs » : envoi des notifications, traitements asynchrones
        │
        ├─ D1  « sparta-chicken-db »     source de vérité unique
        ├─ R2  « sparta-chicken-media »  photos, logo, vidéo, reçus
        └─ Services externes (si configurés) : Stripe, Resend, Twilio, Google Maps, Turnstile, IA
```

Un seul Worker sert l'interface et l'API : un seul déploiement, aucune configuration CORS, cookies de session sur le même domaine.

## Principes

1. **D1 est la source de vérité.** Aucun état métier n'est conservé uniquement dans le navigateur. Une commande n'est affichée comme enregistrée qu'après la réponse du serveur.
2. **Le serveur recalcule tout.** Prix, options, taxes (TPS 5 %, TVQ 9,975 %, configurables), frais de livraison, réductions et calories sont recalculés côté serveur à partir de D1. Le navigateur n'envoie que des identifiants et des quantités.
3. **Montants en cents entiers** (CAD), jamais en nombres à virgule.
4. **Heure de Montréal.** Les instants sont stockés en UTC (ms) ; les créneaux de service sont aussi stockés en date/heure locales `America/Montreal` pour gérer correctement les changements d'heure.
5. **Idempotence.** Commandes, paiements, webhooks, points de fidélité, déductions de stock et notifications possèdent des clés d'unicité en base : une double soumission ne crée jamais de doublon.
6. **Rien n'est simulé.** Une intégration sans clé affiche « non configuré » ; aucun faux paiement, faux GPS, faux avis ni fausse statistique.

## Organisation du code

```
src/
  index.ts          point d'entrée (fetch, scheduled, queue)
  app.ts            application Hono, en-têtes de sécurité, montage des routes
  env.ts            types des liaisons Cloudflare et de la session
  auth/             mots de passe (PBKDF2), sessions, middleware CSRF/permissions
  lib/              accès D1, erreurs, validation, limitation, audit, paramètres, Turnstile
  routes/           routes API par domaine
  services/         logique métier réutilisable (notifications, tarification, créneaux…)
migrations/         migrations D1 versionnées
public/             interface (fichiers statiques)
test/               tests exécutés dans le runtime Workers
```

## Temps réel

Les écrans cuisine, administration, livreur et suivi client interrogent l'API toutes les quelques secondes avec un curseur (`since=<horodatage>`) : seules les modifications sont renvoyées. Ce choix est fiable sur réseau mobile, se reconnecte automatiquement et ne nécessite aucun service supplémentaire. Le passage aux WebSockets via Durable Objects reste possible sans changer le modèle de données (table `order_events`).

## Rôles

| Rôle | Rang | Accès principal |
|---|---|---|
| Propriétaire | 100 | tout |
| Administrateur | 90 | tout sauf la gestion de la sécurité |
| Responsable | 70 | opérations, menu, stocks, clients, avis, rapports (pas les finances ni le personnel) |
| Responsable livraison | 50 | livraisons et affectations |
| Employé restaurant | 30 | commandes, cuisine, réservations |
| Cuisine | 20 | écran de cuisine |
| Livreur | 10 | ses propres livraisons uniquement |

Un membre du personnel ne peut gérer que des rôles de rang inférieur au sien ; le dernier propriétaire actif ne peut pas être retiré.
