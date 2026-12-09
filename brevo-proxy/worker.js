/**
 * QIVA Newsletter — Brevo Proxy (Cloudflare Worker)
 * -------------------------------------------------
 * Nimmt die Newsletter-Anmeldung von der QIVA-Seite entgegen und meldet die
 * E-Mail-Adresse per Double-Opt-In bei Brevo an. Der Brevo-API-Key bleibt
 * serverseitig als Secret und taucht NIE im öffentlichen Seiten-Code auf.
 *
 * Einrichtung Schritt für Schritt: siehe README.md, Abschnitt
 * "Newsletter setup (Brevo + Cloudflare Worker)".
 */

import { buildOrderMail, orderNumber, SELLER } from "./order-mail.js";
import { buildReviewMail } from "./review-mail.js";

// --- Konfiguration ---------------------------------------------------------
const LIST_ID = 4;          // Brevo-Liste "QIVA Newsletter"
// Achtung: Brevo akzeptiert hier nur seine eigenen DOI-System-Templates. Ein
// normal angelegtes Transaktions-Template wird mit
// {"code":"invalid_parameter","message":"An active DOI template does not exist"}
// abgelehnt, selbst wenn es {{ doubleoptin }} enthält. Template 4 ist Brevos
// automatisch erzeugtes DOI-Template, inhaltlich auf QIVA umgebaut.
const DOI_TEMPLATE_ID = 4;  // Brevo-Template "QIVA — Double-Opt-In Bestätigung"
const DISCOUNT_CODE = "QIVA10"; // Stripe-Promotion-Code, 10 % auf die erste Bestellung

// --- Lagerbestand (Stripe Payment Links) -------------------------------------
// Stripe kennt keinen Lagerbestand. Jede Bestandsgruppe ist ein physisches
// Lager mit fester Stückzahl; die Links verkaufen daraus 1 bzw. 2 Flaschen pro
// Kauf. Nach jedem abgeschlossenen Checkout zählt der Worker die Verkäufe aller
// Links der Gruppe neu und setzt deren Verkaufsgrenze so, dass jeder Link für
// sich höchstens den Restbestand verkaufen kann. Weil nach jedem Kauf sofort neu
// gerechnet wird, können sich nur zwei Käufe überschneiden, die innerhalb
// weniger Sekunden abgeschlossen werden (dann fehlt im schlimmsten Fall eine
// Flasche). Bei den Mengen hier vertretbar; eine harte Aufteilung des Bestands
// auf die Links würde dagegen einen Link zu früh "ausverkauft" melden.
// Neu zählen statt hochzählen: so bleibt
// das Ergebnis richtig, auch wenn ein Webhook doppelt oder gar nicht ankommt.
// Bei Nachschub: `stock` erhöhen und neu deployen; die Grenzen ziehen beim
// nächsten Verkauf nach. Sind die Links schon ausverkauft (inaktiv), kommt kein
// Verkauf mehr; dann einmal von Hand anstossen:
//   curl -X POST -H "Authorization: Bearer $STRIPE_WEBHOOK_SECRET" <worker>/stripe-stock-sync
//
// `alertAt`: Fällt der Bestand durch einen Verkauf auf diese Zahl oder darunter,
// geht einmal eine Warnmail an CONTACT_TO (und noch einmal bei 0). Für die
// spätere Gruppe `de` 60 nehmen: MLNT braucht für eine Nachproduktion etwa
// vier Wochen (Mindestmenge 250) und bittet um Meldung bei 50 bis 60 Flaschen.
const STOCK_GROUPS = {
  ch: {
    stock: 60, // Flaschen in Cham, Stand Dezember 2026
    alertAt: 10,
    where: "in der Schweiz",
    hint: "Zeit, Nachschub aus dem MLNT-Lager in die Schweiz zu holen. Für eine Nachproduktion "
      + "rechnet MLNT mit etwa vier Wochen Vorlauf und mindestens 250 Stück.",
    links: {
      plink_1Uk2dxRzAWy7nk9fVo2uD8F0: 1, // 1 Flasche + Versand CHF 7,90
      plink_1Uk2dyRzAWy7nk9fR72RfMVy: 2, // 2er-Set, versandkostenfrei
    },
  },
};

