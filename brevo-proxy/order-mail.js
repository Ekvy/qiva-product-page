/**
 * Bestellbestätigung nach einem Stripe-Checkout.
 *
 * Wird vom Worker nach `checkout.session.completed` verschickt (über Brevo).
 * Für Lieferungen nach Deutschland enthält sie die Widerrufsbelehrung und das
 * Muster-Widerrufsformular: Nach § 312f BGB muss die Kundin beides nach dem
 * Kauf auf einem dauerhaften Datenträger bekommen, ein Link reicht nicht, und
 * die Stripe-Quittung kann das nicht.
 *
 * Der Belehrungstext folgt dem gesetzlichen Muster (Anlage 1 zu Art. 246a § 1
 * EGBGB) und bleibt deshalb bewusst beim "Sie". Wer ihn umformuliert, verliert
 * die Schutzwirkung des Musters. Nicht juristisch geprüft.
 */

export const SELLER = {
  name: "Ekat Levy GmbH",
  address: "Sinserstrasse 67, 6330 Cham, Schweiz",
  email: "info@ekatlevy.de",
};

// Adresse für Rücksendungen aus Deutschland: das Lager von MLNT (Malantis), zugesagt am
// 09.12.2026. Steht im Satz „… an <Adresse> zurückzusenden", daher das Komma am Ende.
// Bei null fällt die Mail auf „die Adresse, die wir Ihnen … mitteilen" zurück.
export const RETURN_ADDRESS_DE =
  "Malantis GmbH, c/o QIVA Retouren, Bruno-Bürgel-Weg 69-81, 12439 Berlin, Deutschland,";

const COUNTRY = { CH: "Schweiz", DE: "Deutschland", AT: "Österreich", LI: "Liechtenstein" };

const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function money(cents, currency) {
  const v = (cents / 100).toFixed(2).replace(".", ",");
  return currency.toUpperCase() === "EUR" ? v + " €" : "CHF " + v;
}

export function orderNumber(session) {
  return "QV-" + session.id.slice(-8).toUpperCase();
}

/**
 * @param session  Stripe Checkout Session (aus dem Webhook)
 * @param items    Zeilen aus /checkout/sessions/{id}/line_items
 * @returns {{subject, html, text, to}}
 */
