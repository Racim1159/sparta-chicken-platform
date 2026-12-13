export interface Env {
  DB: D1Database;
  MEDIA: R2Bucket;
  ASSETS: Fetcher;
  JOBS: Queue<JobMessage>;

  APP_ENV: string;
  PUBLIC_BASE_URL: string;
  STORE_TIMEZONE: string;
  TURNSTILE_SITE_KEY: string;
  STRIPE_PUBLISHABLE_KEY: string;
  EMAIL_FROM: string;
  TWILIO_FROM: string;

  // Secrets (wrangler secret put …) — absents tant que non configurés.
  SETUP_TOKEN?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  RESEND_API_KEY?: string;
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  GOOGLE_MAPS_API_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  AI_API_KEY?: string;
}

export type JobMessage =
  | { type: "notification.send"; notificationId: string }
  | { type: "order.paid"; orderId: string };

export interface SessionUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  kind: "customer" | "staff";
  locale: "fr" | "en" | "ar";
  roleId: string | null;
  roleRank: number;
  permissions: Set<string>;
  sessionId: string;
  csrfToken: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: { user: SessionUser | null; requestId: string };
};