// --- Kontaktformular -------------------------------------------------------
// Empfaenger der Anfragen von kontakt.html. Dieselbe Adresse, die auch im
// Impressum und auf der Kontaktseite steht.
const CONTACT_TO = "info@ekatlevy.de";
// Absender MUSS eine Adresse unserer authentifizierten Domain sein. Die Adresse
// aus dem Formular hier einzusetzen waere naheliegend, wuerde aber an DMARC
// scheitern -- wir duerfen nicht im Namen fremder Domains senden, die Mail
// landete im Spam. Die Besucheradresse kommt stattdessen in replyTo: Ein Klick
// auf "Antworten" geht damit direkt an die Person.
const CONTACT_FROM = { name: "QIVA Kontaktformular", email: "newsletter@qiva.ch" };
const ORDER_FROM = { name: "QIVA", email: "newsletter@qiva.ch" }; // verifizierter Absender, siehe CONTACT_FROM

// --- Bewertungsanfrage ---------------------------------------------------------
// Täglich um 08:00 UTC (Cron) bekommen alle bezahlten, nicht erstatteten
// Bestellungen von genau vor REVIEW_DELAY_DAYS Tagen eine Mail (review-mail.js).
// Das Zeitfenster ist ein fester Tag, so erwischt jeder Lauf jede Bestellung genau
// einmal, ohne Buch zu führen. Fällt ein Lauf aus, fehlt die Mail für diesen Tag.
// REVIEW_SINCE: Zeitpunkt, ab dem die Kaufseiten auf die Anfrage hinweisen
// (09.12.2026). Ältere Bestellungen bekommen keine, der Hinweis ist Pflicht.
// Abmeldungen liegen im KV-Namespace REVIEW_OPTOUT (Schlüssel: SHA-256 der Adresse).
const REVIEW_CRON = "0 8 * * *";
const REVIEW_DELAY_DAYS = 10;
const REVIEW_SINCE = 1796834772;
const REVIEW_PAGE = "https://qiva.ch/bewertung.html";
const WORKER_URL = "https://qiva-newsletter.bold-dew-8a6f.workers.dev";

/**
 * Erlaubte Origins (CORS) und die Seite, auf der der Nutzer nach dem Klick auf
 * "Anmeldung bestätigen" landet. Beides an einer Stelle, damit es nicht
 * auseinanderläuft. Der Redirect richtet sich nach der Seite, von der die
 * Anmeldung kam — so funktioniert die Umstellung ekvy.github.io -> qiva.ch
 * ohne erneutes Deployen.
 */
const PRIMARY_ORIGIN = "https://qiva.ch";
const SITES = {
  "https://qiva.ch": "https://qiva.ch/?nl=ok#kaufen",
  "https://www.qiva.ch": "https://www.qiva.ch/?nl=ok#kaufen",
  // Fallback, solange die Domain noch nicht umgestellt ist:
  "https://ekvy.github.io": "https://ekvy.github.io/qiva-product-page/?nl=ok#kaufen",
  // Lokale Tests: Brevo braucht eine öffentlich erreichbare Redirect-URL,
  // der Bestätigungslink führt deshalb auf die Live-Seite.
  "http://localhost:8080": "https://qiva.ch/?nl=ok#kaufen",
  "http://127.0.0.1:8080": "https://qiva.ch/?nl=ok#kaufen",
};

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}