export function buildOrderMail(session, items) {
  const cur = session.currency;
  const cust = session.customer_details || {};
  const ship = (session.collected_information && session.collected_information.shipping_details)
    || session.shipping_details || { name: cust.name, address: cust.address };
  const addr = ship.address || {};
  const country = addr.country || "CH";
  const isDE = country === "DE";
  const firstName = String(ship.name || cust.name || "").trim().split(/\s+/)[0] || "";
  const nr = orderNumber(session);
  const date = new Date(session.created * 1000).toLocaleDateString("de-CH", { timeZone: "Europe/Zurich" });
  const t = session.total_details || {};

  const rows = items.map((i) =>
    row(esc(i.description) + (i.quantity > 1 ? " &times; " + i.quantity : ""), money(i.amount_subtotal, cur)));
  if (t.amount_discount) rows.push(row("Rabatt", "&minus;&nbsp;" + money(t.amount_discount, cur), "#6f8a47"));
  rows.push(row("Versand", t.amount_shipping ? money(t.amount_shipping, cur) : "kostenlos"));

  const addressLines = [ship.name, addr.line1, addr.line2, [addr.postal_code, addr.city].filter(Boolean).join(" "),
    COUNTRY[country] || country].filter(Boolean).map(esc).join("<br />");

  const subject = "Danke für deine Bestellung bei QIVA (" + nr + ")";

  const html = `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#efe3d2;font-family:'Inter',Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#efe3d2;"><tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;background:#f6efe4;border-radius:26px;overflow:hidden;box-shadow:0 20px 46px -20px rgba(74,58,52,.4);">

  <tr><td align="center" style="background:#43332e;padding:34px 24px 30px;">
    <div style="font-family:'Bebas Neue','Arial Narrow',Arial,sans-serif;font-size:42px;letter-spacing:.32em;color:#f6efe4;padding-left:.32em;">QIVA</div>
    <div style="font-size:11px;letter-spacing:.42em;color:#cdf3a0;text-transform:uppercase;margin-top:10px;padding-left:.42em;">Sculpt · Glow · Care</div>
  </td></tr>

  <tr><td style="padding:44px 44px 10px;">
    <p style="margin:0 0 6px;font-size:12px;letter-spacing:.28em;text-transform:uppercase;color:#6f8a47;font-weight:600;">Bestellung eingegangen</p>
    <h1 style="margin:0 0 18px;font-family:'Bebas Neue','Arial Narrow',Arial,sans-serif;font-weight:400;font-size:38px;line-height:1.02;color:#43332e;">Danke${firstName ? ", " + esc(firstName) : ""}!</h1>
    <p style="margin:0 0 8px;font-size:16px;line-height:1.65;color:#463830;">Deine Bestellung ist bei uns angekommen, und wir machen sie jetzt für den Versand bereit. Die Lieferung dauert in der Regel 2 bis 5 Werktage.</p>
    <p style="margin:0;font-size:14px;line-height:1.6;color:#6b5950;">Bestellnummer <strong>${nr}</strong> · ${date}</p>
  </td></tr>

  <tr><td style="padding:22px 44px 6px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #e2d6c4;">
      ${rows.join("")}
      <tr><td style="padding:14px 0 4px;font-size:17px;font-weight:700;color:#43332e;">Gesamt</td>
          <td align="right" style="padding:14px 0 4px;font-size:17px;font-weight:700;color:#43332e;">${money(session.amount_total, cur)}</td></tr>
      <tr><td colspan="2" align="right" style="padding:0 0 4px;font-size:12px;color:#9a877a;">inkl. ${money(t.amount_tax || 0, cur)} MwSt.</td></tr>
    </table>
  </td></tr>

  <tr><td style="padding:18px 44px 30px;">
    <p style="margin:0 0 6px;font-size:12px;letter-spacing:.22em;text-transform:uppercase;color:#6f8a47;font-weight:600;">Lieferadresse</p>
    <p style="margin:0;font-size:15px;line-height:1.6;color:#463830;">${addressLines}</p>
  </td></tr>

  <tr><td style="padding:0 44px 34px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#efe6cf;border-radius:16px;">
      <tr><td style="padding:20px 22px;font-size:14px;line-height:1.6;color:#463830;">
        <strong>Kleiner Tipp für den Start:</strong> Der Pumpspender braucht beim ersten Mal ein paar Stösse, bis die Creme kommt. Das ist ganz normal, so bleibt sie luftdicht und frisch.
      </td></tr>
    </table>
  </td></tr>

  ${isDE ? withdrawalHtml() : ""}

  <tr><td style="padding:0 44px 40px;">
    <p style="margin:0;font-size:13px;line-height:1.6;color:#9a877a;">Es gelten unsere <a href="https://qiva.ch/agb.html" style="color:#6f8a47;">AGB</a>${isDE ? "" : " (für Bestellungen in der Schweiz besteht kein Widerrufsrecht)"}. Fragen zu deiner Bestellung? Antworte einfach auf diese Mail oder schreib uns an <a href="mailto:${SELLER.email}" style="color:#6f8a47;">${SELLER.email}</a>.</p>
  </td></tr>

  <tr><td align="center" style="background:#43332e;padding:28px 24px;">
    <div style="font-family:'Bebas Neue','Arial Narrow',Arial,sans-serif;font-size:20px;letter-spacing:.3em;color:#f6efe4;padding-left:.3em;">QIVA</div>
    <p style="margin:12px 0 0;font-size:12px;line-height:1.6;color:rgba(247,240,230,.72);">Active Sculpt Body Cream · Vegan · Handmade in Germany<br />QIVA ist eine Marke der ${SELLER.name} · ${SELLER.address}</p>
  </td></tr>

</table></td></tr></table>
</body></html>`;

  const text = [
    `Danke${firstName ? ", " + firstName : ""}!`,
    "",
    "Deine Bestellung ist bei uns angekommen. Die Lieferung dauert in der Regel 2 bis 5 Werktage.",
    `Bestellnummer ${nr} · ${date}`,
    "",
    ...items.map((i) => `${i.description}${i.quantity > 1 ? " x " + i.quantity : ""}: ${money(i.amount_subtotal, cur)}`),
    ...(t.amount_discount ? [`Rabatt: -${money(t.amount_discount, cur)}`] : []),
    `Versand: ${t.amount_shipping ? money(t.amount_shipping, cur) : "kostenlos"}`,
    `Gesamt: ${money(session.amount_total, cur)} (inkl. ${money(t.amount_tax || 0, cur)} MwSt.)`,
    "",
    "Lieferadresse:",
    [ship.name, addr.line1, addr.line2, [addr.postal_code, addr.city].filter(Boolean).join(" "), COUNTRY[country] || country].filter(Boolean).join("\n"),
    "",
    ...(isDE ? [withdrawalText(), ""] : []),
    "Es gelten unsere AGB: https://qiva.ch/agb.html",
    `Fragen? ${SELLER.email}`,
    "",
    `QIVA ist eine Marke der ${SELLER.name}, ${SELLER.address}`,
  ].join("\n");

  return { subject, html, text, to: { email: cust.email, name: ship.name || cust.name || undefined } };
}

function row(label, value, color) {
  return `<tr><td style="padding:12px 0;border-bottom:1px solid #e2d6c4;font-size:15px;color:${color || "#463830"};">${label}</td>` +
    `<td align="right" style="padding:12px 0;border-bottom:1px solid #e2d6c4;font-size:15px;color:${color || "#463830"};white-space:nowrap;">${value}</td></tr>`;
}

function returnTo() {
  return RETURN_ADDRESS_DE
    || "die Adresse, die wir Ihnen auf Ihre Widerrufserklärung hin per E-Mail mitteilen,";
}

