import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        main: "./src/index.ts",
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            APP_ENV: "test",
            PUBLIC_BASE_URL: "https://sparta.test",
            SETUP_TOKEN: "test-setup-token-0123456789",
            GOOGLE_MAPS_API_KEY: "test-maps-key",
            STRIPE_SECRET_KEY: "sk_test_fictif",
            STRIPE_PUBLISHABLE_KEY: "pk_test_fictif",
            STRIPE_WEBHOOK_SECRET: "whsec_test_fictif",
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
    },
  };
});