export default {
  // Wöchentlicher Lebenszeichen-Aufruf (Cron in wrangler.toml). Brevo markiert
  // API-Schlüssel, die 3 Monate nicht benutzt wurden, als inaktiv. Genau das ist
  // am 02.11.2026 passiert: Nach einem ruhigen Herbst ohne Anmeldungen lehnte
  // Brevo jede neue Anmeldung mit 401 ab, und niemand merkte es.
  async scheduled(event, env) {
    if (event.cron === REVIEW_CRON) return sendReviewRequests(event.scheduledTime, env);
    const res = await fetch("https://api.brevo.com/v3/account", {
      headers: { "api-key": env.BREVO_API_KEY, Accept: "application/json" },
    });
    if (!res.ok) console.error("Brevo-Schlüssel antwortet nicht", res.status, await res.text());
  },

  async fetch(request, env) {
    // Stripe-Routen kommen vom Server, nicht aus dem Browser: kein Origin, kein
    // CORS. Sie stehen deshalb vor der Origin-Prüfung.
    const route = new URL(request.url).pathname.replace(/\/+$/, "");
    if (route === "/stripe-webhook" || route === "/stripe-stock-sync") {
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, {});
      if (!env.STRIPE_SECRET_KEY || !env.STRIPE_WEBHOOK_SECRET) {
        return json({ error: "Stripe-Secrets fehlen" }, 500, {});
      }
      return route === "/stripe-webhook" ? handleStripeWebhook(request, env) : handleStockSync(request, env);
    }

    // Abmeldelink aus der Bewertungsmail: ein Klick im Mailprogramm, also GET ohne Origin.
    if (route === "/bewertung-stopp") return handleReviewOptOut(request, env);

    const origin = request.headers.get("Origin") || "";

    // Unbekannte Origins bekommen keine CORS-Freigabe.
    if (!Object.prototype.hasOwnProperty.call(SITES, origin)) {
      return new Response(JSON.stringify({ error: "Origin not allowed" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    }
    const cors = corsHeaders(origin);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== "POST") {
      return json({ error: "Method not allowed" }, 405, cors);
    }
    if (!env.BREVO_API_KEY) {
      return json({ error: "BREVO_API_KEY fehlt (Secret im Worker setzen)" }, 500, cors);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "Invalid JSON" }, 400, cors);
    }

    // Honeypot: das Feld ist auf der Seite unsichtbar. Nur Bots füllen es aus.
    // Wir antworten mit ok, damit der Bot den Filter nicht bemerkt. Gilt für
    // beide Formulare.
    if (String(body.website || "").trim() !== "") {
      return json({ ok: true }, 200, cors);
    }

    // Route: /kontakt = Kontaktformular, alles andere = Newsletter. Der
    // Newsletter liegt bewusst auf dem Wurzelpfad, damit die bereits in
    // js/main.js eingetragene Worker-URL unverändert weiter funktioniert.
    const path = new URL(request.url).pathname.replace(/\/+$/, "");
    if (path === "/kontakt") {
      return handleContact(body, env, cors);
    }
    if (path === "/bewertung") {
      return handleReview(body, env, cors);
    }

    const email = String(body.email || "").trim().toLowerCase();
    const source = String(body.source || "website").slice(0, 60);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return json({ error: "Ungültige E-Mail-Adresse" }, 400, cors);
    }

    const brevoRes = await fetch("https://api.brevo.com/v3/contacts/doubleOptinConfirmation", {
      method: "POST",
      headers: {
        "api-key": env.BREVO_API_KEY,
        "Content-Type": "application/json",
        "Accept": "application/json",
      },
      body: JSON.stringify({
        email,
        includeListIds: [LIST_ID],
        templateId: DOI_TEMPLATE_ID,
        redirectionUrl: SITES[origin] || SITES[PRIMARY_ORIGIN],
        attributes: { QUELLE: source, RABATTCODE: DISCOUNT_CODE },
      }),
    });

    // Brevo: 201 = DOI-Mail verschickt, 204 = Kontakt existierte bereits (beides OK).
    if (brevoRes.status === 201 || brevoRes.status === 204) {
      return json({ ok: true }, 200, cors);
    }

    // Details landen nur im Worker-Log, nicht in der Antwort an den Browser.
    let detail = "";
    try { detail = JSON.stringify(await brevoRes.json()); } catch { /* ignore */ }
    console.error("Brevo error", brevoRes.status, detail);
    return json({ error: "Brevo-Fehler", status: brevoRes.status }, 502, cors);
  },
};

/**
 * Kontaktformular: verschickt den Formularinhalt als Transaktionsmail an
 * CONTACT_TO. Bewusst nur textContent -- ohne HTML kann eine Nachricht keine
 * Markup-Reste in unseren Posteingang tragen.
 */
