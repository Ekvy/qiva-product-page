# QIVA — Produktseite

Statische One-Page-Site für die *QIVA Sculpt* Body Cream, gehostet auf GitHub Pages unter
**https://qiva.ch**. Kein Build-Schritt, kein Framework, keine Abhängigkeiten — reines
HTML/CSS/JS, direkt aus dem Repo-Root ausgeliefert.

Lokal ansehen:

```bash
python3 -m http.server 8080     # http://localhost:8080
```

Genau Port **8080** (oder `127.0.0.1:8080`) verwenden — nur diese Origins stehen in der
CORS-Allow-List des Newsletter-Workers. Unter einem anderen Port schlägt die Anmeldung mit
403 fehl.

---

## Commit-Konvention

Es gibt **keinen** Auto-Commit. Ein früherer `Stop`-Hook in `.claude/settings.json` führte
nach jedem Turn `git add -A && git commit && git push` aus; er wurde entfernt, weil er
ungeprüft alles mitnahm, was im Arbeitsverzeichnis lag. Nicht wieder einführen.

Stattdessen gilt:

- **Am Ende einer abgeschlossenen Aufgabe committen**, nicht nach jedem Einzelschritt.
- Vor `git add` einmal `git status` lesen und prüfen, *was* mitgeht. Kein `git add -A` im
  Blindflug.
- Commit-Message: erste Zeile beschreibt die Wirkung, der Rumpf das *Warum* — vor allem, wenn
  eine überraschende Plattform-Eigenheit der Grund war (davon gibt es hier mehrere).
- **Push deployt live.** `main` ist der Produktions-Branch, GitHub Pages baut binnen ~20 s.
  Es gibt keine Staging-Umgebung. Vor dem Push fragen.

---

## Deployment

| | |
|---|---|
| Hosting | GitHub Pages, Repo `Ekvy/qiva-product-page`, Branch `main`, Ordner `/` |
| Domain | `qiva.ch`, via `CNAME`-Datei im Root |
| HTTPS | Let's Encrypt, *Enforce HTTPS* aktiv |
| Weiterleitungen | `http://` → `https://`, `www.` → Apex, alles auf `https://qiva.ch/` |

Die `CNAME`-Datei wird **auch von GitHub selbst geschrieben**, sobald jemand im UI unter
*Settings → Pages* die Custom Domain ändert. Das erzeugt Commits direkt auf `main` und lässt
das lokale Repo zurückfallen — nach solchen Eingriffen `git pull`, sonst wird der nächste Push
abgelehnt.

`ekvy.github.io/qiva-product-page/` leitet mit 301 auf `qiva.ch` weiter. Diese Origin steht
weiterhin in der Worker-Allow-List und in `canonical`-Tags berücksichtigt.

---

## DNS — Hostpoint, nicht hosttech

Die Domain ist bei **Hostpoint** registriert *und* die Zone wird dort verwaltet. Die
Nameserver zeigten aber lange auf hosttech (`ns1/ns2/ns3.hostserv.eu`) — ein Überbleibsel
eines Registrar-Transfers, denn ein Transfer verschiebt die Domain, nicht die Delegation.
Folge: Die im Hostpoint-Panel gepflegte Zone wurde von niemandem abgefragt, alle Resolver
bekamen weiter hosttechs Parking-IP.

**Falls DNS-Änderungen scheinbar wirkungslos bleiben**, zuerst die Delegation prüfen, nicht
die Records:

```bash
dig +norecurse NS qiva.ch @a.nic.ch     # muss ns/ns2/ns3.hostpoint.ch liefern
dig +short qiva.ch A @ns.hostpoint.ch   # autoritativ, umgeht jeden Cache
```

Ein öffentlicher Resolver taugt hier nicht als Beweis — negative Antworten werden
zwischengespeichert, neue TXT-Records tauchen dort teils Minuten später auf als beim
autoritativen Server.

In der Zone liegen neben den GitHub-A/AAAA-Records auch **MX für Hostpoint-Mail**, ein
SPF-TXT und ein Wildcard `*.qiva.ch → 217.26.48.101`. Explizite Records gewinnen immer über
den Wildcard.

