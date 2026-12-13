# Base de données (Cloudflare D1)

## Conventions

- Identifiants `TEXT` (UUID préfixé : `usr_`, `ord_`…).
- Instants en `INTEGER` (millisecondes UTC). Dates et heures de service en texte local (`YYYY-MM-DD`, `HH:MM`, fuseau `America/Montreal`).
- Montants en **cents** (`INTEGER`). Coûts unitaires d'ingrédients en micro-dollars.
- Taux de taxes en millièmes de pour cent (`5000` = 5 %, `9975` = 9,975 %). Réductions de coupons en points de base (`1000` = 10 %).
- Suppression logique (`deleted_at`, `status`) pour les données métier.

## Migrations

Fichiers versionnés dans `migrations/`, appliqués dans l'ordre et une seule fois (table `d1_migrations`).

| Fichier | Contenu |
|---|---|
| `0001_schema.sql` | toutes les tables, clés étrangères, index et contraintes |
| `0002_reference_data.sql` | rôles, permissions, allergènes prioritaires (Santé Canada), catégories initiales, paramètres fournis |

Règles :
- Ne jamais modifier une migration déjà appliquée en production : créer un nouveau fichier `NNNN_description.sql`.
- Une migration ne supprime jamais de données (`DROP`/`DELETE` interdits sur des données métier). Pour retirer une colonne, la rendre inutilisée puis la documenter.
- Les fichiers de données de référence portent le suffixe `_data` (utilisé par les tests).

Créer une migration : `npx wrangler d1 migrations create DB description`.

## Tables

| Domaine | Tables |
|---|---|
| Identité | `users`, `customers`, `customer_addresses`, `staff`, `roles`, `permissions`, `role_permissions`, `sessions`, `password_resets`, `rate_limits`, `idempotency_keys` |
| Paramètres | `store_settings`, `opening_hours`, `schedule_exceptions`, `content_pages`, `media`, `integration_checks` |
| Menu | `categories`, `products`, `product_options`, `product_option_values`, `nutrition_facts`, `allergens`, `product_allergens`, `option_value_allergens` |
| Stocks | `ingredients`, `inventory`, `inventory_movements`, `recipes`, `suppliers` |
| Commandes | `carts`, `orders`, `order_items`, `order_item_options`, `order_events`, `scheduled_orders`, `recurring_orders`, `group_requests` |
| Livraison | `delivery_zones`, `delivery_slots`, `delivery_assignments`, `delivery_events` |
| Réservation | `tables`, `reservations` |
| Avis | `reviews`, `review_items`, `review_photos`, `review_flags` |
| Fidélité et marketing | `loyalty_accounts`, `loyalty_transactions`, `loyalty_rewards`, `coupons`, `coupon_products`, `coupon_redemptions`, `gift_cards`, `gift_card_transactions`, `campaigns` |
| Paiements et finances | `payments`, `refunds`, `webhook_events`, `expenses` |
| Notifications | `notifications`, `notification_logs` |
| Assistance et journal | `assistant_conversations`, `contact_messages`, `audit_logs` |

### Garanties d'unicité (anti-doublons)

| Risque | Protection |
|---|---|
| Double soumission de commande | `orders.idempotency_key UNIQUE` |
| Double traitement d'un webhook | `webhook_events.id` (identifiant Stripe) |
| Double paiement | `payments.provider_ref UNIQUE` |
| Double attribution de points | index unique `loyalty_transactions(user_id, kind, reference)` |
| Double utilisation d'un coupon sur une commande | `coupon_redemptions.order_id UNIQUE` |
| Double déduction de stock | index unique `inventory_movements(order_id, ingredient_id, kind)` |
| Surréservation d'un créneau | `CHECK (reserved <= capacity)` sur `delivery_slots` |
| Deux livreurs sur une commande | index unique partiel sur `delivery_assignments(order_id)` actif |
| Double avis | `reviews.order_id UNIQUE` |

## Sauvegardes et restauration

D1 conserve automatiquement un historique de 30 jours (**Time Travel**).

```bash
# Repère de restauration avant une opération sensible
npx wrangler d1 time-travel info sparta-chicken-db
# Restaurer à un instant donné (écrase l'état actuel : à faire hors service)
npx wrangler d1 time-travel restore sparta-chicken-db --timestamp=2026-12-13T10:00:00Z
# Export complet (à conserver hors Cloudflare, ex. chaque semaine)
npx wrangler d1 export sparta-chicken-db --remote --output=sauvegarde-$(date +%F).sql
```

Restauration d'un export dans une nouvelle base : `npx wrangler d1 create sparta-chicken-db-restore` puis `npx wrangler d1 execute sparta-chicken-db-restore --remote --file=sauvegarde.sql`.
