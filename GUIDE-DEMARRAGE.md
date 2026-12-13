# Guide de démarrage — pour débutant

Ce guide explique **ce que vous devez faire vous-même**, clic par clic. Le code est prêt. Ce qui reste demande **vos** comptes, **vos** clés et **vos** décisions : je ne peux pas créer de comptes à votre place ni inventer de clés.

Comptez environ 2 heures la première fois. Faites les étapes **dans l'ordre**.

> 🔐 **Règle d'or.** Une clé secrète (elle commence souvent par `sk_`, `re_`, `whsec_`…) ne se colle **jamais** dans GitHub, dans un courriel ou dans une discussion. Elle se colle uniquement dans Cloudflare, à l'endroit indiqué ci-dessous.

---

## Étape 1 — Mettre le code sur GitHub (10 min)

1. Créez un compte gratuit sur **github.com** si vous n'en avez pas.
2. En haut à droite, cliquez **+** puis **New repository**.
3. Pour **Repository name**, écrivez `sparta-chicken-platform`. Choisissez **Private**. Ne cochez **rien** d'autre, puis cliquez **Create repository**.
4. Dans Claude (cette conversation), connectez GitHub. Pour cela, ouvrez **claude.ai/customize/connectors**, cliquez **GitHub**, puis **Connect**, et autorisez l'accès au dépôt `sparta-chicken-platform`.
5. Écrivez-moi : « GitHub est connecté ». J'enverrai alors le code dans le dépôt.

## Étape 2 — Créer le compte Cloudflare et les ressources (20 min)

1. Créez un compte gratuit sur **dash.cloudflare.com**.
2. **La base de données :**
   1. Dans le menu de gauche, cliquez **Stockage et bases de données › D1**, puis **Créer**.
   2. Pour le nom, écrivez exactement `sparta-chicken-db`, puis cliquez **Créer**.
   3. Sur la page de la base, copiez l'**ID de la base de données**. C'est une longue suite de lettres et de chiffres.
3. **Le stockage des photos et vidéos :**
   1. Cliquez **R2 › Créer un compartiment**.
   2. Pour le nom, écrivez exactement `sparta-chicken-media`. R2 peut demander d'ajouter une carte de paiement ; l'offre gratuite suffit pour démarrer.
4. **La file de tâches** (courriels, rappels) :
   1. Cliquez **Stockage et bases de données › Queues › Créer**.
   2. Pour le nom, écrivez exactement `sparta-chicken-jobs`.
5. **Brancher le code à votre base :**
   1. Dans GitHub, ouvrez le fichier `wrangler.jsonc`, puis cliquez le crayon ✏️ pour le modifier.
   2. Remplacez `REMPLACER_PAR_ID_D1` par l'ID copié en 2.3.
   3. Remplacez l'adresse `PUBLIC_BASE_URL` par l'adresse de votre site. Si vous ne la connaissez pas encore, mettez-la à jour après l'étape 3.
   4. Cliquez **Commit changes**.

   Tant que ce remplacement n'est pas fait, la mise en ligne s'arrête volontairement. C'est une protection : le site ne se branche jamais par erreur sur une ancienne base.

## Étape 3 — Mettre le site en ligne (15 min)

1. Dans Cloudflare, cliquez **Workers et Pages › Créer › Importer un dépôt**. Choisissez GitHub, puis `sparta-chicken-platform`.
2. Renseignez deux commandes :
   - **Commande de build :** `npm ci`
   - **Commande de déploiement :** `npm run deploy`

   Cette commande crée les tables de la base, puis publie le site. Elle n'efface jamais de données.
3. Cliquez **Enregistrer et déployer**. Après quelques minutes, Cloudflare affiche l'adresse du site, par exemple `sparta-chicken-platform.votre-nom.workers.dev`.
4. Pour votre propre nom de domaine : allez dans **Paramètres › Domaines et routes**, puis ajoutez-le.

## Étape 4 — Le premier secret et votre compte propriétaire (5 min)

1. Dans Cloudflare, ouvrez **Workers › sparta-chicken-platform › Paramètres › Variables et secrets**, puis cliquez **Ajouter**.
2. Remplissez le secret :
   - **Type :** Secret
   - **Nom :** `SETUP_TOKEN`
   - **Valeur :** une phrase longue que vous inventez, par exemple `MonRestaurant-Sherbrooke-2026-xk92`. Notez-la sur papier.
3. Cliquez **Déployer**.
4. Ouvrez `https://votre-site/installation`. Entrez cette phrase, puis votre nom, votre courriel et un mot de passe solide.

   Cette page ne fonctionne **qu'une seule fois**.
5. Vous arrivez dans **l'administration**. Ouvrez **Démarrage guidé** : une liste vous montre ce qui reste à faire. Une étape n'est cochée que si la vérification réelle a réussi.

## Étape 5 — Remplir votre restaurant (30 à 60 min, dans l'administration)