async function handleContact(body, env, cors) {
  const clip = (v, max) => String(v || "").trim().slice(0, max);

  const name = clip(body.name, 100);
  const email = clip(body.email, 200).toLowerCase();
  const subject = clip(body.subject, 150) || "Anfrage über das QIVA-Kontaktformular";
  const message = clip(body.message, 5000);

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return json({ error: "Ungültige E-Mail-Adresse" }, 400, cors);
  }
  if (message.length < 2) {
    return json({ error: "Nachricht fehlt" }, 400, cors);
  }

  const text =
    "Neue Anfrage über das Kontaktformular auf qiva.ch\n" +
    "------------------------------------------------\n\n" +
    "Name:    " + (name || "(nicht angegeben)") + "\n" +
    "E-Mail:  " + email + "\n" +
    "Betreff: " + subject + "\n\n" +
    "Nachricht:\n" + message + "\n";

  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": env.BREVO_API_KEY,
      "Content-Type": "application/json",
      "Accept": "application/json",
    },
    body: JSON.stringify({
      sender: CONTACT_FROM,
      to: [{ email: CONTACT_TO }],
      replyTo: name ? { email, name } : { email },
      subject: "[QIVA Kontakt] " + subject,
      textContent: text,
    }),
  });

  if (res.status === 201) {
    return json({ ok: true }, 200, cors);
  }

  let detail = "";
  try { detail = JSON.stringify(await res.json()); } catch { /* ignore */ }
  console.error("Brevo contact error", res.status, detail);
  return json({ error: "Versand fehlgeschlagen", status: res.status }, 502, cors);
}

// --- Bewertungen -------------------------------------------------------------

/** Token für Links in der Bewertungsmail. Schlüssel ist das Webhook-Secret, damit
 *  kein weiteres Secret gepflegt werden muss; der Präfix trennt die Zwecke. */
async function sign(purpose, value, env) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(purpose + ":" + value));
  return [...new Uint8Array(mac)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function optOutKey(email) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email.trim().toLowerCase()));
  return "optout:" + [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Cron: Bewertungsanfragen für die Bestellungen von vor REVIEW_DELAY_DAYS Tagen. */
async function sendReviewRequests(scheduledTime, env) {
  const day = 86400;
  const end = Math.floor(scheduledTime / 1000 / 3600) * 3600 - REVIEW_DELAY_DAYS * day; // auf volle Stunde
  const start = end - day;
  const links = new Set(Object.values(STOCK_GROUPS).flatMap((g) => Object.keys(g.links)));
  let after = "", sent = 0, skipped = 0;
  for (;;) {
    const page = await stripe("checkout/sessions?limit=100&status=complete&created[gte]=" + start + "&created[lt]=" + end
      + "&expand[]=data.payment_intent.latest_charge" + (after ? "&starting_after=" + after : ""), env);
    for (const s of page.data) {
      const email = s.customer_details && s.customer_details.email;
      const charge = s.payment_intent && s.payment_intent.latest_charge;
      const refunded = charge && (charge.refunded || charge.amount_refunded > 0);
      if (!email || s.created < REVIEW_SINCE || !links.has(s.payment_link) || s.payment_status !== "paid" || refunded
        || (await env.REVIEW_OPTOUT.get(await optOutKey(email)))) { skipped++; continue; }
      try {
        await sendReviewMail(s, email, env);
        sent++;
      } catch (e) {
        console.error("Bewertungsmail fehlgeschlagen", orderNumber(s), String(e));
      }
    }
    if (!page.has_more) break;
    after = page.data[page.data.length - 1].id;
  }
  console.log("Bewertungsanfragen", JSON.stringify({ start, end, sent, skipped }));
}

async function sendReviewMail(session, email, env) {
  const nr = orderNumber(session);
  const ship = (session.collected_information && session.collected_information.shipping_details) || {};
  const firstName = String(ship.name || session.customer_details.name || "").trim().split(/\s+/)[0] || "";
  const mail = buildReviewMail({
    firstName,
    email,
    reviewUrl: REVIEW_PAGE + "?o=" + nr + "&t=" + (await sign("review", nr, env)),
    optOutUrl: WORKER_URL + "/bewertung-stopp?e=" + encodeURIComponent(email) + "&t=" + (await sign("optout", email.toLowerCase(), env)),
  });
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": env.BREVO_API_KEY, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      sender: ORDER_FROM, to: [mail.to], replyTo: { email: SELLER.email, name: "QIVA" },
      subject: mail.subject, htmlContent: mail.html, textContent: mail.text, tags: ["bewertung"],
    }),
  });
  if (!res.ok) throw new Error(res.status + ": " + (await res.text()));
  console.log("Bewertungsmail", nr);
}

