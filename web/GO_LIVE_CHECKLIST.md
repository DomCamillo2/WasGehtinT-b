# Go-Live Checklist (30–45 Minuten)

Ziel: WasGehtTüb heute live schalten und erste Nutzer sauber onboarden.

## 0) Voraussetzungen (2 Min)

- GitHub Repo ist aktuell gepusht.
- Supabase Projekt läuft mit deinem finalen Schema + Seeds.
- Stripe Konto ist eingerichtet.

## 1) Vercel Deployment (10 Min)

1. Auf https://vercel.com `New Project` wählen.
2. Dein GitHub Repo importieren.
3. **Root Directory auf `web` setzen**.
4. Framework automatisch als Next.js erkennen lassen.
5. Noch nicht deployen, zuerst Env Vars setzen (nächster Schritt).

## 2) Environment Variablen setzen (8 Min)

In Vercel unter **Project Settings → Environment Variables** eintragen:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (oder `NEXT_PUBLIC_SUPABASE_ANON_KEY` als Fallback)
- `NEXT_PUBLIC_APP_URL` (vorerst Vercel Preview/Production URL)
- `SUPABASE_SECRET_KEY` (oder `SUPABASE_SERVICE_ROLE_KEY` als Fallback)
- `STRIPE_SECRET_KEY`
- `STRIPE_WEBHOOK_SECRET`
- `INTERNAL_ADMIN_EMAILS` (kommagetrennt)
- `EXTERNAL_EVENTS_REFRESH_TOKEN` (optional, aber empfohlen)
- `CRON_SECRET` (**required** for GitHub Actions → `/api/external-events/refresh` and `/api/cron/scrape`)
- `NewAPIFYKEY` (Apify token) + `APIFY_WEBHOOK_SECRET` (Instagram scrape, async via webhook)
- `GEMINI_API_KEY` (Instagram caption parse + optional category enrichment)
- `CLUBHAUS_EVENTS_URL` (override seasonal Clubhaus listing URL)
- `DIGINIGHTS_URLS` (optional; city paths currently 404 — prefer `https://diginights.com`)
- `PEXELS_API_KEY` (**empfohlen** für Discover: Stock-Herobilder server- und clientseitig; ohne Key bleiben viele Karten mit Buchstaben-Platzhalter. In Vercel als Secret für **Production** und ggf. **Preview** anlegen, danach **Redeploy**)

Dann ersten Production Deploy starten.

**Scheduling:** GitHub Actions workflow `External Events Sync` calls production:
- `POST /api/external-events/refresh` every 6h (full scraper set via `fetchExternalEvents`)
- `POST /api/cron/scrape` for Instagram
Add repository secrets `CRON_SECRET` and optionally `APP_BASE_URL` (`https://www.wasgehttueb.app`).

**PEXELS in Vercel hinterlegen:** [Project] → **Settings** → **Environment Variables** → Add: Name `PEXELS_API_KEY`, Wert = API-Key von [pexels.com/api](https://www.pexels.com/api/), Environments: Production (und optional Preview). Oder lokal mit Vercel CLI: `npx vercel env add PEXELS_API_KEY` (Anzeige/Import sensibler Werte in der interaktiven Eingabe).

## 3) Supabase Auth + Redirects (5 Min)

In Supabase Dashboard:

- **Authentication → URL Configuration**
- `Site URL`: deine Live-Domain (z. B. `https://wasgehttueb.de`)
- `Redirect URLs`: mindestens
  - `https://<deine-domain>/*`
  - `https://<dein-vercel-projekt>.vercel.app/*` (optional als Fallback)

## 4) Stripe Webhook live schalten (5 Min)

In Stripe Dashboard:

1. Developer → Webhooks → Add endpoint.
2. Endpoint URL: `https://<deine-domain>/api/stripe/webhook`
3. Relevante Events aktivieren (mindestens die, die dein Code verarbeitet).
4. Signing Secret kopieren und als `STRIPE_WEBHOOK_SECRET` in Vercel setzen.
5. Danach in Vercel **Redeploy** auslösen.

## 5) Domain + DNS (5–10 Min)

In Vercel:

1. `Settings → Domains`.
2. Domain verbinden (`wasgehttueb.de` oder Subdomain wie `app.wasgehttueb.de`).
3. DNS Records beim Provider setzen (A/CNAME laut Vercel).
4. Sobald aktiv: `NEXT_PUBLIC_APP_URL` auf die finale URL setzen.
5. Nochmal redeployen.

## 6) Live Smoke Test (5 Min)

Nach Deployment live testen:

- `/` Login/Registrierung mit Uni-Mail
- `/discover` lädt Events + Logos
- `/host` Party erstellen
- `/requests` Request sichtbar
- `/payments/success` erreichbar
- Stripe Test-Webhook kommt in `/host/webhooks` an

## 7) Erste Nutzer (Tag 1, 20–30 Min)

Minimaler Launch-Plan:

1. 3–5 Hosts manuell onboarden (damit Discover nicht leer ist).
2. 1 IG Story + 1 Reel + 1 WhatsApp-Post mit QR auf `/`.
3. CTA: „Nur Uni-Mail, sichere WG-Partys in Tübingen“.
4. Feedback-Link (Google Form oder DM) in Bio/Story.

## 8) Operative Routine (ab morgen)

- Täglich 1x `/host/webhooks` auf fehlgeschlagene Stripe Events prüfen.
- 2x pro Woche Partner-Events prüfen.
- Top-Friktionen aus Userfeedback priorisieren (Signup, Discover, Anfrageflow).

## Optional: Background-Worker (GitHub Actions)

Für saubere Frontend/Backend-Trennung laufen externe Scraper-Jobs ausserhalb von Vercel:

1. Workflow aktivieren: `.github/workflows/external-events-refresh.yml`.
2. GitHub Secrets setzen: `NEXT_PUBLIC_SUPABASE_URL` und `SUPABASE_SECRET_KEY` (oder `SUPABASE_SERVICE_ROLE_KEY`).
3. Optional fuer schnelle Source-Fixes: `DIGINIGHTS_URLS` als kommaseparierte URL-Liste.
4. Sicherstellen, dass `./supabase/08_external_events_cache.sql` ausgefuehrt wurde.

Damit scraped GitHub alle 6 Stunden direkt und schreibt die Ergebnisse in Supabase.

---

## Was ich für dich vorbereitet habe

- Env-Template ergänzt: `EXTERNAL_EVENTS_REFRESH_TOKEN` ist in `.env.example` enthalten.
- Diese Checkliste ist absichtlich in exakter Reihenfolge gehalten, damit du ohne DevOps-Overhead live gehst.
