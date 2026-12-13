# Déploiement

## Déploiement automatique depuis GitHub (recommandé : Cloudflare Workers Builds)

Chaque commit poussé sur `main` déclenche un déploiement.

1. Effectuez d'abord les étapes 1 à 6 de [INSTALLATION.md](INSTALLATION.md).
2. Tableau de bord Cloudflare › **Workers & Pages** › **Create** › **Import a repository**.
3. Autorisez l'application GitHub de Cloudflare et choisissez `sparta-chicken-platform`.
4. Paramètres de build :
   - **Production branch** : `main`
   - **Build command** : `npm ci`
   - **Deploy command** : `npm run deploy`
   - Le nom du Worker doit être `sparta-chicken-platform` (identique à `wrangler.jsonc`).
5. Enregistrez. Le premier build se lance.

`npm run deploy` exécute dans l'ordre :
1. `scripts/check-config.mjs` — bloque si `database_id` n'est pas renseigné ;
2. `wrangler d1 migrations apply DB --remote` — applique uniquement les nouvelles migrations ;
3. `wrangler deploy`.

Les branches autres que `main` peuvent produire des versions de prévisualisation (option « Builds for non-production branches ») ; elles utilisent la même base D1, donc ne les activez qu'en connaissance de cause.

## Contrôle qualité (GitHub Actions)

`.github/workflows/ci.yml` exécute la vérification des types et tous les tests à chaque push et pull request. Protégez la branche `main` (Settings › Branches) en exigeant ce contrôle avant fusion : seul du code testé est alors déployé.

## Retour arrière

- Code : tableau de bord › Worker › **Deployments** › choisir une version › **Rollback**.
- Données : voir la restauration Time Travel dans [DATABASE.md](DATABASE.md).

## Alternative : déploiement par GitHub Actions

Si vous préférez ne pas utiliser Workers Builds, ajoutez les secrets de dépôt `CLOUDFLARE_API_TOKEN` (droits Workers, D1, R2, Queues) et `CLOUDFLARE_ACCOUNT_ID`, puis une tâche après `test` :

```yaml
  deploy:
    needs: test
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: npm }
      - run: npm ci
      - run: npm run deploy
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
```

N'utilisez qu'une seule des deux méthodes.