- **MX und den SPF-TXT nie anfassen** — darüber läuft die Geschäftsmail.
- Der SPF nutzt `v=spf1 redirect=spf.mail.hostpoint.ch`. Ein `redirect=`-Modifier schluckt
  alles Nachfolgende; einen `include:` einfach anzuhängen funktioniert **nicht**. Brevo
  braucht hier zum Glück keine SPF-Änderung (eigene Return-Path-Domain).

---

## Newsletter

```
Formular (js/main.js)  ──POST──▶  Cloudflare Worker  ──▶  Brevo Double-Opt-In
                                  (hält den API-Key)
```

Der Worker existiert nur, damit der Brevo-API-Key nicht im öffentlichen Seiten-Code steht.

### Cloudflare Worker

| | |
|---|---|
| Name | `qiva-newsletter` |
| URL | `https://qiva-newsletter.bold-dew-8a6f.workers.dev` |
| Quelle | `brevo-proxy/worker.js`, Config `brevo-proxy/wrangler.toml` |
| Secret | `BREVO_API_KEY` (Typ *Secret*, nicht *Text*) |

Deployen — `wrangler` liegt via `npx` bereit, kein globales Install nötig:

```bash
set -a; source .env; set +a
cd brevo-proxy
npx wrangler deploy
npx wrangler tail                                              # Live-Logs
printf '%s' "$BREVO_API_KEY" | npx wrangler secret put BREVO_API_KEY   # nur bei Key-Wechsel
```

**Rollout-Rennen:** Ein `secret put` erzeugt eine neue Worker-Version. Für etwa eine Minute
bedienen beide Versionen Anfragen, ein Test direkt danach kann noch die alte treffen und
`{"error":"BREVO_API_KEY fehlt"}` liefern. Kein Fehler — abwarten und wiederholen.

Die URL ist zusätzlich in `js/main.js` hinterlegt (`NEWSLETTER_ENDPOINT`). Wird der Worker
umbenannt, muss diese Zeile mit. Solange dort der Platzhalter `DEINE-WORKER-URL` steht, zeigt
das Formular nur „Danke!" und sendet nichts — eine bewusste Schutzabfrage, die die Seite ohne
Worker nicht kaputt aussehen lässt. Die Zeichenkette `DEINE-WORKER-URL` kommt deshalb legitim
noch einmal in der Prüfung selbst vor; ein Treffer beim Grep ist normal.

### Kontaktformular

Läuft über denselben Worker, Route **`/kontakt`**. Der Wurzelpfad bleibt der Newsletter —
absichtlich, damit die schon eingetragene Worker-URL unverändert weiterfunktioniert.

`kontakt.html` → `js/main.js` → `POST <worker>/kontakt` → Brevo `/v3/smtp/email` →
`info@ekatlevy.de`. Vorher baute das Formular nur einen `mailto:`-Link; das scheiterte bei
allen ohne eingerichtetes Mailprogramm, und die Nachricht kam nie an.

**Absender ist `newsletter@qiva.ch`, nicht die Adresse des Besuchers.** Letzteres wäre
naheliegend, würde aber an DMARC scheitern — wir dürfen nicht im Namen fremder Domains senden,
die Mail landete im Spam oder würde abgewiesen. Die Besucheradresse steht in `replyTo`, ein
Klick auf „Antworten" geht also trotzdem direkt an die Person.

Versendet wird nur `textContent`, kein HTML — so kann eine eingesandte Nachricht keine
Markup-Reste in den Posteingang tragen. Felder werden auf Länge begrenzt (Name 100, Betreff
150, Nachricht 5000 Zeichen), das Honeypot-Feld `website` gilt für beide Formulare.

### Brevo

| | |
|---|---|
| Konto | `info@ekatlevy.de`, Free-Plan (300 Mails/Tag) |
| Liste | `QIVA Newsletter` → **ID 4** |
| DOI-Template | **ID 4** |
| Absender | `QIVA <newsletter@qiva.ch>`, Sender-ID 2 |
| Attribute | `QUELLE`, `RABATTCODE` (beide Text, Pflicht) |

**Die wichtigste Falle:** `/contacts/doubleOptinConfirmation` akzeptiert ausschließlich
Brevos eigene **DOI-System-Templates** — jene, mit denen das Konto initial bestückt wird. Ein
von Hand unter *Templates* angelegtes Template wird abgelehnt:

