/**
 * Bewertungsanfrage: einmal pro Bestellung, 10 Tage nach dem Kauf (Cron in
 * worker.js). Die Sterne in der Mail sind Links auf qiva.ch/bewertung.html,
 * die Seite übernimmt die gewählte Sternzahl. Bestellnummer und Token im Link
 * belegen, dass die Bewertung von einer echten Käuferin kommt.
 *
 * Rechtlich ist das Werbung per E-Mail an Bestandskundinnen (CH: Art. 3 Abs. 1
 * lit. o UWG; DE: § 7 Abs. 3 UWG). Zulässig nur mit Hinweis schon beim Kauf (steht
 * im Text der Stripe-Kaufseiten) und Abmeldemöglichkeit in jeder Mail. Nicht
 * juristisch geprüft.
 */
import { SELLER } from "./order-mail.js";

const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function buildReviewMail({ firstName, email, reviewUrl, optOutUrl }) {
  const subject = "Wie gefällt dir QIVA?";
  const star = (n) => `<a href="${esc(reviewUrl + "&s=" + n)}" style="text-decoration:none;font-size:34px;line-height:1;color:#c9a227;padding:0 3px;" title="${n} von 5 Sternen">&#9733;</a>`;

  const html = `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${subject}</title></head>
<body style="margin:0;padding:0;background:#efe3d2;font-family:'Inter',Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#efe3d2;"><tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;background:#f6efe4;border-radius:26px;overflow:hidden;box-shadow:0 20px 46px -20px rgba(74,58,52,.4);">

  <tr><td align="center" style="background:#43332e;padding:34px 24px 30px;">
    <div style="font-family:'Bebas Neue','Arial Narrow',Arial,sans-serif;font-size:42px;letter-spacing:.32em;color:#f6efe4;padding-left:.32em;">QIVA</div>
    <div style="font-size:11px;letter-spacing:.42em;color:#cdf3a0;text-transform:uppercase;margin-top:10px;padding-left:.42em;">Sculpt · Glow · Care</div>
  </td></tr>

  <tr><td style="padding:44px 44px 8px;">
    <p style="margin:0 0 6px;font-size:12px;letter-spacing:.28em;text-transform:uppercase;color:#6f8a47;font-weight:600;">Deine Meinung zählt</p>
    <h1 style="margin:0 0 18px;font-family:'Bebas Neue','Arial Narrow',Arial,sans-serif;font-weight:400;font-size:38px;line-height:1.02;color:#43332e;">Hallo${firstName ? " " + esc(firstName) : ""}, wie gefällt dir QIVA?</h1>
    <p style="margin:0 0 10px;font-size:16px;line-height:1.65;color:#463830;">Du hast QIVA Sculpt jetzt ein paar Tage benutzt, und wir sind riesig gespannt, wie die Creme bei dir ankommt. Hast du eine Minute für uns? Ein Klick auf die Sterne genügt, ein paar Worte dazu freuen uns aber ganz besonders.</p>
  </td></tr>

  <tr><td align="center" style="padding:18px 44px 8px;">
    ${[1, 2, 3, 4, 5].map(star).join("")}
    <p style="margin:6px 0 0;font-size:12px;color:#9a877a;">1 Stern = gar nicht · 5 Sterne = ich liebe sie</p>
  </td></tr>

  <tr><td align="center" style="padding:22px 44px 34px;">
    <a href="${esc(reviewUrl)}" style="display:inline-block;background:#43332e;color:#f6efe4;text-decoration:none;font-weight:600;font-size:15px;padding:15px 30px;border-radius:999px;">Bewertung schreiben</a>
  </td></tr>

  <tr><td style="padding:0 44px 34px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#efe6cf;border-radius:16px;">
      <tr><td style="padding:20px 22px;font-size:14px;line-height:1.6;color:#463830;">
        <strong>Etwas nicht so, wie du es dir vorgestellt hast?</strong> Antworte einfach auf diese Mail. Wir lesen jede Nachricht selbst und helfen dir gerne weiter.
      </td></tr>
    </table>
  </td></tr>

  <tr><td style="padding:0 44px 36px;">
    <p style="margin:0;font-size:12px;line-height:1.6;color:#9a877a;">Diese Mail bekommst du einmalig nach deinem Kauf bei QIVA, wie beim Bestellen angekündigt. Wenn du keine solchen Anfragen mehr möchtest, <a href="${esc(optOutUrl)}" style="color:#6f8a47;">klick hier</a>. Mehr dazu in unserer <a href="https://qiva.ch/datenschutz.html" style="color:#6f8a47;">Datenschutzerklärung</a>.</p>
  </td></tr>

  <tr><td align="center" style="background:#43332e;padding:28px 24px;">
    <div style="font-family:'Bebas Neue','Arial Narrow',Arial,sans-serif;font-size:20px;letter-spacing:.3em;color:#f6efe4;padding-left:.3em;">QIVA</div>
    <p style="margin:12px 0 0;font-size:12px;line-height:1.6;color:rgba(247,240,230,.72);">Active Sculpt Body Cream · Vegan · Handmade in Germany<br />QIVA ist eine Marke der ${SELLER.name} · ${SELLER.address}</p>
  </td></tr>

</table></td></tr></table>
</body></html>`;

  const text = [
    `Hallo${firstName ? " " + firstName : ""}, wie gefällt dir QIVA?`,
    "",
    "Du hast QIVA Sculpt jetzt ein paar Tage benutzt, und wir sind riesig gespannt, wie die Creme bei dir ankommt.",
    "Hast du eine Minute für eine kurze Bewertung?",
    "",
    reviewUrl,
    "",
    "Etwas nicht so, wie du es dir vorgestellt hast? Antworte einfach auf diese Mail.",
    "",
    "Diese Mail bekommst du einmalig nach deinem Kauf bei QIVA. Keine solchen Anfragen mehr:",
    optOutUrl,
    "",
    `QIVA ist eine Marke der ${SELLER.name}, ${SELLER.address}`,
  ].join("\n");

  return { subject, html, text, to: { email } };
}
