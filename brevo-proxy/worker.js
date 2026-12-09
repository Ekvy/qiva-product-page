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
  async scheduled(_event, env) {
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