```json
{"code":"invalid_parameter","message":"An active DOI template does not exist"}
```

…und zwar auch dann, wenn es aktiv ist und den korrekten Tag `{{ doubleoptin }}` enthält. Die
DOI-Eigenschaft lässt sich nachträglich **nicht** setzen. Deshalb wurde das QIVA-Design in das
System-Template 4 hineingeschrieben, statt ein neues anzulegen. `DOI_TEMPLATE_ID` niemals auf
ein frisch erstelltes Template zeigen lassen.

**Brevo deaktiviert API-Schlüssel nach 3 Monaten ohne Nutzung.** Am 02.11.2026 traf das den
Schlüssel „Newsletter"; danach scheiterte jede Anmeldung mit `{"error":"Brevo-Fehler","status":401}`
(Brevo: „API Key is not enabled"), unbemerkt bis Dezember. Reaktivieren unter *Settings → SMTP &
API → API Keys*. Seitdem ruft der Worker per Cron (montags, `scheduled()` in `worker.js`)
einmal pro Woche `/v3/account` auf, damit der Schlüssel als benutzt gilt.

Der Bestätigungslink im Template ist `{{ doubleoptin }}` — **nicht** `{{ params.DOIurl }}`.

Die Attribute `QUELLE` und `RABATTCODE` müssen im Konto existieren, sonst quittiert Brevo
jede Anmeldung mit 400.

**Eine Mail, und der Code steht bewusst nicht darin.** Die Opt-In-Mail zeigt nur „10 % Rabatt"
als Teaser; der Code `QIVA10` erscheint erst **nach** dem Bestätigungsklick, im Overlay auf
`qiva.ch/?nl=ok#kaufen`. So bleibt der Klick der Preis für den Rabatt.

Es gibt **keine** Mail nach der Bestätigung, und das ist keine Nachlässigkeit: Der DOI-Endpunkt
leitet nach dem Klick nur auf `redirectionUrl` weiter, Brevos „final confirmation"-Template
feuert dabei nicht, und eine Automation existiert im Konto nicht. Wer den Code zusätzlich per
Mail schicken will, muss in Brevo unter *Automations* einen Ablauf anlegen (Auslöser: Kontakt
zu Liste 4 hinzugefügt → Template 6 senden). Das geht **nur** über die Brevo-Oberfläche, die
API hat dafür keine Endpunkte.

Folge des aktuellen Aufbaus: Wer den Tab nach dem Bestätigen schließt, hat den Code verloren.
Templates 5 und 6 sind überholte Entwürfe, deaktiviert und mit `[UNBENUTZT]` präfixiert —
Template 6 enthält das fertige Willkommens-Design samt Code, falls die Automation später doch
gebaut wird.

Nach der Bestätigung landet der Nutzer auf `qiva.ch/?nl=ok#kaufen`; `js/main.js` blendet daraus
das Gutschein-Overlay ein.

### Newsletter testen

- **Immer eine frische Adresse.** Liegt für eine Adresse bereits eine DOI-Anfrage vor,
  antwortet Brevo mit `204` statt `201` und verschickt nichts. Der Worker wertet beide als
  Erfolg (damit ein Doppelklick im Formular kein Fehler ist), das Formular zeigt also „Danke!",
  obwohl keine Mail rausging.
- **Die Kontaktliste bleibt bis zur Bestätigung leer.** Brevo legt den Kontakt erst beim Klick
  an. Eine leere Liste direkt nach der Anmeldung ist normal.
- **Maßgeblich ist das Event-Log**, nicht die Kontaktliste: Brevo → *Statistics → Email →
  Logs* bzw. `/smtp/statistics/events?email=…`. Dort stehen `requests`, `delivered`, `opened`,
  `clicks` und der sichtbare Absender.

Ein Fehler im Formular liefert dem Browser bewusst nur ein generisches `{"error":"Brevo-Fehler"}`.
Die Klartext-Meldung von Brevo steht im Worker-Log (`npx wrangler tail`) — oder man wiederholt
den Aufruf direkt gegen `https://api.brevo.com/v3/contacts/doubleOptinConfirmation`.

---

## Stripe (Kasse)

Gekauft wird über **Stripe Payment Links**, kein eigener Shop-Code. Konto „Ekat Levy GmbH",
Live-Modus. Für Claude gibt es den eingeschränkten Schlüssel `STRIPE_SECRET_KEY` in `.env`:
Produkte, Preise, Payment Links, Versandtarife, Coupons/Promotion Codes, Tax-Einstellungen
schreiben; Checkout Sessions, Charges, PaymentIntents lesen. **Keine** Auszahlungen, Kunden,
Erstattungen. Änderungen an Links und Preisen wirken sofort auf die echte Kasse.

| Objekt | ID / Wert |
|---|---|
| Produkt | `prod_Um9kpeLwHeZ4D9` „QIVA Sculpt Active Sculpt Body Cream" |
| Preis CH | `price_1TmbRHRzAWy7nk9fKsETK86l`, CHF 34,90 inkl. MWST |
| Link 1 Flasche (CH) | `plink_1Uk2dxRzAWy7nk9fVo2uD8F0`, Versand `shr_1Uk2dTRzAWy7nk9fCijp2wcw` CHF 7,90 |
| Link 2er-Set (CH) | `plink_1Uk2dyRzAWy7nk9fR72RfMVy`, Versand `shr_1Uk2dURzAWy7nk9fPaMeQFgb` gratis |
| Alter Link (bis Dez. 2026) | `plink_1TtoFfRzAWy7nk9fVRxwiKXx`, ohne Versand; nach dem Umstieg deaktivieren |
| Winter-Code | `WINTER10`, 10 %, gültig bis 15.01.2027 23:59 |
| Newsletter-Code | `QIVA10`, 10 %, seit Dez. 2026 im Overlay |
| Alt-Code | `QIVA20`, 20 %, neu angelegt bis 30.06.2027 für alle, die sich bis Dez. 2026 angemeldet haben (der erste QIVA20 lief am 31.08.2026 ab) |

Stripe Tax ist aktiv (Firmensitz CH, Schweizer Registrierung). Preise und Versand sind
**inklusive** Steuer.

**Payment Links können ihre Versandoption nicht ändern** (die API erlaubt bei bestehenden
Links nur Menge, Aktiv-Status, Grenzen u. ä.). Neuer Versandpreis heisst: neuen Link anlegen
und die URL in `index.html` und `js/main.js` tauschen. Bei Coupon-Namen mit `%` mit
`--data-urlencode` senden, sonst lehnt Stripe den Request mit einer nichtssagenden Meldung ab.

### Bestellbestätigung

Stripe-Quittungen reichen nicht: Kundinnen in Deutschland müssen die Widerrufsbelehrung nach dem
Kauf auf einem dauerhaften Datenträger bekommen (§ 312f BGB). Deshalb verschickt der Worker beim
Webhook `checkout.session.completed` (nur bei `payment_status` paid) eine eigene Mail über Brevo,
Absender `newsletter@qiva.ch`, `replyTo` info@ekatlevy.de. Inhalt in `brevo-proxy/order-mail.js`.
Bei Lieferland DE hängt sie Widerrufsbelehrung und Muster-Formular an; der Text folgt wörtlich dem
gesetzlichen Muster und siezt deshalb, nicht umformulieren. Rücksendungen aus DE gehen
an das MLNT-Lager in Berlin (`RETURN_ADDRESS_DE`, zugesagt 09.12.2026, Annahme vorerst kostenlos). Erst Bestand, dann Mail: scheitert die Mail, wiederholt Stripe
den Webhook, der Bestandsabgleich ist wiederholbar.

### Bewertungsanfrage

Täglich 08:00 UTC (Cron `0 8 * * *`, `sendReviewRequests` in `worker.js`) bekommt jede bezahlte,
nicht erstattete QIVA-Bestellung von genau vor 10 Tagen einmal die Mail aus
`brevo-proxy/review-mail.js`. Die Sterne darin verlinken auf `bewertung.html?o=<Bestellnr>&t=<Token>&s=<n>`;
die Seite schickt an `POST /bewertung`, der Worker mailt die Bewertung an info@ekatlevy.de
(Betreff „[QIVA Kontakt] Bewertung …"). **Nur echte Käuferinnen:** entweder stimmt das Token aus dem
Mail-Link, oder Bestellnummer plus Kauf-E-Mail passen zu einer QIVA-Session in Stripe; sonst 403. Eine
Bewertung pro Bestellung (Merker `reviewed:<Nr>` in `REVIEW_OPTOUT`, sonst 409).
**Nichts wird automatisch veröffentlicht**; nur Bewertungen mit „Veröffentlichen erlaubt: ja" dürfen
auf die Seite, und erst echte Bewertungen rechtfertigen `review`/`aggregateRating` im JSON-LD.

- Rechtlich Werbung an Bestandskundinnen: zulässig nur mit Hinweis beim Kauf (steht im
  `custom_text` beider Payment Links, seit `REVIEW_SINCE` = 09.12.2026) und Abmeldelink in jeder
  Mail. Ältere Bestellungen bekommen deshalb keine Anfrage. Neue Payment Links brauchen den
  Hinweistext ebenfalls.
- Abmeldungen: `GET /bewertung-stopp`, gespeichert als SHA-256 der Adresse im KV-Namespace
  `REVIEW_OPTOUT`.
- Tokens: HMAC mit `STRIPE_WEBHOOK_SECRET`. Wird das Secret getauscht, werden Links aus schon
  verschickten Mails ungültig (Bewertungen kommen dann als „nicht verifiziert" an).
- Fällt ein Cron-Lauf aus, bekommt der betroffene Bestelltag keine Anfrage (kein Nachholen).

### Creator-Codes

`tools/creator.py` legt pro Creatorin einen Stripe-Rabattcode an (`add CODE "Name" [--prozent 15]`),
zeigt Bestellungen und Umsatz pro Code (`report`) und deaktiviert Codes (`stop CODE`). Erkennbar an
`metadata[creator]`; Coupons „Creator 10 %" usw. werden bei Bedarf angelegt. Ein Testcode
`TESTCREATOR` ist deaktiviert und kann bleiben.

### Lagerbestand

Stripe kennt keinen Bestand. Der Worker (`brevo-proxy/worker.js`, `STOCK_GROUPS`) hört auf den
Webhook `checkout.session.completed` (Route `/stripe-webhook`), zählt die Verkäufe aller Links
einer Bestandsgruppe neu und setzt deren `restrictions.completed_sessions.limit`, bzw.
deaktiviert sie bei 0. Gruppe `ch` = 60 Flaschen in Cham (Stand Dez. 2026). Bei Nachschub
`stock` erhöhen, deployen und einmal anstossen:

```bash
curl -X POST -H "Authorization: Bearer $STRIPE_WEBHOOK_SECRET" \
  https://qiva-newsletter.bold-dew-8a6f.workers.dev/stripe-stock-sync
```

**Bestandswarnung:** Drückt ein Verkauf den Bestand einer Gruppe auf `alertAt` oder darunter, geht
einmal eine Mail „[QIVA Bestand] …" an info@ekatlevy.de, ein zweites Mal bei 0. Gruppe `ch`: 10.
Für die künftige Gruppe `de` 60 setzen (MLNT: ca. 4 Wochen Vorlauf, Mindestmenge 250). Die Mail
kommt nach der Bestellmail und wirft nie, damit ein Fehler keinen Webhook-Retry auslöst. Der
Gmail-Filter für newsletter@qiva.ch muss „QIVA Bestand" ausnehmen, sonst landet sie im Archiv.

Worker-Secrets dafür: `STRIPE_SECRET_KEY` und `STRIPE_WEBHOOK_SECRET` (beide per
`wrangler secret put`, Werte aus `.env`).

---

## Secrets

`.env` im Repo-Root, Vorlage `.env.example`. Enthält `BREVO_API_KEY`,
`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `STRIPE_SECRET_KEY` (eingeschränkter Schlüssel
„Claude QIVA", `rk_live_…`) und `STRIPE_WEBHOOK_SECRET`. Ist in `.gitignore` und muss es bleiben.

Werte **nie** mit dem Datei-Tool lesen. Stattdessen in der Shell laden und durchreichen:

```bash
set -a; source .env; set +a
```

**Regel: erst die `.gitignore` erweitern, dann die Datei mit Zugangsdaten anlegen** — und mit
`git check-ignore -v <datei>` gegenprüfen, statt es anzunehmen.

Eine `.gitignore`-Regel für `.env` allein reicht nicht. Editoren legen daneben Swap- und
Backup-Dateien an (`.env.swp`, `.env~`), die den kompletten Klartext enthalten und von der
`.env`-Regel nicht erfasst werden. Die passenden Muster stehen bereits in der `.gitignore` und
gehören dort hin.

Cloudflare-Token: Vorlage *Edit Cloudflare Workers*, Account-Scope. Kein Global API Key.
Client-IP-Filter leer lassen — bei dynamischer IP sperrt er das Token sonst kommentarlos aus.

Brevo- und Cloudflare-Zugangsdaten lassen sich **nicht** per API erzeugen; beide müssen im
jeweiligen Dashboard geklickt werden.

---

## Dateien

```
index.html          Startseite (Produkt, Newsletter-Formular, Kauf-Sektion)
impressum.html  datenschutz.html  agb.html  kontakt.html  bewertung.html (noindex)
css/styles.css
js/main.js          Newsletter-Anbindung, Gutschein-Overlay, UI
brevo-proxy/        Cloudflare Worker (worker.js, order-mail.js, review-mail.js, wrangler.toml)
tools/creator.py    Creator-Rabattcodes in Stripe
CNAME               qiva.ch — von GitHub Pages mitverwaltet
robots.txt  sitemap.xml
README.md           Go-live-Ablauf Schritt 1–10 mit Status
```

`datenschutz.html` beschreibt den tatsächlichen Datenfluss (Brevo als Auftragsverarbeiter,
Double-Opt-In, Cloudflare-Proxy). Änderungen an der Newsletter-Mechanik müssen dort
nachgezogen werden — der Text ist **nicht** juristisch geprüft.

---

## Offen

- **Weiterleitung `newsletter@qiva.ch` bei Hostpoint.** Nicht mehr dringend: `replyTo` steht in
  Template 4 auf `info@ekatlevy.de`, Antworten kommen also an. Offen bleiben nur Bounce- und
  Fehlermeldungen fremder Mailserver — die gehen an die Absenderadresse, nicht an `replyTo`,
  und werden verworfen, solange das Postfach nicht existiert. Eine Weiterleitung genügt, ein
  eigenes Postfach ist nicht nötig.
- **Stripe-Testkauf** von der Live-Domain (README Schritt 8): Einzelflasche CHF 34,90 + 7,90
  Versand, 2er-Set versandfrei, Code WINTER10, Bestätigungsmail; danach prüfen, ob der Webhook
  die Grenzen der Links nachgezogen hat (`npx wrangler tail`, Zeile „Bestand ch").
- **Google Search Console** (Schritt 9): Domain-Property, Verifikations-TXT, Sitemap
  einreichen.
- **Schlusschecks** (Schritt 10): Rich Results Test, Social-Preview.
- **Deutschland-Verkauf** (USt-Nr. seit 06.12.2026): vor dem Start LUCID-Registrierung
  (Verpackungsgesetz, mit Bevollmächtigtem), Widerrufsbelehrung für DE, deutsche
  Steuerregistrierung in Stripe Tax, EUR-Preis 29,90 €, eigene Payment Links mit
  Bestandsgruppe `de` im Worker. Bis dahin bleibt `buyUrl: null` in `js/main.js`.

## Saisonale Gestaltung

Seit Dezember 2026 läuft die **Winter-Fassung**: kühlere Farbwerte in den `:root`-Variablen von
`css/styles.css` (Schneeweiss statt Sand, dunklere Mauve-„Winternacht" im Hero, Frost-Blau
`--frost`), reiner CSS-Schneefall (`.snow`, im Hero, im Winter-Abschnitt und in der
Kaufkarte) und der Abschnitt `#winter` anstelle der früheren Sommer-Edition `#sommer`. Mint
und Vanille bleiben, damit Seite und Etikett zusammenpassen.

- Die Abschnitte ohne Schneefall (Wirkung, Wirkstoffe, Anwendung, Details, Footer) bekommen
  ihre Winterakzente aus dem Block **„Winter-Akzente" am Ende von `css/styles.css`**:
  Eiskanten, Schneeflocken als Wasserzeichen (SVG in `--flake-wm`) und Aufzählungszeichen,
  eine Schneewehe über dem Footer. Für den Sommer genügt es, diesen Block zu entfernen.
- Der Abschnitt heisst bewusst **„Winter-Glow", nicht „Winter-Edition"** — es ist dasselbe
  Produkt, niemand soll eine eigene Rezeptur erwarten.
- Saisontexte bleiben kosmetisch („pflegt", „unterstützt"), keine Heilversprechen.
- Wo Schnee hinter Text fällt, muss der Text **deckend** sein (`--on-dark-mute` ist dort
  überschrieben) — sonst scheinen die Flocken durch die halbtransparenten Buchstaben.
- Zurück zum Sommer: die Sommer-Fassung steht in der Git-Historie vor dem Winter-Commit.
  Beim Wechsel `#sommer`/`#winter` auch Navigation, Footer und das JSON-LD
  (`hasPart`, `SiteNavigationElement`) mitziehen.

## Hero-Video

`assets/qiva-hero.mp4` — 1080×1080, 12 s, ohne Tonspur, 1,5 MB. Ersetzt das frühere
Produktfoto im Hero. Das Standbild `bottle-citrus.jpg` bleibt als `poster` und als Fallback
für Browser ohne Video.

Erzeugt mit Higgsfield (Seedance 2.0), Startbild `bottle-citrus.jpg`. Zwei Dinge, die dabei
zuverlässig schiefgehen und deshalb im Prompt ausgeschlossen sind:

- **Keine Makro-/Detailaufnahmen des Labels.** Kein Videomodell rendert kleine Typografie
  stabil; jede Annäherung erzeugt Buchstabensalat.
- **Nichts darf über die Etikettfläche laufen.** Sobald Creme oder Partikel das Label
  kreuzen, wird die Schrift dahinter neu erfunden und wirkt aufgemalt.

Das Seitenverhältnis ist ein **Parameter**, kein Prompttext — `aspect_ratio: "1:1"`. Steht es
nur im Prompt, ignoriert Higgsfield es und liefert seinen Standard. Gleiches gilt für den Ton:
`generate_audio: false`.

Der Master (1440×1440, unkomprimiert) liegt außerhalb des Repos in
`~/Documents/QIVA-Unterlagen/video/`. Aus ihm entsteht die ausgelieferte Datei — Ping-Pong für
die nahtlose Schleife, skaliert und komprimiert:

```bash
ffmpeg -i master.mp4 -filter_complex "
[0:v]split[fwd][rev];
[rev]reverse,trim=start=0.041667:end=6.0,setpts=PTS-STARTPTS[rv];
[fwd][rv]concat=n=2:v=1,scale=1080:1080,format=yuv420p[v]" \
  -map "[v]" -an -c:v libx264 -crf 26 -preset slow -movflags +faststart out.mp4
```

Die beiden `trim`-Werte entfernen je einen Frame — am Umkehrpunkt und am Schleifenpunkt —,
sonst entstehen dort Doppelbilder. Prüfen lässt sich der Rundlauf, indem man ersten und
letzten Frame per `psnr` vergleicht: über ~30 dB ist der Sprung unsichtbar, das Original ohne
Nachbearbeitung lag bei 13,9 dB.

## Strukturierte Daten: was bewusst fehlt

Die Search Console meldet für `qiva.ch` vier **nicht kritische** Hinweise. Zwei davon sind
behoben (`shippingDetails`, `hasMerchantReturnPolicy` im `Offer`). Die beiden anderen —
`review` und `aggregateRating` — bleiben offen, und zwar absichtlich: Es gibt keine echten
Kundenbewertungen. Erfundene Bewertungen verstoßen gegen Googles Richtlinien und können eine
manuelle Maßnahme gegen die Domain auslösen. Erst ergänzen, wenn echte Rezensionen vorliegen.

`hasMerchantReturnPolicy` steht auf `MerchantReturnNotPermitted`, weil die AGB genau das sagen:
Nach Schweizer Recht besteht bei Online-Käufen kein Widerrufsrecht, und ein freiwilliges
Rückgaberecht wird nicht gewährt. Ändern sich die AGB, muss dieser Wert mit.