/** GET /bewertung-stopp?e=…&t=… — trägt die Adresse in REVIEW_OPTOUT ein. */
async function handleReviewOptOut(request, env) {
  const q = new URL(request.url).searchParams;
  const email = String(q.get("e") || "").trim().toLowerCase();
  const ok = email && timingSafeEqual(String(q.get("t") || ""), await sign("optout", email, env));
  if (ok) await env.REVIEW_OPTOUT.put(await optOutKey(email), new Date().toISOString());
  const msg = ok
    ? "Erledigt. Du bekommst von uns keine Bewertungsanfragen mehr. Bestellbestätigungen erhältst du natürlich weiterhin."
    : "Dieser Link ist leider ungültig. Schreib uns einfach an info@ekatlevy.de, dann tragen wir dich aus.";
  return new Response(`<!DOCTYPE html><html lang="de"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>QIVA</title></head><body style="margin:0;background:#efe3d2;font-family:Helvetica,Arial,sans-serif;color:#43332e;">
<div style="max-width:520px;margin:14vh auto;padding:36px 32px;background:#f6efe4;border-radius:22px;text-align:center;">
<div style="font-size:30px;letter-spacing:.3em;padding-left:.3em;margin-bottom:18px;">QIVA</div>
<p style="font-size:16px;line-height:1.6;margin:0 0 20px;">${msg}</p>
<a href="https://qiva.ch/" style="color:#6f8a47;">Zur Startseite</a></div></body></html>`,
  { status: ok ? 200 : 400, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

/** Gibt es eine abgeschlossene QIVA-Bestellung mit dieser Nummer und dieser Adresse? */
async function orderMatches(order, email, env) {
  const links = new Set(Object.values(STOCK_GROUPS).flatMap((g) => Object.keys(g.links)));
  let after = "";
  for (;;) {
    const page = await stripe("checkout/sessions?limit=100&status=complete" + (after ? "&starting_after=" + after : ""), env);
    for (const s of page.data) {
      if (orderNumber(s) === order && links.has(s.payment_link)
        && String((s.customer_details && s.customer_details.email) || "").toLowerCase() === email) return true;
    }
    if (!page.has_more) return false;
    after = page.data[page.data.length - 1].id;
  }
}

/**
 * POST /bewertung von qiva.ch/bewertung.html — Mail an CONTACT_TO, zum Freigeben.
 * Nur echte Käuferinnen: entweder Token aus dem Link der Bewertungsmail, oder
 * Bestellnummer plus die beim Kauf verwendete E-Mail-Adresse (in Stripe geprüft).
 * Eine Bewertung pro Bestellung (Merker im KV-Namespace REVIEW_OPTOUT).
 */
async function handleReview(body, env, cors) {
  const order = String(body.o || "").trim().toUpperCase().replace(/^(QV)?[\s-]*/, "QV-").slice(0, 20);
  const email = String(body.email || "").trim().toLowerCase().slice(0, 200);
  const stars = Math.round(Number(body.stars));
  const text = String(body.text || "").trim().slice(0, 2000);
  const name = String(body.name || "").trim().slice(0, 60);
  const publish = body.publish === true;
  if (!(stars >= 1 && stars <= 5)) return json({ error: "Bitte Sterne wählen" }, 400, cors);
  if (!/^QV-[0-9A-Z]{8}$/.test(order)) return json({ error: "nicht verifiziert" }, 403, cors);

  const byLink = timingSafeEqual(String(body.t || ""), await sign("review", order, env));
  const verified = byLink || (email && (await orderMatches(order, email, env)));
  if (!verified) return json({ error: "nicht verifiziert" }, 403, cors);
  const doneKey = "reviewed:" + order;
  if (await env.REVIEW_OPTOUT.get(doneKey)) return json({ error: "schon bewertet" }, 409, cors);

  const starLine = "★".repeat(stars) + "☆".repeat(5 - stars);
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": env.BREVO_API_KEY, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      sender: CONTACT_FROM,
      to: [{ email: CONTACT_TO }],
      // Betreff mit „QIVA Kontakt", damit der Gmail-Filter die Mail nicht archiviert.
      subject: `[QIVA Kontakt] Bewertung ${starLine}${name ? " von " + name : ""}`,
      textContent: [
        "Neue Bewertung über qiva.ch/bewertung.html",
        "",
        "Sterne:        " + stars + " von 5  " + starLine,
        "Name:          " + (name || "(keiner)"),
        "Bestellung:    " + order + "  (verifizierter Kauf, " + (byLink ? "über den Link aus der Mail" : "Bestellnummer und E-Mail geprüft") + ")",
        "Veröffentlichen erlaubt: " + (publish ? "ja, mit diesem Namen" : "nein, nur intern"),
        "",
        text || "(kein Text)",
      ].join("\n"),
      tags: ["bewertung-eingang"],
    }),
  });
  if (!res.ok) {
    console.error("Bewertung an Brevo fehlgeschlagen", res.status, await res.text());
    return json({ error: "Versand fehlgeschlagen" }, 502, cors);
  }
  await env.REVIEW_OPTOUT.put(doneKey, new Date().toISOString());
  return json({ ok: true }, 200, cors);
}

