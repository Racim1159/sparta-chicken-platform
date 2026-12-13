# Installation

Prérequis : Node.js 22, un compte Cloudflare, un compte GitHub.

## 1. Dépôt GitHub

1. Sur GitHub, créez un dépôt **vide** nommé `sparta-chicken-platform` (sans README ni licence).
2. Poussez ce projet :
   ```bash
   git remote add origin https://github.com/<votre-compte>/sparta-chicken-platform.git
   git push -u origin main
   ```

## 2. Connexion Cloudflare en ligne de commande

```bash
npm install
npx wrangler login
```

## 3. Créer la base D1

```bash
npx wrangler d1 create sparta-chicken-db
```

Copiez l'identifiant `database_id` affiché et remplacez `REMPLACER_PAR_ID_D1` dans `wrangler.jsonc`. Validez et poussez ce changement : l'identifiant n'est pas un secret.

> Le script `npm run deploy` refuse de déployer tant que cet identifiant n'est pas renseigné. Aucun identifiant n'est inventé.

## 4. Créer le stockage R2 et la file d'attente

Activez R2 dans le tableau de bord Cloudflare (R2 › Overview), puis :

```bash
npx wrangler r2 bucket create sparta-chicken-media
npx wrangler queues create sparta-chicken-jobs
```

## 5. Appliquer les migrations

```bash
npm run db:migrate:remote
```

## 6. Définir les secrets

Au minimum :

```bash
npx wrangler secret put SETUP_TOKEN        # longue valeur aléatoire, ex. : openssl rand -base64 32
```

Les autres secrets (Stripe, Resend, Twilio, Google Maps, Turnstile) sont décrits dans [ENVIRONMENT.md](ENVIRONMENT.md). Ils peuvent être ajoutés plus tard ; les fonctions concernées restent marquées « non configuré ».

## 7. Premier déploiement

```bash
npm run deploy
```

Puis renseignez la variable `PUBLIC_BASE_URL` (ex. `https://sparta-chicken-platform.<compte>.workers.dev` ou votre domaine) dans `wrangler.jsonc` et redéployez.

## 8. Créer le compte propriétaire

Une seule fois, avec le `SETUP_TOKEN` choisi :

```bash
curl -X POST https://<votre-domaine>/api/setup/owner \
  -H "Content-Type: application/json" -H "Origin: https://<votre-domaine>" \
  -d '{"setupToken":"<SETUP_TOKEN>","email":"vous@exemple.ca","password":"<mot de passe fort>","firstName":"Prénom","lastName":"Nom"}'
```

(Une page d'installation guidée sera fournie avec l'interface d'administration.) Une fois le propriétaire créé, la route refuse toute nouvelle création. Vous pouvez ensuite supprimer le secret : `npx wrangler secret delete SETUP_TOKEN`.

## 9. Configuration commerciale

Dans l'administration : horaires d'ouverture, menu et prix, valeurs nutritionnelles, zones de livraison, tables, moyens de paiement, textes légaux. Aucune de ces informations n'est pré-remplie avec des valeurs inventées ; seules les données fournies (adresse 405 rue Sherbrooke Est, rayon 15 km, frais 6,99 $, TPS/TVQ du Québec) sont initialisées.

## Développement local

```bash
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```
