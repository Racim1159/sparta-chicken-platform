import type { Env } from "../env";
import { newId } from "../lib/crypto";
import { first, run } from "../lib/db";
import { toLocal } from "../lib/time";

type L = "fr" | "en" | "ar";
type P = Record<string, any>;

const money = (c: number) => `${(c / 100).toFixed(2).replace(".", ",")} $`;
const when = (p: P) => (p.date && p.time ? `${p.date} ${p.time}` : p.promisedAt ? `${toLocal(p.promisedAt).date} ${toLocal(p.promisedAt).time}` : "");

/** Gabarits en français, anglais et arabe. Chaque gabarit renvoie un sujet et un texte (le HTML est dérivé du texte). */
const TEMPLATES: Record<string, Record<L, (p: P, base: string) => { subject: string; text: string }>> = {
  password_reset: {
    fr: (p) => ({ subject: "Réinitialisation de votre mot de passe", text: `Bonjour ${p.firstName ?? ""},\n\nPour choisir un nouveau mot de passe, ouvrez ce lien (valable 1 heure) :\n${p.url}\n\nSi vous n'êtes pas à l'origine de cette demande, ignorez ce courriel.` }),
    en: (p) => ({ subject: "Reset your password", text: `Hello ${p.firstName ?? ""},\n\nTo choose a new password, open this link (valid for 1 hour):\n${p.url}\n\nIf you did not request this, ignore this email.` }),
    ar: (p) => ({ subject: "إعادة تعيين كلمة المرور", text: `مرحبًا ${p.firstName ?? ""}،\n\nلاختيار كلمة مرور جديدة، افتح هذا الرابط (صالح لمدة ساعة):\n${p.url}` }),
  },
  order_received: {
    fr: (p, b) => ({ subject: `Commande n° ${p.number} reçue`, text: `Merci ${p.name} !\n\nNous avons bien reçu votre commande n° ${p.number} (${money(p.totalCents)}).\n${p.timing === "scheduled" ? `Elle est programmée pour le ${when(p)}.` : "Elle sera préparée dès son acceptation."}\n\nSuivi : ${b}/compte/commandes` }),
    en: (p, b) => ({ subject: `Order #${p.number} received`, text: `Thank you ${p.name}!\n\nWe received your order #${p.number} (${money(p.totalCents)}).\n${p.timing === "scheduled" ? `It is scheduled for ${when(p)}.` : "It will be prepared as soon as it is accepted."}\n\nTracking: ${b}/compte/commandes` }),
    ar: (p, b) => ({ subject: `تم استلام الطلب رقم ${p.number}`, text: `شكرًا ${p.name}!\n\nاستلمنا طلبك رقم ${p.number} (${money(p.totalCents)}).\n${p.timing === "scheduled" ? `موعده: ${when(p)}.` : ""}\n\n${b}/compte/commandes` }),
  },
  order_accepted: {
    fr: (p) => ({ subject: `Commande n° ${p.number} acceptée`, text: `Bonne nouvelle ${p.name} : votre commande n° ${p.number} est acceptée par le restaurant.` }),
    en: (p) => ({ subject: `Order #${p.number} accepted`, text: `Good news ${p.name}: your order #${p.number} has been accepted.` }),
    ar: (p) => ({ subject: `تم قبول الطلب رقم ${p.number}`, text: `خبر سار ${p.name}: تم قبول طلبك رقم ${p.number}.` }),
  },
  order_ready: {
    fr: (p) => ({ subject: `Commande n° ${p.number} prête`, text: `Votre commande n° ${p.number} est prête.` }),
    en: (p) => ({ subject: `Order #${p.number} is ready`, text: `Your order #${p.number} is ready.` }),
    ar: (p) => ({ subject: `الطلب رقم ${p.number} جاهز`, text: `طلبك رقم ${p.number} جاهز.` }),
  },
  order_en_route: {
    fr: (p) => ({ subject: `Commande n° ${p.number} en route`, text: `Votre commande n° ${p.number} est en route.` }),
    en: (p) => ({ subject: `Order #${p.number} on its way`, text: `Your order #${p.number} is on its way.` }),
    ar: (p) => ({ subject: `الطلب رقم ${p.number} في الطريق`, text: `طلبك رقم ${p.number} في الطريق إليك.` }),
  },
  order_delivered: {
    fr: (p, b) => ({ subject: `Commande n° ${p.number} livrée`, text: `Bon appétit ! Votre commande n° ${p.number} a été livrée.\nVotre avis nous aide : ${b}/compte/commandes` }),
    en: (p, b) => ({ subject: `Order #${p.number} delivered`, text: `Enjoy! Your order #${p.number} has been delivered.\nLeave a review: ${b}/compte/commandes` }),
    ar: (p) => ({ subject: `تم توصيل الطلب رقم ${p.number}`, text: `بالهناء! تم توصيل طلبك رقم ${p.number}.` }),
  },
  order_cancelled: {
    fr: (p) => ({ subject: `Commande n° ${p.number} annulée`, text: `Votre commande n° ${p.number} a été annulée.${p.note ? `\nMotif : ${p.note}` : ""}\nSi un paiement a été effectué, le remboursement est traité selon notre politique.` }),
    en: (p) => ({ subject: `Order #${p.number} cancelled`, text: `Your order #${p.number} was cancelled.${p.note ? `\nReason: ${p.note}` : ""}` }),
    ar: (p) => ({ subject: `تم إلغاء الطلب رقم ${p.number}`, text: `تم إلغاء طلبك رقم ${p.number}.${p.note ? `\nالسبب: ${p.note}` : ""}` }),
  },
  order_rejected: {
    fr: (p) => ({ subject: `Commande n° ${p.number} non acceptée`, text: `Nous sommes désolés : le restaurant n'a pas pu accepter votre commande n° ${p.number}.${p.note ? `\nMotif : ${p.note}` : ""}` }),
    en: (p) => ({ subject: `Order #${p.number} not accepted`, text: `We are sorry: the restaurant could not accept your order #${p.number}.${p.note ? `\nReason: ${p.note}` : ""}` }),
    ar: (p) => ({ subject: `لم يتم قبول الطلب رقم ${p.number}`, text: `نعتذر، لم يتمكن المطعم من قبول طلبك رقم ${p.number}.` }),
  },
  order_delayed: {
    fr: (p) => ({ subject: `Commande n° ${p.number} : léger retard`, text: `Votre commande n° ${p.number} aura environ ${p.minutes} minutes de retard. Nouvelle heure prévue : ${when(p)}. Merci de votre patience.` }),
    en: (p) => ({ subject: `Order #${p.number}: short delay`, text: `Your order #${p.number} is delayed by about ${p.minutes} minutes. New time: ${when(p)}.` }),
    ar: (p) => ({ subject: `تأخير بسيط للطلب رقم ${p.number}`, text: `سيتأخر طلبك رقم ${p.number} حوالي ${p.minutes} دقيقة.` }),
  },
  order_reminder: {
    fr: (p) => ({ subject: `Rappel : commande n° ${p.number}`, text: `Rappel : votre commande programmée n° ${p.number} est prévue pour le ${when(p)}.` }),
    en: (p) => ({ subject: `Reminder: order #${p.number}`, text: `Reminder: your scheduled order #${p.number} is planned for ${when(p)}.` }),
    ar: (p) => ({ subject: `تذكير بالطلب رقم ${p.number}`, text: `تذكير: طلبك المجدول رقم ${p.number} موعده ${when(p)}.` }),
  },
  reservation_confirmed: {
    fr: (p, b) => ({ subject: "Réservation confirmée", text: `Bonjour ${p.name},\n\nVotre table pour ${p.partySize} personne(s) est confirmée le ${p.date} à ${p.time}.\nModifier ou annuler : ${b}/reservation/${p.token}` }),
    en: (p, b) => ({ subject: "Reservation confirmed", text: `Hello ${p.name},\n\nYour table for ${p.partySize} is confirmed on ${p.date} at ${p.time}.\nChange or cancel: ${b}/reservation/${p.token}` }),
    ar: (p, b) => ({ subject: "تم تأكيد الحجز", text: `مرحبًا ${p.name}،\nتم تأكيد طاولتك لـ ${p.partySize} أشخاص يوم ${p.date} الساعة ${p.time}.\n${b}/reservation/${p.token}` }),
  },
  reservation_pending: {
    fr: (p, b) => ({ subject: "Demande de réservation reçue", text: `Bonjour ${p.name},\n\nNous avons reçu votre demande pour ${p.partySize} personne(s) le ${p.date} à ${p.time}. ${p.waitlist ? "Vous êtes sur la liste d'attente ; nous vous écrirons dès qu'une table se libère." : "Le restaurant la confirmera rapidement."}\n${b}/reservation/${p.token}` }),
    en: (p, b) => ({ subject: "Reservation request received", text: `Hello ${p.name},\n\nWe received your request for ${p.partySize} on ${p.date} at ${p.time}. ${p.waitlist ? "You are on the waitlist." : "The restaurant will confirm shortly."}\n${b}/reservation/${p.token}` }),
    ar: (p, b) => ({ subject: "تم استلام طلب الحجز", text: `مرحبًا ${p.name}،\nاستلمنا طلبك لـ ${p.partySize} أشخاص يوم ${p.date} الساعة ${p.time}.\n${b}/reservation/${p.token}` }),
  },
  reservation_cancelled: {
    fr: (p) => ({ subject: "Réservation annulée", text: `Votre réservation du ${p.date} à ${p.time} est annulée.` }),
    en: (p) => ({ subject: "Reservation cancelled", text: `Your reservation on ${p.date} at ${p.time} is cancelled.` }),
    ar: (p) => ({ subject: "تم إلغاء الحجز", text: `تم إلغاء حجزك يوم ${p.date} الساعة ${p.time}.` }),
  },
  reservation_reminder: {
    fr: (p) => ({ subject: "Rappel de réservation", text: `Rappel : nous vous attendons le ${p.date} à ${p.time} (${p.partySize} personne(s)).` }),
    en: (p) => ({ subject: "Reservation reminder", text: `Reminder: we expect you on ${p.date} at ${p.time} (${p.partySize}).` }),
    ar: (p) => ({ subject: "تذكير بالحجز", text: `تذكير: ننتظركم يوم ${p.date} الساعة ${p.time}.` }),
  },
  group_quote: {
    fr: (p, b) => ({ subject: "Votre proposition Sparta Chicken", text: `Bonjour ${p.name},\n\nVoici notre proposition pour votre événement du ${p.date} : ${money(p.quoteCents)}.\n${p.message ?? ""}\n\nAccepter ou refuser : ${b}/evenements/${p.token}` }),
    en: (p, b) => ({ subject: "Your Sparta Chicken quote", text: `Hello ${p.name},\n\nOur quote for your event on ${p.date}: ${money(p.quoteCents)}.\n${p.message ?? ""}\n\nAccept or decline: ${b}/evenements/${p.token}` }),
    ar: (p, b) => ({ subject: "عرض سبارتا تشيكن", text: `مرحبًا ${p.name}،\nعرضنا لمناسبتكم يوم ${p.date}: ${money(p.quoteCents)}.\n${b}/evenements/${p.token}` }),
  },
  reward_coupon: {
    fr: (p) => ({ subject: "Votre récompense Sparta Rewards", text: `Bravo ${p.name} ! Votre code pour « ${p.reward} » : ${p.code}` }),
    en: (p) => ({ subject: "Your Sparta Rewards reward", text: `Congrats ${p.name}! Your code for "${p.reward}": ${p.code}` }),
    ar: (p) => ({ subject: "مكافأة سبارتا", text: `مبروك ${p.name}! رمزك: ${p.code}` }),
  },
  campaign: {
    fr: (p, b) => ({ subject: p.subject, text: `${p.body}\n\n—\nVous recevez ce message car vous avez accepté les offres de Sparta Chicken. Se désabonner : ${b}/compte/preferences` }),
    en: (p, b) => ({ subject: p.subject, text: `${p.body}\n\n—\nYou receive this because you opted in to Sparta Chicken offers. Unsubscribe: ${b}/compte/preferences` }),
    ar: (p, b) => ({ subject: p.subject, text: `${p.body}\n\n—\n${b}/compte/preferences` }),
  },
};