// --- Stripe: Webhook und Bestandsabgleich ------------------------------------

async function handleStripeWebhook(request, env) {
  const raw = await request.text();
  if (!(await verifyStripeSignature(raw, request.headers.get("Stripe-Signature"), env.STRIPE_WEBHOOK_SECRET))) {
    return json({ error: "Ungültige Signatur" }, 400, {});
  }
  const event = JSON.parse(raw);
  if (event.type !== "checkout.session.completed") return json({ ok: true, ignored: event.type }, 200, {});

  const session = event.data.object;
  const linkId = session.payment_link;
  const group = Object.keys(STOCK_GROUPS).find((g) => linkId && STOCK_GROUPS[g].links[linkId]);

  // Fehler hier ergeben 500: Stripe wiederholt den Webhook dann automatisch.
  // Reihenfolge ist Absicht: Der Bestandsabgleich ist wiederholbar, die Mail
  // nicht. Scheitert erst die Mail, wiederholt Stripe beides, und die Kundin
  // bekommt trotzdem nur eine Bestätigung.
  const stock = group ? await syncGroup(group, env) : null;
  const paid = session.payment_status === "paid" || session.payment_status === "no_payment_required";
  const mailed = paid && session.customer_details && session.customer_details.email
    ? await sendOrderMail(session, env) : null;
  // Zuletzt und ohne Fehler nach aussen: eine gescheiterte Warnmail soll keinen
  // Webhook-Retry auslösen (sonst ginge die Bestellmail ein zweites Mal raus).
  const alerted = stock ? await sendStockAlert(group, stock.remaining, STOCK_GROUPS[group].links[linkId], env) : null;
  return json({ ok: true, stock, mailed, alerted }, 200, {});
}

/** Bestellbestätigung über Brevo (Inhalt und Widerrufsbelehrung: order-mail.js). */
async function sendOrderMail(session, env) {
  const items = (await stripe("checkout/sessions/" + session.id + "/line_items?limit=20", env)).data;
  const mail = buildOrderMail(session, items);
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": env.BREVO_API_KEY, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      sender: ORDER_FROM,
      to: [mail.to],
      replyTo: { email: SELLER.email, name: "QIVA" },
      subject: mail.subject,
      htmlContent: mail.html,
      textContent: mail.text,
      tags: ["bestellung"],
      headers: { "X-QIVA-Order": orderNumber(session) },
    }),
  });
  if (!res.ok) throw new Error("Bestellmail " + res.status + ": " + (await res.text()));
  console.log("Bestellmail", orderNumber(session), "an", mail.to.email.replace(/^(.).*@/, "$1…@"));
  return orderNumber(session);
}

