# Variables et secrets

Les **variables** non sensibles sont dans `wrangler.jsonc` (`vars`). Les **secrets** se définissent avec `npx wrangler secret put NOM` ou dans le tableau de bord (Worker › Settings › Variables and Secrets). Ils ne sont jamais écrits dans le dépôt. En local, utilisez `.dev.vars` (ignoré par git).

## Variables

| Nom | Rôle | Exemple |
|---|---|---|
| `APP_ENV` | `production`, `development` ou `test` | `production` |
| `PUBLIC_BASE_URL` | URL publique du site (liens dans les courriels, contrôle d'origine) | `https://spartachicken.ca` |
| `STORE_TIMEZONE` | fuseau horaire du restaurant | `America/Montreal` |
| `TURNSTILE_SITE_KEY` | clé publique Turnstile | `0x4AAAA…` |
| `STRIPE_PUBLISHABLE_KEY` | clé publique Stripe | `pk_test_…` |
| `EMAIL_FROM` | expéditeur des courriels (domaine vérifié chez Resend) | `Sparta Chicken <commandes@spartachicken.ca>` |
| `TWILIO_FROM` | numéro d'envoi des SMS | `+15145550000` |

## Secrets

| Nom | Obligatoire | Fonction concernée | Où l'obtenir |
|---|---|---|---|
| `SETUP_TOKEN` | à l'installation | création du compte propriétaire | valeur aléatoire que vous générez |
| `STRIPE_SECRET_KEY` | pour le paiement en ligne | paiements, remboursements | Stripe › Developers › API keys (`sk_test_` puis `sk_live_`) |
| `STRIPE_WEBHOOK_SECRET` | pour le paiement en ligne | confirmation des paiements | Stripe › Webhooks › endpoint `https://<domaine>/api/webhooks/stripe` |
| `RESEND_API_KEY` | pour les courriels | confirmations, réinitialisation de mot de passe, rappels | resend.com › API Keys |
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` | pour les SMS | notifications SMS | console.twilio.com |
| `GOOGLE_MAPS_API_KEY` | pour la livraison | géocodage, distance routière | Google Cloud › APIs (Geocoding, Routes) |
| `TURNSTILE_SECRET_KEY` | recommandé | protection anti-robot | Cloudflare › Turnstile |
| `AI_API_KEY` | facultatif | assistant client | fournisseur d'IA choisi |

Sans clé, la fonction correspondante est affichée « non configuré » dans Administration › Intégrations et n'est jamais simulée.