function withdrawalParagraphs() {
  const s = `${SELLER.name}, ${SELLER.address}, E-Mail: ${SELLER.email}`;
  return [
    ["h", "Widerrufsbelehrung"],
    ["b", "Widerrufsrecht"],
    ["p", "Sie haben das Recht, binnen vierzehn Tagen ohne Angabe von Gründen diesen Vertrag zu widerrufen."],
    ["p", "Die Widerrufsfrist beträgt vierzehn Tage ab dem Tag, an dem Sie oder ein von Ihnen benannter Dritter, der nicht der Beförderer ist, die Waren in Besitz genommen haben bzw. hat."],
    ["p", `Um Ihr Widerrufsrecht auszuüben, müssen Sie uns (${s}) mittels einer eindeutigen Erklärung (z. B. ein mit der Post versandter Brief oder E-Mail) über Ihren Entschluss, diesen Vertrag zu widerrufen, informieren. Sie können dafür das unten stehende Muster-Widerrufsformular verwenden, das jedoch nicht vorgeschrieben ist.`],
    ["p", "Zur Wahrung der Widerrufsfrist reicht es aus, dass Sie die Mitteilung über die Ausübung des Widerrufsrechts vor Ablauf der Widerrufsfrist absenden."],
    ["b", "Folgen des Widerrufs"],
    ["p", "Wenn Sie diesen Vertrag widerrufen, haben wir Ihnen alle Zahlungen, die wir von Ihnen erhalten haben, einschließlich der Lieferkosten (mit Ausnahme der zusätzlichen Kosten, die sich daraus ergeben, dass Sie eine andere Art der Lieferung als die von uns angebotene, günstigste Standardlieferung gewählt haben), unverzüglich und spätestens binnen vierzehn Tagen ab dem Tag zurückzuzahlen, an dem die Mitteilung über Ihren Widerruf dieses Vertrags bei uns eingegangen ist. Für diese Rückzahlung verwenden wir dasselbe Zahlungsmittel, das Sie bei der ursprünglichen Transaktion eingesetzt haben, es sei denn, mit Ihnen wurde ausdrücklich etwas anderes vereinbart; in keinem Fall werden Ihnen wegen dieser Rückzahlung Entgelte berechnet."],
    ["p", "Wir können die Rückzahlung verweigern, bis wir die Waren wieder zurückerhalten haben oder bis Sie den Nachweis erbracht haben, dass Sie die Waren zurückgesandt haben, je nachdem, welches der frühere Zeitpunkt ist."],
    ["p", `Sie haben die Waren unverzüglich und in jedem Fall spätestens binnen vierzehn Tagen ab dem Tag, an dem Sie uns über den Widerruf dieses Vertrags unterrichten, an ${returnTo()} zurückzusenden oder zu übergeben. Die Frist ist gewahrt, wenn Sie die Waren vor Ablauf der Frist von vierzehn Tagen absenden.`],
    ["p", "Sie tragen die unmittelbaren Kosten der Rücksendung der Waren."],
    ["p", "Sie müssen für einen etwaigen Wertverlust der Waren nur aufkommen, wenn dieser Wertverlust auf einen zur Prüfung der Beschaffenheit, Eigenschaften und Funktionsweise der Waren nicht notwendigen Umgang mit ihnen zurückzuführen ist."],
    ["h", "Muster-Widerrufsformular"],
    ["p", "(Wenn Sie den Vertrag widerrufen wollen, dann füllen Sie bitte dieses Formular aus und senden Sie es zurück.)"],
    ["l", [
      `An ${s}`,
      "Hiermit widerrufe(n) ich/wir (*) den von mir/uns (*) abgeschlossenen Vertrag über den Kauf der folgenden Waren (*)/die Erbringung der folgenden Dienstleistung (*)",
      "Bestellt am (*)/erhalten am (*)",
      "Name des/der Verbraucher(s)",
      "Anschrift des/der Verbraucher(s)",
      "Unterschrift des/der Verbraucher(s) (nur bei Mitteilung auf Papier)",
      "Datum",
    ]],
    ["p", "(*) Unzutreffendes streichen."],
  ];
}

function withdrawalHtml() {
  const P = "margin:0 0 10px;font-size:13px;line-height:1.6;color:#463830;";
  const body = withdrawalParagraphs().map(([k, v]) => {
    if (k === "h") return `<p style="margin:18px 0 8px;font-size:12px;letter-spacing:.22em;text-transform:uppercase;color:#6f8a47;font-weight:600;">${v}</p>`;
    if (k === "b") return `<p style="${P}font-weight:700;">${v}</p>`;
    if (k === "l") return `<ul style="margin:0 0 10px;padding-left:18px;font-size:13px;line-height:1.6;color:#463830;">${v.map((x) => `<li style="margin-bottom:4px;">${x}</li>`).join("")}</ul>`;
    return `<p style="${P}">${v}</p>`;
  }).join("");
  return `<tr><td style="padding:0 44px 30px;"><div style="border:1px solid #e2d6c4;border-radius:16px;padding:6px 22px 14px;">${body}</div></td></tr>`;
}

function withdrawalText() {
  return withdrawalParagraphs().map(([k, v]) =>
    k === "h" ? "\n" + v.toUpperCase() : k === "l" ? v.map((x) => "* " + x).join("\n") : v).join("\n\n");
}