/**
 * Warnmail an CONTACT_TO, wenn dieser Verkauf den Bestand einer Gruppe unter
 * `alertAt` gedrückt hat oder auf 0. Nur beim Überschreiten der Schwelle, nicht
 * bei jedem weiteren Verkauf darunter: vorher = nachher + verkaufte Flaschen.
 */
async function sendStockAlert(group, remaining, bottlesSold, env) {
  const { alertAt, where, hint } = STOCK_GROUPS[group];
  const before = remaining + bottlesSold;
  const empty = remaining === 0 && before > 0;
  const low = alertAt != null && remaining <= alertAt && before > alertAt;
  if (!empty && !low) return null;

  const subject = empty
    ? `[QIVA Bestand] ${where} ausverkauft`
    : `[QIVA Bestand] nur noch ${remaining} Flaschen ${where}`;
  const text = (empty
    ? `QIVA ist ${where} ausverkauft. Die Kauf-Links sind automatisch deaktiviert.\n\n`
    : `Nach dem letzten Verkauf sind ${where} noch ${remaining} Flaschen übrig.\n\n`)
    + hint + "\n\n"
    + "Nach Nachschub: `stock` in brevo-proxy/worker.js erhöhen, deployen und den Bestand "
    + "einmal anstossen (siehe CLAUDE.md, Abschnitt Lagerbestand).\n";
  try {
    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": env.BREVO_API_KEY, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ sender: ORDER_FROM, to: [{ email: CONTACT_TO }], subject, textContent: text, tags: ["bestand"] }),
    });
    if (!res.ok) throw new Error(res.status + ": " + (await res.text()));
    console.log("Bestandswarnung", group, remaining);
    return { group, remaining };
  } catch (e) {
    console.error("Bestandswarnung fehlgeschlagen", group, String(e));
    return null;
  }
}

async function handleStockSync(request, env) {
  const auth = request.headers.get("Authorization") || "";
  if (!timingSafeEqual(auth, "Bearer " + env.STRIPE_WEBHOOK_SECRET)) {
    return json({ error: "Nicht erlaubt" }, 401, {});
  }
  const results = {};
  for (const group of Object.keys(STOCK_GROUPS)) results[group] = await syncGroup(group, env);
  return json({ ok: true, results }, 200, {});
}

/** Zählt die Verkäufe einer Gruppe neu und setzt die Grenzen aller ihrer Links. */
async function syncGroup(group, env) {
  const { stock, links } = STOCK_GROUPS[group];
  const counts = {};
  let sold = 0;
  for (const [id, bottles] of Object.entries(links)) {
    counts[id] = await countCompletedSessions(id, env);
    sold += counts[id] * bottles;
  }
  const remaining = Math.max(0, stock - sold);

  for (const [id, bottles] of Object.entries(links)) {
    const more = Math.floor(remaining / bottles);
    const params = more > 0
      ? { active: "true", "restrictions[completed_sessions][limit]": String(counts[id] + more) }
      : { active: "false" };
    await stripe("payment_links/" + id, env, params);
  }
  console.log("Bestand", group, JSON.stringify({ stock, sold, remaining, counts }));
  return { group, stock, sold, remaining };
}

async function countCompletedSessions(linkId, env) {
  let n = 0;
  let after = "";
  for (;;) {
    const q = "checkout/sessions?limit=100&status=complete&payment_link=" + linkId + (after ? "&starting_after=" + after : "");
    const page = await stripe(q, env);
    n += page.data.length;
    if (!page.has_more) return n;
    after = page.data[page.data.length - 1].id;
  }
}

async function stripe(path, env, form) {
  const res = await fetch("https://api.stripe.com/v1/" + path, {
    method: form ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + env.STRIPE_SECRET_KEY,
      ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error("Stripe " + res.status + " " + path + ": " + JSON.stringify(data.error || data));
  return data;
}

/** Stripe-Signatur prüfen: HMAC-SHA256 über "<t>.<body>", höchstens 5 Minuten alt. */
async function verifyStripeSignature(raw, header, secret) {
  if (!header) return false;
  const parts = header.split(",").map((p) => p.split("="));
  const t = (parts.find(([k]) => k === "t") || [])[1];
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;

  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(t + "." + raw));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return sigs.some((s) => timingSafeEqual(s, hex));
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", ...cors },
  });
}