const SMS_TEMPLATES = new Set(["order_ready", "order_en_route", "order_delayed", "reservation_reminder", "order_reminder"]);

export function render(template: string, payload: P, base: string) {
  const t = TEMPLATES[template];
  if (!t) return null;
  const locale = (["fr", "en", "ar"].includes(payload.locale) ? payload.locale : "fr") as L;
  return t[locale](payload, base);
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}

function toHtml(text: string, rtl: boolean) {
  const body = escapeHtml(text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#c8a24a">$1</a>').replace(/\n/g, "<br>");
  return `<!doctype html><html dir="${rtl ? "rtl" : "ltr"}"><body style="margin:0;background:#0b0b0d;padding:24px;font-family:Arial,sans-serif">
<div style="max-width:560px;margin:auto;background:#141417;border:1px solid #3a2a12;border-radius:14px;padding:28px;color:#f2efe9;line-height:1.6">
<div style="font-size:22px;font-weight:bold;letter-spacing:2px;color:#d4af37;margin-bottom:16px">SPARTA CHICKEN</div>${body}</div></body></html>`;
}

const BACKOFF_MIN = [1, 5, 15, 60, 240];

/** Envoie une notification. États : sent, failed (avec relance programmée), skipped (non configuré / non consenti). */
export async function sendNotification(env: Env, id: string): Promise<"sent" | "failed" | "skipped" | "noop"> {
  const n = await first<{ id: string; channel: string; recipient: string | null; template: string; payload: string; status: string; attempts: number; marketing: number; user_id: string | null }>(
    env.DB, "SELECT * FROM notifications WHERE id = ?", id);
  if (!n || n.status === "sent" || n.status === "skipped") return "noop";
  const claimed = await env.DB.prepare("UPDATE notifications SET status = 'sending' WHERE id = ? AND status IN ('queued','failed')").bind(id).run();
  if (!claimed.meta.changes) return "noop";
  const attempt = n.attempts + 1;
  const now = Date.now();
  const finish = async (status: "sent" | "failed" | "skipped", error: string | null, providerRef: string | null = null) => {
    const next = status === "failed" && attempt < BACKOFF_MIN.length + 1 ? now + BACKOFF_MIN[attempt - 1]! * 60e3 : null;
    const finalStatus = status === "failed" && next === null ? "failed" : status;
    await env.DB.batch([
      env.DB.prepare("UPDATE notifications SET status = ?, attempts = ?, last_error = ?, next_attempt_at = ?, sent_at = ? WHERE id = ?")
        .bind(finalStatus, attempt, error, next, status === "sent" ? now : null, id),
      env.DB.prepare("INSERT INTO notification_logs (id, notification_id, attempt, status, provider_ref, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(newId("nlg"), id, attempt, status, providerRef, error, now),
    ]);
    return status;
  };

  const payload = JSON.parse(n.payload) as P;
  if (n.marketing && n.user_id) {
    const consent = await first<{ e: number; s: number }>(env.DB, "SELECT marketing_email_consent AS e, marketing_sms_consent AS s FROM customers WHERE user_id = ?", n.user_id);
    if (!consent || (n.channel === "email" ? !consent.e : !consent.s)) return finish("skipped", "Consentement marketing absent ou retiré.");
  }
  const base = env.PUBLIC_BASE_URL || "";
  const msg = render(n.template, payload, base);
  if (!msg) return finish("skipped", `Gabarit inconnu : ${n.template}`);
  if (!n.recipient) return finish("skipped", "Destinataire manquant.");

  try {
    if (n.channel === "email") {
      if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return finish("skipped", "Courriel non configuré (RESEND_API_KEY / EMAIL_FROM).");
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json", "Idempotency-Key": id },
        body: JSON.stringify({ from: env.EMAIL_FROM, to: [n.recipient], subject: msg.subject, text: msg.text, html: toHtml(msg.text, payload.locale === "ar") }),
      });
      const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!res.ok) return finish("failed", `Resend ${res.status} : ${data.message ?? "erreur"}`);
      return finish("sent", null, data.id ?? null);
    }
    if (n.channel === "sms") {
      if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || !env.TWILIO_FROM) return finish("skipped", "SMS non configuré (Twilio).");
      const body = new URLSearchParams({ To: n.recipient, From: env.TWILIO_FROM, Body: `Sparta Chicken : ${msg.text}`.slice(0, 600) });
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
        method: "POST",
        headers: { Authorization: `Basic ${btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`)}`, "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      const data = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
      if (!res.ok) return finish("failed", `Twilio ${res.status} : ${data.message ?? "erreur"}`);
      return finish("sent", null, data.sid ?? null);
    }
    return finish("skipped", "Canal inconnu.");
  } catch (e) {
    return finish("failed", String((e as Error).message).slice(0, 300));
  }
}

/** Les mises à jour importantes partent aussi par SMS si le client a un numéro et que Twilio est configuré. */
export function smsWorthy(template: string) {
  return SMS_TEMPLATES.has(template);
}

export { run };