1. **Paramètres › Identité :** téléphone et courriel public.
2. **Paramètres › Adresse :** ajoutez le code postal. Le bouton « Positionner sur la carte » marchera après l'étape 6 (Google Maps).
3. **Horaires et capacité :** les heures d'ouverture du restaurant, du ramassage et de la livraison.
4. **Menu et produits :**
   1. Créez vos catégories.
   2. Créez vos produits avec **vos vrais prix**.
   3. Pour chaque produit, ajoutez la photo, les calories (et protéines, glucides, lipides) et les allergènes.
   4. Ajoutez les options payantes, comme les sauces et les suppléments.

   Aucun produit ni prix n'a été inventé pour vous.
5. **Pages et image de marque :**
   - Téléversez votre logo, votre vidéo d'accueil (MP4) et une image de remplacement.
   - Écrivez puis publiez vos pages : confidentialité, conditions, remboursements, allergènes, FAQ. Faites-les relire si possible.
6. **Équipe :** créez un compte pour chaque employé avec le bon rôle (cuisine, livreur, gérant…).
   - Un livreur ne voit jamais les finances.
   - La cuisine ne voit pas les paiements par carte tant qu'ils ne sont pas confirmés.

## Étape 6 — Brancher les services externes (une clé = un secret Cloudflare)

Pour chaque service :

1. Créez le compte sur le site du service.
2. Copiez la clé.
3. Collez-la dans **Cloudflare › Workers › sparta-chicken-platform › Paramètres › Variables et secrets**, avec **exactement** le nom indiqué.
4. Cliquez **Déployer**.
5. Dans votre administration, ouvrez **Intégrations**, puis cliquez **Tester la connexion**.

| Service | À quoi ça sert | Où obtenir la clé | Nom du secret dans Cloudflare |
|---|---|---|---|
| **Google Maps** | Vérifier les adresses et calculer la distance de livraison (sans lui, seul le ramassage est possible) | console.cloud.google.com : créez un projet, activez **Geocoding API** et **Routes API**, puis **Identifiants › Créer une clé API** | `GOOGLE_MAPS_API_KEY` |
| **Resend** | Courriels de confirmation, de suivi et de réinitialisation | resend.com : vérifiez votre domaine, puis **API Keys › Create** | `RESEND_API_KEY` (et la variable `EMAIL_FROM`, par ex. `Sparta Chicken <commandes@votredomaine.ca>`) |
| **Twilio** (facultatif) | SMS de suivi | twilio.com : achetez un numéro canadien | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` (et la variable `TWILIO_FROM` = votre numéro) |
| **Cloudflare Turnstile** (recommandé) | Bloquer les robots sur les formulaires | Cloudflare › Turnstile › Ajouter un site | `TURNSTILE_SECRET_KEY` (et la variable `TURNSTILE_SITE_KEY`) |
| **Stripe** | Paiement par carte | dashboard.stripe.com, **en mode Test d'abord** : **Développeurs › Clés API** | `STRIPE_SECRET_KEY` (`sk_test_…`) et la variable `STRIPE_PUBLISHABLE_KEY` (`pk_test_…`) |

Après Google Maps, retournez dans **Paramètres › Adresse** et cliquez **Positionner le restaurant sur la carte**.

### Stripe — étapes à suivre absolument dans cet ordre

1. Dans Stripe, en **mode Test**, ouvrez **Développeurs › Webhooks › Ajouter un point de terminaison**.
   - **Adresse :** `https://votre-site/api/webhooks/stripe`
   - **Événements :** `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refund.updated`
2. Copiez le **secret de signature** (`whsec_…`) dans le secret Cloudflare `STRIPE_WEBHOOK_SECRET`.
3. Dans l'administration, ouvrez **Paramètres › Paiements**, puis cochez « Carte bancaire ».
4. Passez une vraie commande sur votre site avec la carte de test `4242 4242 4242 4242` (date future, n'importe quel code).
5. Vérifiez trois choses :
   - la commande apparaît en cuisine **seulement après** le paiement ;
   - le suivi affiche « Paiement confirmé » ;
   - le remboursement fonctionne (Administration › Commandes › Rembourser).
6. **Seulement ensuite**, refaites les étapes 1 et 2 en **mode réel** (clés `sk_live_…`, `pk_live_…` et nouveau webhook).

## Étape 7 — Ouvrir

1. Faites une commande complète vous-même, avec la cuisine sur une tablette (`/restaurant`) et un livreur sur un téléphone (`/livreur`).
2. Activez les réservations (Paramètres › Réservations) et le programme de fidélité (Paramètres › Fidélité) quand vous êtes prêt.
3. L'assistant du site est désactivé par défaut. Activez-le dans Paramètres › Assistant si vous le souhaitez ; il répond uniquement avec les vraies informations du restaurant.

---

### Adresses utiles une fois en ligne
- Site client : `/`
- Administration : `/admin`
- Écran cuisine : `/restaurant` (« Activer le son » pour l'alerte des nouvelles commandes)
- Espace livreur : `/livreur`
- État du service : `/etat`

### En cas de problème
- **Administration › Intégrations** montre l'état réel de chaque service et le message d'erreur exact.
- **Administration › Journal** montre les notifications en échec, avec un bouton « Réessayer ».
- Écrivez-moi le message d'erreur exact (sans jamais coller de clé secrète) : je vous aiderai.
