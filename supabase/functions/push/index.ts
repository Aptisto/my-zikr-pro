import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const publicKey = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const privateKey = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
const subject = Deno.env.get("VAPID_SUBJECT") ?? "mailto:admin@example.com";
const cronSecret = Deno.env.get("PUSH_CRON_SECRET") ?? "";
const db = createClient(supabaseUrl, serviceKey);

function ready() {
  if (!publicKey || !privateKey) throw new Error("VAPID keys are not configured");
  webpush.setVapidDetails(subject, publicKey, privateKey);
}
function localParts(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
function aladhanDate(iso: string) {
  const [y, m, d] = iso.split("-");
  return `${d}-${m}-${y}`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const url = new URL(req.url);
    if (req.method === "GET" && url.searchParams.get("action") === "public-key") {
      if (!publicKey) return json({ error: "Push is not configured yet" }, 503);
      return json({ publicKey });
    }

    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    if (body.action === "register") {
      if (!publicKey || !privateKey) return json({ error: "Push server is not configured" }, 503);
      const { installationId, subscription, latitude, longitude, timezone, method = 3 } = body;
      if (!/^[0-9a-f-]{36}$/i.test(installationId ?? "") ||
          !subscription?.endpoint?.startsWith("https://") ||
          !subscription?.keys?.p256dh || !subscription?.keys?.auth ||
          !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
          !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
          typeof timezone !== "string" || timezone.length > 80) {
        return json({ error: "Invalid registration data" }, 400);
      }
      const { error } = await db.from("push_subscriptions").upsert({
        installation_id: installationId, subscription, latitude, longitude, timezone,
        method: Number.isInteger(method) ? method : 3, active: true, updated_at: new Date().toISOString(),
      }, { onConflict: "installation_id" });
      if (error) throw error;
      return json({ ok: true });
    }

    if (body.action !== "dispatch" || !cronSecret || req.headers.get("x-cron-secret") !== cronSecret) {
      return json({ error: "Not authorized" }, 401);
    }
    ready();
    const { data: rows, error } = await db.from("push_subscriptions")
      .select("*").eq("active", true).limit(5000);
    if (error) throw error;
    const now = new Date();
    let sent = 0, failed = 0;

    for (const row of rows ?? []) {
      try {
        const local = localParts(now, row.timezone);
        let fajr = row.fajr_time;
        let maghrib = row.maghrib_time;
        if (row.prayer_date !== local.date || !fajr || !maghrib) {
          const endpoint = `https://api.aladhan.com/v1/timings/${aladhanDate(local.date)}?latitude=${row.latitude}&longitude=${row.longitude}&method=${row.method}`;
          const response = await fetch(endpoint);
          if (!response.ok) throw new Error("Prayer-time service unavailable");
          const result = await response.json();
          if (result.code !== 200) throw new Error("Invalid prayer-time response");
          fajr = String(result.data.timings.Fajr).slice(0, 5);
          maghrib = String(result.data.timings.Maghrib).slice(0, 5);
          const { error: updateError } = await db.from("push_subscriptions").update({
            prayer_date: local.date, fajr_time: fajr, maghrib_time: maghrib,
          }).eq("id", row.id);
          if (updateError) throw updateError;
        }

        let slot: "fajr" | "maghrib" | null = null;
        if (local.time === fajr && row.sent_fajr_date !== local.date) slot = "fajr";
        if (local.time === maghrib && row.sent_maghrib_date !== local.date) slot = "maghrib";
        if (!slot) continue;

        const isMorning = slot === "fajr";
        const payload = JSON.stringify({
          title: isMorning ? "Утренние азкары" : "Вечерние азкары",
          body: isMorning ? "Наступило время утреннего поминания Аллаха." : "Наступило время вечернего поминания Аллаха.",
          url: isMorning ? "./?azkar=morning" : "./?azkar=evening",
          tag: `mzp-${slot}-${local.date}`,
        });
        await webpush.sendNotification(row.subscription, payload, { TTL: 86400 });
        const update = slot === "fajr"
          ? { sent_fajr_date: local.date }
          : { sent_maghrib_date: local.date };
        await db.from("push_subscriptions").update(update).eq("id", row.id);
        sent++;
      } catch (error) {
        const message = String(error);
        if (message.includes("410") || message.includes("404")) {
          await db.from("push_subscriptions").update({ active: false }).eq("id", row.id);
        }
        failed++;
        console.error("Push delivery failed", row.id, message);
      }
    }
    return json({ ok: true, checked: rows?.length ?? 0, sent, failed });
  } catch (error) {
    console.error("Push function error:", error);
    const detail = error && typeof error === "object"
      ? {
          message: String(error.message ?? "Unknown error"),
          code: error.code ?? null,
          details: error.details ?? null,
          hint: error.hint ?? null,
        }
      : { message: String(error) };
    return json({ error: detail }, 500);
  }
});
