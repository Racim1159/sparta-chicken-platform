import { app } from "./app";
import type { Env, JobMessage } from "./env";
import { sendNotification } from "./services/messaging";
import { runDailyJobs, runMinuteJobs } from "./services/scheduler";

export default {
  fetch: app.fetch,

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (controller.cron === "5 7 * * *") ctx.waitUntil(runDailyJobs(env).then((r) => console.log(JSON.stringify({ job: "daily", ...r }))));
    else ctx.waitUntil(runMinuteJobs(env).then((r) => { if (Object.values(r).some((n) => n > 0)) console.log(JSON.stringify({ job: "minute", ...r })); }));
  },

  async queue(batch: MessageBatch<JobMessage>, env: Env) {
    for (const msg of batch.messages) {
      try {
        if (msg.body.type === "notification.send") {
          const result = await sendNotification(env, msg.body.notificationId);
          // En cas d'échec, la relance est planifiée en base (next_attempt_at) et reprise par la tâche de chaque minute.
          console.log(JSON.stringify({ job: "notification", id: msg.body.notificationId, result }));
        }
        msg.ack();
      } catch (e) {
        console.error(JSON.stringify({ job: "queue", error: String((e as Error).message) }));
        msg.retry({ delaySeconds: 60 });
      }
    }
  },
} satisfies ExportedHandler<Env, JobMessage>;
