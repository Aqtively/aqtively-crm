# Aqtively CRM — Phase 1: Lead database

Self-owned life insurance lead database with basic login, a universal lead intake API, an English/Spanish UI, white-label branding, and calendar booking intake.
It now covers leads, consent and attribution, bookings, inbox and web chat, calls and reports, the AI assistant and Coach, Media Studio jobs, the knowledge base, AI voice call records, the outbound AI dialer, a residential/business contact model, and self-hosted email warm-up and email blasts. Phone service, SMTP accounts and SMS still need accounts and keys.

## What is included

- **libSQL (SQLite) schema** (`server/migrations/001_init.sql`): tenants, users, sessions, agencies, lead sources, campaigns, websites, landing pages, API keys, households, persons, person identities, leads, lead attributions, consent records, suppression list, lead activities, bookings, ingest requests, audit events. Data is stored in a local libSQL file for development, or in Turso for the cloud.
- **Rules enforced in the database:**
  - tenant isolation in app code: every business query filters by `tenant_id` (SQLite has no row-level security)
  - append-only tables for attribution, consent and audit (updates and deletes raise an error through SQLite triggers)
  - one identity (email or phone) maps to one person per tenant
  - phone stored as E.164, email lower-cased
  - stage, product, consent and booking status values restricted by check constraints
- **Lead intake API:** `POST /api/v1/ingest/leads` with `x-api-key`, idempotency key, UTM capture, consent proof, raw payload, dedupe, rule-based score and audit.
- **Universal calendar booking intake:** `POST /api/v1/calendar/bookings`. Accepts bookings from any calendar tool (Calendly, Cal.com, Acuity, Google Calendar, Microsoft Bookings, HubSpot, Zapier, Make, custom forms) with no provider list and no plan restriction. Links the booking to the existing lead by email or phone, or creates a new lead, moves it to Appointment scheduled, and records the booking on the timeline. Cancellations and reschedules update the same booking.
- **White label and theme colors (Settings):** each tenant can change the brand name, tagline, logo (upload up to 200 KB or paste an image URL), primary color, accent color, and background color. Five quick themes are included. The login page and app update live; Save keeps the change. Only the account owner or an admin can change branding.
- **Basic login:** owner email and password, scrypt password hash, server-side sessions, HTTP-only cookie, login throttling.
- **Bilingual UI (English / Español):** one-click switch on the login page and top bar. The choice is saved in the browser and on the user account. Consent wording entered through the UI is stored in the language in use.
- **Nationwide:** state list covers all 50 states, DC and inhabited US territories.
- **Pages:** Leads (list, tabs, search, detail, notes, new lead), Bookings, Pipeline (read-only stages), Dashboard (live counts, source mix, stage funnel), Settings.
- **Tests:** 139 integration tests for ingest, dedupe, idempotency, suppression, validation, append-only tables, tenant isolation, login, manual leads, notes, dashboard, branding, calendar bookings, website chat, inbox, call log, reports, AI routes (including live free-model loading, rotation and Claude), Media Studio (job queue, provider router, voice clone, speech and avatar video),   the knowledge base, study coach, live call copilot, the AI Coach Studio (28 scenarios, scenario builder, saved scenarios, line coach, coaching plan with saved history, rubric scoring, deterministic compliance phrase check, saved transcripts with review, JSON repair retry, progress, drills, skill certifications, manager team dashboard, case assistant), and AI voice agents (event webhook, lead linking, idempotency, Cal.com slots and bookings with CRM busy-time filtering), the outbound dialer (consent and suppression checks, concurrency cap, calling hours, pause, claim timeout, job results and voice-event linking), the contact model (households, companies, contact type, phone type, DNC blocking calls and the dialer), and email (worker token gate, mailbox CRUD, warm-up ramp generation and targets, blast queue that skips suppressed addresses, footer and one-click unsubscribe headers, unsubscribe page and POST, bounce events, cancel and job completion), CSV lead import (quoted cells, residential and business rows, duplicate skip, row errors, fatal file errors, batched writes, upload callback language and CSV Language/Idioma column per row, English/Spanish lead filter and record language change with audit), stage and next-step editing, referrals, texts and voice drops (consent and DNC checks, queue, worker claim and complete, claim-time consent re-check), lead delete permissions (one lead at a time for owners, admins and agents with the delete switch; bulk delete only owners and admins; hidden from lists and reports; queued jobs canceled; re-add of the same contact), team management (owner/admin add agents, grant or revoke delete permission, deactivate accounts, audit rows), shared call scripts (one team library, default names Script 1, Script 2..., owner/admin edit gate, agent view and pick, lead picks, delete removes from all leads, deleted leads, audit rows), Carrier Match (starter carrier guide seeding, owner/admin edit gate, age, state, tobacco, coverage, senior limit, build and health rules, guaranteed issue carriers, saved qualification on the lead), and lead sorting and local calling hours (city, state and time zone sort, call window fields on list and detail, lead-local window with strict checks for states with two time zones, window edges, unknown state fallback), click-to-call from the CRM with an iPhone through Twilio (iPhone number settings, Twilio setup check, Twilio REST call parameters, signed bridge token and TwiML, voicemail hangup, DNC and calling-hours blocks, error handling without credential leaks), and calendar events for leads (appointment, schedule, follow-up, call back and other events; lead next step and stage sync; reschedule and delete; merged view with external calendar bookings and lead next steps; range filtering, validation and audit rows), contact emails and phones (primary email and phone edit, extra emails and phones with labels, duplicate-in-tenant checks, keep at least one method), and single-contact email (queue an email from the lead record, optional recipient from the contact's emails, worker claim and sent status, email history on the lead record), appointment alerts (screen popup, email reminder queue entry, text reminder status, popup acknowledgment, alert cancel on delete or stage change) missed appointments with the Not interested flag and tab, bulk call-language change for selected leads, and JDI ringless voicemail (JWT login and token fallback, audio library and TTS, settings, manual and scheduled sends, campaign pause/resume/stop, automatic new-lead and stage-change triggers with dedupe, DNC/suppression skips, and JDI IP approval errors).

## Phase 2: communications and AI

- **Website chat widget:** `web/public/aqtively-chat.js`. Paste `<script src="https://crm.aqtively.com/aqtively-chat.js" async></script>` before `</body>` on any website. Visitors start a chat with name and an email or phone. The chat creates or links a lead (source `website_main`) and every message shows on the lead timeline.
- **Inbox:** every website chat in one place. Reply from the CRM; the visitor sees it in the widget. Optional **AI draft** writes a reply for review before you send it.
- **Calls (preview call list and call log):** a sorted list of leads with a phone number who are not on the do-not-contact list. **Call now** opens the dialer of your phone or softphone (`tel:` link). Save the outcome (connected, callback, appointment set, voicemail, no answer, not interested, wrong number), notes and duration. The outcome updates the lead stage, the timeline and the audit log. No phone provider is needed.
- **Reports and daily report:** conversion by first source, leads by stage and product, bookings, calls, inbox totals, last 7 days trend, follow-ups due or overdue, and a copyable daily report.
- **AI assistant (optional):** ask questions about your leads and numbers. It answers only from your CRM data and audits each question.
- **AI Coach Studio (optional):** the Coach page shows AI connection cards (OpenRouter, Groq, Google Gemini, Anthropic Claude, DeepSeek, custom endpoint) from `/api/ai/status`. The Studio tab has a scenario library of 28 life insurance role-play scenarios grouped by Sales, Objections and Service, 3 difficulty levels, a call timer, coach hints, read-aloud prospect voice with voice picker and speed, browser voice input (Talk button, Chrome/Edge), and custom scenarios. A **Practice this lead** button on the lead record opens `#/coach?lead=<id>` and builds a custom role-play from that lead (name, city and state, product, stage, source, last call note and next step). A **Start live voice call** button runs a hands-free phone call in the browser: the prospect answers the phone out loud, the mic opens again after each prospect line, the agent speaks and the turn sends after a short pause. The agent can interrupt the prospect mid-sentence. Ending the call stops the mic and scores it right away. Live voice uses the browser speech engine, so it needs Chrome, Edge, or Safari with microphone permission. The prospect is grounded on the knowledge library. The AI scenario builder (`POST /api/coach/scenarios/generate`) turns one short idea and an optional product into a full prospect profile (name, age, occupation, location, family, situation, goal, main objection, opening line) and opens the call with the prospect line. The agent can save custom scenarios per account (`GET/POST /api/coach/scenarios`, `DELETE /api/coach/scenarios/:id`, table `coach_scenarios`, migration `026_coach_studio.sql`) and load or delete them from the Studio sidebar. Every call gets a 6-point rubric (opening, discovery, accuracy, objections, compliance, next step), compliance flags, missed opportunities, a stronger example line and a recommended drill. A fixed phrase check always adds a high-severity compliance flag for banned claims (guaranteed approval or returns, 100% guarantees, no-risk claims, tax-free promises, false urgency and pressure to buy today), even when the AI model misses them. Sessions, including the full transcript, are saved per agent for the Progress tab: averages, best score, day streak, score trend, skill averages, weak-skill drills and a readiness badge (last 5 calls average 80 or more and no high compliance flag in the last 3). Each saved call has a Review button (`GET /api/coach/sessions/:id`) that opens the transcript, rubric, flags and stronger line again. The Studio feedback also shows simple delivery numbers from the transcript: talk time share, filler words and average words per turn. The Progress tab loads the latest saved coaching plan, and `POST /api/coach/plan` builds a new one from the saved sessions: headline, focus skills, weekly tasks, metrics and audit entry `ai.coach_plan`. Plans are stored in `coach_plans` (migration `027_coach_elite.sql`). The Score tab includes the Line coach (`POST /api/coach/line`): grade one line the agent said or plans to say, with strengths, fixes, compliance risks, 2 or 3 stronger lines and why they work. A score is coaching feedback, not a compliance approval. **Skill certifications:** each agent can earn a badge for each of the 6 skills. A badge needs a scored role-play (not a pasted transcript) with that skill at 8/10 or more, an overall score of 75 or more, and no high compliance flag. Badges are stored once per agent and skill in `coach_certifications` (migration `028_coach_team_certs.sql`), award an audit entry `coach.certified`, and are listed by `GET /api/coach/certifications` with the bar, best skill score and checkpoint scenario. The Progress tab shows the badges and a Start checkpoint button, and a new badge appears on the score result. **Manager dashboard (owner and admin only):** `GET /api/coach/team` lists every active team member with practice calls, average score, readiness, recent high compliance flags, weakest skill, certification count and last activity. `GET /api/coach/team/:userId` shows one member with skills, certifications and recent sessions. The Team tab appears in Coach for owners and admins; agents get 403 from both routes. **Team accountability (migration `038_team_accountability.sql`):** owners and admins assign coaching tasks to an active team member from the Team tab (task title, optional focus skill, practice scenario, due date and notes; `GET /api/coach/tasks`, `POST /api/coach/tasks`, `PATCH /api/coach/tasks/:id`, `DELETE /api/coach/tasks/:id`, table `coach_tasks`). Each agent sees their own tasks in the Coach **Coaching tasks** tab, can open the matching practice scenario, mark a task done and reopen it; only a manager can change the task details or delete it. **Weekly scorecards:** `GET /api/coach/scorecards` (owner and admin) returns the last 7 days for each active member: practice calls, average score with the change from the prior 7 days, role-play count, new high compliance flags, new and total certificates, tasks done, open and overdue, plus team totals. The Progress tab shows the agent's own 7-day numbers (`week` in `GET /api/coach/progress`). **Certificate gate:** off by default. In the Team tab an owner or admin can turn the gate on, pick lead products and pick required skill certificates (`GET /api/coach/gate`, `PUT /api/coach/gate`, table `coach_gate_settings`). When it is on, an agent cannot change the stage of a lead with a checked product until the agent holds every checked skill certificate; Lost and Nurture are always allowed, and owners and admins are not blocked. The lead record shows what is missing (`certificate_gate` on `GET /api/leads/:id`) and the blocked stage change returns 403 `certification_required`. Coaching task changes are audited (`coach.task_assigned`, `coach.task_updated`, `coach.task_deleted`) and gate changes are audited (`coach.gate_updated`). AI routes use a longer timeout budget for JSON tasks, retry once to repair a bad JSON answer, turn off reasoning for OpenRouter free models (reasoning models often return an empty answer), skip recently failed models for 5 minutes, and prefer general chat models over tiny or tool-only free models.
- **Case assistant (Coach → Case review tab):** `POST /api/ai/case`. Enter a client profile: age, sex, state, tobacco, height and weight, product, coverage amount, budget, health conditions, medications, existing coverage, goal and notes. You can link a CRM lead to fill the state and product. The assistant returns a case summary, product fit, carrier options with a fit level (strong, possible, check) and a watch-out, health questions to verify, missing information, next steps, compliance reminders and the library sources it used. Carrier names and underwriting rules come ONLY from the Knowledge library, so add each carrier's underwriting guide there (use the Knowledge tab or `kb:seed`). The assistant never quotes rates, promises approval or gives medical advice, and the audit entry stores no health details. If the library has no carrier guide for the case, it returns no carrier options and names the missing guides.
- **AI setup (free models in turn):** add one or more free keys in Render → Environment (or as project secrets): `OPENROUTER_API_KEY` (free models on OpenRouter such as GLM 5.3, Nemotron, Gemma 4, INTELLECT-4 and Flint), `GROQ_API_KEY` (Groq free tier: GPT-OSS), `GEMINI_API_KEY` (Google Gemini; the free model list is read live, with Gemini Flash-Lite as fallback). The router uses the free models in turn. When a model fails, times out (8 seconds per model, 24 seconds per request) or hits its free limit, it moves to the next one. If every free model fails, configured paid models (such as Claude or OpenAI) answer instead of returning an error. Every answer shows which model replied. A model picker on the Assistant and Coach pages switches between any configured model for one chat; "Auto" keeps the free rotation. Optional paid keys: `ANTHROPIC_API_KEY` (Claude Sonnet and Haiku, selectable in the picker), `DEEPSEEK_API_KEY` (DeepSeek direct). Each key can override its model list with `<PROVIDER>_MODELS` (comma separated). Legacy custom endpoint: `AI_API_KEY`, `AI_BASE_URL` and `AI_MODEL`. Without a key the AI pages show "not connected" and the rest of the CRM works.
- **OpenRouter live list:** when `OPENROUTER_API_KEY` is set and `OPENROUTER_MODELS` is empty, the CRM loads the current free text models from openrouter.ai (cached one hour; falls back to a built-in list and retries in 5 minutes if the list cannot be loaded). Free model names cannot go stale.
- **Database:** migrations `003_calls.sql` (call log), `004_media.sql` (media voices and jobs), `005_media_avatar.sql` (avatar_video kind and image columns) `006_knowledge.sql` (knowledge base), `007_coach.sql` (saved coach sessions and progress), `026_coach_studio.sql` (saved coach scenarios) and `027_coach_elite.sql` (session transcripts and saved coaching plans) `028_coach_team_certs.sql` (skill certifications) and `038_team_accountability.sql` (coaching tasks and certificate gate) apply with `npm run db:turso`.

## Phase 3: Media Studio (open-source worker first, paid cloud optional)

- **Providers and keys:** `/api/media/status` shows three providers with a tier: the **open-source worker** (`MEDIA_WORKER_TOKEN`, tier `free`, `open_source: true`) is the recommended default. **ElevenLabs** (`ELEVENLABS_API_KEY`) for cloud voice clone and text-to-speech, and **HeyGen** (`HEYGEN_API_KEY`) for cloud avatar videos and photo avatars are paid add-ons (tier `paid`). The Media Studio page shows each provider with a Free or Paid badge and a short guide to the open-source stack (Kokoro-82M or Piper for voice; SadTalker, InfiniteTalk, EchoMimic V3 or MuseTalk for avatar video). A job uses the requested provider, a matching voice provider, or the first connected provider. Self-hosted jobs wait in `media_jobs` for the worker; a dead job returns to the queue after 20 minutes and fails after 3 tries. Cloud jobs run in the CRM server. HeyGen video jobs submit and are polled by a 60-second timer and by status/list calls.
- **Studio:** the Studio tab builds a voiceover or AI avatar video in one place. It has format cards, project title, script editor with character count and estimated spoken seconds, five starter templates (English and Spanish), variable insertion (`{{first_name}}`, `{{last_name}}`), AI script tools (polish, shorten, expand, translate English/Spanish, stronger hook), language and tone. AI tools use the configured AI router and return 503 when no AI key is set.
- **Voice direction:** ElevenLabs voices expose model (`eleven_multilingual_v2`, `eleven_turbo_v2_5`, `eleven_v3`), stability, voice match, style energy, speed, and speaker boost. These settings are saved per job and sent to ElevenLabs.
- **Voices:** clone a voice with ElevenLabs (`POST /v1/voices/add`, 30 to 60 second sample, written consent, optional description) or the self-hosted worker. The Voices & Avatars tab also loads the cloud library (`GET /api/media/catalog`): ElevenLabs voices and HeyGen voices can be added to the CRM voice list (`POST /api/media/voices/import`). Raw samples stay in the database and are never sent to the browser list.
- **Avatar video:** pick a HeyGen avatar from the catalog or create a HeyGen photo avatar from one upload (`POST /api/media/avatars/photo` uses HeyGen v3 assets and avatars). HeyGen videos work with HeyGen voices (text-to-video) or ElevenLabs voices (the CRM makes the speech, uploads the audio to HeyGen and renders with `audio_asset_id`). Self-hosted lip sync still works with a photo, voice and `LIPSYNC_COMMAND` on the worker; see `app/worker/README.md`. Finished cloud videos download into the CRM (40 MB max) and play in the render list with a download link.
- **Drafts:** save Studio drafts (`media_projects`) with script, format, voice, avatar, language, tone and voice settings, then load or delete them from the Studio sidebar.
- **Endpoints:** `GET /api/media/status`, `GET/POST /api/media/voices`, `POST /api/media/voices/import`, `GET /api/media/catalog`, `POST /api/media/avatars/photo`, `POST /api/media/script-assist`, `GET/POST /api/media/jobs`, `POST /api/media/jobs/avatar`, `GET /api/media/jobs/:id/media`, `GET/POST /api/media/projects`, `PATCH/DELETE /api/media/projects/:id`. Migration: `025_media_studio.sql`.
- **Self-hosted voice and avatar worker:** `app/worker/voice_worker.py` polls the CRM with `x-worker-token` (`MEDIA_WORKER_TOKEN` on the CRM, `CRM_WORKER_TOKEN` on the worker) and runs jobs with open-source engines: Kokoro-82M (`VOICE_ENGINE=kokoro`, Apache-2.0, CPU friendly, preset voices) or Chatterbox (`VOICE_ENGINE=chatterbox`, MIT, clones from the sample), plus a lip sync command (`LIPSYNC_COMMAND` or `SADTALKER_DIR`). See `app/worker/README.md` for the December 2026 engine comparison and licences. Chatterbox and avatar lip sync need a GPU machine; Kokoro runs on a CPU. The worker script is not yet run on a GPU in this build.
- **Worker API:** `POST /api/media/worker/claim`, `POST /api/media/worker/jobs/:id/complete`, `POST /api/media/worker/jobs/:id/fail` (token auth, no login).

## Phase 4: knowledge base and live call copilot

- **Knowledge base (Coach → Knowledge tab):** a starter library of 13 general US life insurance documents (basics, final expense, term, cash value, riders, underwriting, beneficiaries and claims, taxes, Social Security survivors, needs analysis, ethical objection handling, compliance, glossary) loads with `npm run kb:seed`; it is compiled from NAIC, SSA, and IRC public guidance and replaces documents with the same title. The agent can also paste text or load a `.txt` / `.md` file (title, optional source). The CRM splits documents into short sections in `kb_documents` / `kb_chunks`. `GET/POST /api/kb/documents`, `DELETE /api/kb/documents/:id` (login required).
- **Study coach (Coach → Study tab):** `POST /api/ai/study`. Answers come only from the matching library sections and show their source titles. When nothing matches, it says so instead of guessing. Questions are audited (`ai.study_asked`).
- **Upgraded Coach:** role-play accepts a custom scenario (`custom_scenario`) as well as the five presets. Call scoring adds the library sections that match the transcript and is told to check accuracy against them.
- **Live Call Copilot (Live Call menu):** `POST /api/ai/live-suggest`. The page listens through the browser microphone (Chrome/Edge speech recognition) and shows a live transcript. A **Quiet hint** panel stays above the transcript with a short cue, the next line to say, the likely objection, the next question and why. Hints refresh after each spoken line, at most once every 4.5 seconds, and the last good hint stays on screen while a new one loads or if a refresh fails. Agents can pause hints, refresh now, copy the line, and see the call timer. Typing lines works in any browser. The transcript can be saved to the lead timeline as a note. Open the page from a lead or the Calls page with `#/live?lead=<id>` to preselect the lead. Consent notice is on the page; check your state recording rules.
- **Notes:** keyword search (no embedding service); up to 5000 chunks are scanned per question. A document holds up to 200k characters, 900 characters per section, 400 sections max.

## AI Coach control center (Phase 1)

- **What it is:** the Coach → **Control center** tab (owner and admin only). Admins edit the live coach without code changes. The first time it is used, each agency gets the built-in items as editable records (same text and behavior as before).
- **Editable items:** 8 prompts (master instructions, role-play, scoring, line coach, coaching plan, scenario builder, study, live copilot), the 28 role-play scenarios plus new ones, scripts (with category, product and language), the scoring rubric (categories, weights, pass/ready/developing scores, certification targets) and compliance rules (pattern, problem, fix, severity). The **AI defaults** item sets one default model for agents who do not pick a model.
- **Draft, test, publish:** editing saves a draft (published content is never changed by a save). **Test** runs the real AI path with the draft values and saves nothing. **Publish** makes the draft live and the next request uses it. **Discard** removes a draft. **Roll back** restores an older version as a new published version, so history is kept. **Duplicate** copies a scenario, script or rule to a new key. **Archive** hides a scenario, script or rule from the coach; only never-published items can be deleted.
- **Live wiring:** published prompts, scenarios, rubric categories and weights, pass marks, compliance rules and the default model are read by `/api/ai/coach`, `/api/ai/score`, `/api/coach/line`, `/api/coach/plan`, `/api/coach/scenarios/generate`, `/api/ai/study`, `/api/ai/live-suggest`, progress, certifications, tasks and the certificate gate. Progress and certifications follow the rubric category keys, so removing a category changes progress to the remaining ones. The overall score still uses the model score when the model returns one; the weighted rubric score is the fallback when it does not.
- **Scripts tab (all agents):** `GET /api/coach/scripts` lists published, active scripts with a copy button. `GET /api/coach/scenarios/published` feeds the role-play scenario picker and the task forms.
- **Admin routes (login + owner/admin):** `GET /api/coach/control/items`, `GET/PUT/DELETE /api/coach/control/items/:kind/:key`, `DELETE /api/coach/control/items/:kind/:key/draft`, `POST /api/coach/control/items/:kind/:key/publish`, `.../rollback` (`{ version }`), `.../duplicate` (`{ new_key, title? }`), `.../archive` (`{ archived }`), `POST /api/coach/control/test` (`{ kind, item_key, title?, body?, meta?, sample?, model? }`). Every change writes an `audit_events` row (`coach.config_*`).
- **Tables:** `coach_config_items` (live copy) and `coach_config_versions` (history) — migration `050_coach_config.sql`. Apply it to Turso with `npm run db:turso` before deploying the code.
- **Limits:** knowledge documents are still pasted text (Phase 3); call intelligence and live audio (Phase 4–5).

## AI Coach Phase 2: roleplay v2 and objection trainer

- **Expanded scenario persona and difficulty:** every scenario item and saved scenario can store all 19 role-play fields (prospect name, age, occupation, family situation, business ownership, financial situation, insurance knowledge, personality, communication style, emotional state, initial interest, budget sensitivity, objection frequency, willingness to engage, buying signals, objectives, expected agent behavior, evaluation criteria). The Control center scenario editor shows these fields. The AI scenario builder returns them too. New difficulty level **expert**: the prospect is a seasoned, analytical shopper who interrupts, challenges assumptions, asks unexpected questions and gives buying signals only when the agent earns them. All levels now allow interruptions, hesitation, challenges and buying signals.
- **Team scenarios:** admins can share a saved role-play scenario with all agents (`POST /api/coach/scenarios/:id/share` with `{ shared }`). Agents see shared scenarios in the Studio list with a Team badge and the owner name. Agents cannot share or delete another user's scenario. Shared scenarios can be edited only through the Control center (where they are published scenarios).
- **Full role-play report:** a scored role-play or pasted call now also returns and saves **missed questions**, **incorrect statements**, **closing effectiveness** and **three personalized improvement exercises** (the server fills any gap from the real notes, never with invented facts). These show in the score panel and in a saved session replay.
- **Objection trainer:** new **Objections** tab for all agents. It lists 13 categories (price, trust, existing coverage, spouse and family, timing, health, product misunderstandings, IUL misconceptions, market and investment concerns, competitor comparisons, business owner, application resistance, closing resistance) and 13 starter objections. Each objection has the 8 study fields: what the prospect really means, what NOT to say, recommended response, alternative response, follow-up question, psychological principle, next step and compliance considerations. **Start drill** opens a chat with the AI prospect: the AI raises the objection, scores each agent reply from 0 to 10, pushes back while the answer is weak and repeats until the agent reaches the pass mark (default 8/10). Each attempt is saved in `coach_objection_attempts`; passed objections show a Passed badge.
- **Editable objections:** object items and objection categories are new Control center kinds with the same draft, test, publish, rollback, duplicate, archive and history flow. The pass mark is the new **Objection drill settings** item (`setting:objection`, `pass_score` 0–10). New object kinds are inserted for existing agencies on first use; old items are never touched.
- **Routes:** `GET /api/coach/objections` (published categories, objections, pass mark and the agent's passed keys), `POST /api/coach/objections/drill` (`{ key, message, history?, model? }`). `GET /api/ai/score` and `GET /api/coach/sessions/:id` include the new report fields. 
- **Tables and migration:** `051_coach_phase2.sql` adds the report columns, saved-scenario sharing columns, `coach_objection_attempts`, and widens the config kind check to allow objection kinds. Apply it to Turso with `npm run db:turso` before deploying.

## AI Coach Phase 3: knowledge base management and compliance engine

- **File uploads (server-side parsing, no external service):** the Knowledge tab accepts PDF, DOCX, XLSX, CSV, TXT, MD and HTML. Files go to the server as base64 (6 MB max, 200,000 characters of extracted text max). The server extracts the text with Node built-ins: DOCX/XLSX through a small ZIP reader, PDF through a content-stream text reader (text-based PDFs only; scanned or image-only files get a clear "no readable text" message), HTML through tag stripping. Uploaded chunks keep the PDF page number.
- **Web page fetch (admin):** `POST /api/kb/fetch-url` fetches a public http/https page (9 s timeout, 1.5 MB max, max 3 redirects) and stores its readable text. Private, loopback and link-local addresses are rejected. Agents cannot call it.
- **Document control:** every document now has a **category** (carrier, product, underwriting, sales, training, compliance, state, agency, other), optional **expiry date**, **version**, **source type** (text/file/url/crm), file name or URL, and index status. The Knowledge tab shows them, marks expired documents as **Outdated**, and has a warning box for **possible conflicting or duplicate sources** (same category, similar title).
- **Admin-only edit and delete:** only owner/admin can edit or delete a document. `PUT /api/kb/documents/:id` changes details (title, source, category, expiry) or replaces the content; a content replacement re-chunks the document and bumps the version by one. Agents can still add text or file documents. Expired documents are skipped by every knowledge search.
- **Citations with page:** study, role-play, scoring, live copilot and case review cite the document title and, for PDFs, the page (for example "Guide (page 3)"). `sources` includes `page` when the document has pages.
- **Compliance engine:** compliance rules keep the Phase 1 draft/publish/history flow and now also have a **rule type** (phrase pattern, or **AI rule** checked by the scoring model), **source** (carrier, state or agency policy) and **human review** flag. Pattern rules run automatically; AI rules are added to the scoring prompt as mandatory requirements. Flags carry the rule key, source and human-review mark. The score panel shows a "Human review needed" badge and the rule source.
- **Migration:** `052_kb_phase3.sql` adds the document control columns and `kb_chunks.page`. Apply it to Turso with `npm run db:turso` before deploying. Search is still keyword based (no embeddings, no extra database).

## Phase 5: iPhone app

Two ways to use the CRM on an iPhone:

1. **Home-screen app (ready now, free):** the CRM is a Progressive Web App (`manifest.webmanifest`, service worker `sw.js`, app icons). On iPhone, open `https://crm.aqtively.com` in Safari → Share → **Add to Home Screen**. It opens full-screen with the app icon, and the app shell opens offline. Sign-in and all data need a connection. Updates arrive on the next visit.
2. **Native app (Capacitor, ready to build on a Mac):** `capacitor.config.ts` and the Xcode project in `app/ios/` wrap the live CRM (`https://crm.aqtively.com`) in a native shell, so cookies, the API and updates work as in the browser. On a Mac with Xcode: `cd app && npm run cap:sync && npm run cap:open`. In Xcode select your iPhone and Run. A free Apple ID installs on your own iPhone for 7 days and must be renewed; the Apple Developer Program (US $99/year) adds TestFlight and the App Store. Android can be added later with `npx cap add android`.

## Phase 6: AI voice agents (inbound and outbound)

CRM side of the phone agents: a call webhook, two booking tools and a **Voice Calls** tab.

- **Call webhook:** `POST /api/voice/events`, header `x-voice-token` (or `Authorization: Bearer <token>`) equal to `VOICE_WEBHOOK_TOKEN`. It stores the call in `voice_calls` (migration `008_voice.sql`): provider, external id, direction, status, outcome, phone numbers, duration, transcript, summary, recording URL and booking id. It finds the lead by `lead_id` or by caller phone, adds an activity on the lead, and moves the stage with the same rules as a manual call log (for example `appointment_set` → Appointment scheduled). A repeat with the same `external_id` updates the same row, so the webhook is safe to retry.
- **Availability tool:** `POST /api/voice/tools/availability` (same token; body `{ "days": 7 }` or `{ "from", "to" }`). It asks Cal.com API v2 for free slots and removes slots that overlap bookings in the CRM `calendar_bookings` table. Returns ISO start and end times.
- **Book tool:** `POST /api/voice/tools/book` (same token; body `{ "start", "name", "email", "phone", "lead_id", "notes" }`). It checks the slot is free, creates the booking in Cal.com and stores it in `calendar_bookings` through the normal booking intake, so the lead moves to Appointment scheduled and the booking appears on the Bookings page. It returns `booking_id`, `lead_id`, `start_time`, `end_time` and `meeting_url`. The AI must only offer times from the availability tool and say "booked" only after this call succeeds.
- **Voice Calls tab (menu: Voice Calls):** call list with type, outcome and duration; detail with summary, transcript, recording link and the linked booking (time, status, join link, Open bookings). `GET /api/voice/calls` and `GET /api/voice/status` need a login. The status route shows which settings are missing and never returns keys. Until the settings exist, the page shows a setup note and an empty list.
- **Settings:** `VOICE_WEBHOOK_TOKEN`, `VOICE_PROVIDER` (default `dograh`), `CALCOM_API_KEY`, `CALCOM_EVENT_TYPE_ID`, optional `CALCOM_TIMEZONE`, `CALCOM_SLOT_MINUTES`, `CALCOM_API_BASE`, `CALCOM_API_VERSION`. The phone agent (Dograh, Pipecat or other) runs on its own server with a phone provider; the CRM does not place calls itself.
- **Consent and disclosure:** recordings and transcripts need consent under state law; the agent must disclose that it is an AI assistant, and outbound calls need prior consent. This build stores what the agent sends; it does not screen the Do Not Call list.

### Outbound AI dialer

A queue of leads for the phone agent to call, on the Dialer page (menu: **Dialer**).

- **Limits from env:** `VOICE_MAX_CONCURRENT` (default 6, max 12) sets how many lines can be dialing at the same time. `VOICE_CALLING_HOURS` (default `08:00-21:00`) and `VOICE_TIMEZONE` (default `CALCOM_TIMEZONE`, then `America/New_York`) set the calling window. `VOICE_MAX_ATTEMPTS` (default 3) and `VOICE_CLAIM_TIMEOUT_MINUTES` (default 10) set retries and stale-claim recovery. A no-answer or failed call goes back to the queue while tries remain, then closes as done or failed.
- **Off by default:** the dialer starts paused. The owner turns it on (or pauses it) with one button; the state is stored in `dialer_control`. Every queue, claim and pause writes an audit event.
- **Who can be queued:** a lead needs a phone number, a granted call consent (`person_contact_permissions`, channel `call`), no do-not-contact flag, no entry on the suppression list, and a lead stage that is not closed. The page lists only leads with granted call consent. The same rules are checked again when the agent claims the call, so a revoked consent cancels the job.
- **Owner routes (login):** `GET /api/dialer/status`, `GET /api/dialer/jobs`, `POST /api/dialer/queue` (`{ "lead_ids": [...] }` or `{ "auto": true, "limit": 10 }`), `POST /api/dialer/jobs/:id/cancel`, `POST /api/dialer/pause` (`{ "paused": true|false }`).
- **Agent routes (`x-voice-token`):** `POST /api/dialer/claim` (`{ "worker_id": "agent-1" }`) returns one job or `{ job: null, reason }` with `paused`, `outside_calling_hours`, `max_concurrent` or `empty`. The agent calls it again for each free line, so at most `VOICE_MAX_CONCURRENT` jobs are out at once. `POST /api/dialer/jobs/:id/complete` (`{ "result": "done" | "no_answer" | "failed", "outcome", "voice_call_id" }`) closes the job and is safe to repeat. A call event to `/api/voice/events` with `job_id` also closes the job and links the call.
- **Table:** `dialer_jobs` and `dialer_control` (migration `009_dialer.sql`). A job has attempts, max attempts, worker, timestamps, outcome, call status, call id and error. A claimed job with no result after the timeout returns to the queue, or fails after max attempts.
- **What the CRM does not do:** it does not dial, does not pace extra calls beyond the line cap, and does not screen the national Do Not Call list. The agent must say it is an AI assistant, and the owner must keep abandoned calls and calling rules under counsel review.

## Phase 7: contact model, email warm-up and email blasts

### Residential vs business contacts
- A person is always the human contact. `contact_type` on `persons` is `residential` (default) or `business`.
- **Residential:** the home address is stored on the linked `households` record (`persons.household_id`).
- **Business:** the company name and address are stored on the `companies` record (`persons.company_id`); the person holds `job_title` (role). A second contact with the same company name links to the same company record.
- `phone_type` is `mobile`, `home` or `work`. `dnc` is your own Do-Not-Call flag: a lead with `dnc = 1` is left out of the call list and refused by the dialer queue and claim (reason `dnc`). The consent check for calls is unchanged.
- The owner sets this when adding a lead (**New lead**: contact type, company, job title, full address, phone type, DNC), edits it on the lead record (**Edit contact**), or uses `PATCH /api/leads/:id/contact`. A business contact needs a company name (`422 company_required`).
- Tables: migration `010_contacts.sql`.

### Lead record view and CSV import
- **Lead record:** the Leads page shows the full list. Click a lead to open its record page: contact info, contact editor, activity, source, consent, bookings on the left; **Notes** in their own panel on the right (write a note, see all earlier notes). **← All leads** returns to the list.
- **CSV import:** **Import CSV** on the Leads page opens a dialog. Choose a CSV file or paste rows, choose a default source, and import. The header row is required (English or Spanish column names; aliases such as `name` for first + last name work). Columns: first name, last name, email, phone, address, city, state (code or full name), ZIP, contact type, company, job title, phone type, DNC, product, source, notes. One row = one lead. Up to 1000 rows per import. Rows that match an existing lead (same email or phone) are skipped. Bad rows are listed with their row number and reason; good rows still import. Imported leads have no call consent. Notes become a note on the lead.
- **Endpoint:** `POST /api/leads/import` (`{ csv, source_key?, language? }`, where `language` is `en` or `es`) returns `{ total, imported, skipped, failed, results }`. Fatal file errors: `422 empty_file`, `missing_columns`, `too_many_rows`.

### Email warm-up and blasts (self-hosted, no subscription)
The CRM keeps mailboxes, the warm-up ramp, campaigns, the send queue and the suppression list. A small Node worker (`app/worker/email_worker.mjs`, `nodemailer`) on your own machine does the SMTP send. SMTP passwords stay in the worker environment (`EMAIL_ACCOUNTS`), never in the CRM database.
- **Setup:** set `EMAIL_WORKER_TOKEN` on the CRM (and optionally `EMAIL_UNSUBSCRIBE_BASE_URL`, default `https://crm.aqtively.com`). On the worker machine set `CRM_URL`, `CRM_EMAIL_WORKER_TOKEN` (same value) and `EMAIL_ACCOUNTS` JSON. Then in **Email**, add a sender mailbox (a mailbox you own) and at least one seed mailbox (another inbox you own).
- **Warm-up:** off by default. When you turn it on, the worker sends plain-text email from each sender to your seed inboxes on a ramp: day 1 = `ramp_start` (10), + `ramp_step` (1) per day, up to `ramp_max` (40). Paused mailboxes send nothing. There are no automatic replies: reply by hand from the seed inboxes to build trust.
- **Blasts:** `POST /api/email/campaigns` queues email to leads that have an email address. It skips leads marked Do Not Contact and addresses on the suppression list, and removes duplicates and addresses already in the queue. There is no consent gate for email; opt-out is required instead. Every blast needs a physical postal address in the sender settings (`422 settings_required`). Each email gets your footer, your address, an unsubscribe link, and `List-Unsubscribe` / `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers. Personalize with `{{first_name}}`, `{{last_name}}`, `{{email}}`. Up to 2000 recipients per blast.
- **Unsubscribe:** the public page `GET /api/email/unsubscribe/:token` shows a button and never unsubscribes by itself (mail scanners prefetch links). `POST /api/email/unsubscribe/:token` unsubscribes and adds the address to `suppression_list` with reason `unsubscribe`.
- **Bounces and complaints:** `POST /api/email/events` (`x-email-token`) with `{ "email", "type": "bounce" | "complaint" | "unsubscribe", "detail" }` adds the address to the suppression list and cancels its queued mail.
- **Owner routes (login):** `GET /api/email/overview`, `GET/PATCH /api/email/settings`, `GET/POST /api/email/mailboxes`, `PATCH/DELETE /api/email/mailboxes/:id`, `GET/POST /api/email/campaigns`, `POST /api/email/campaigns/:id/cancel`.
- **Worker routes (`x-email-token`):** `POST /api/email/worker/claim` (`{ "worker_id": "..." }`), `POST /api/email/worker/jobs/:id/complete` (`{ "ok": true|false, "error"? }`), `POST /api/email/events`. Without `EMAIL_WORKER_TOKEN` they return `503 email_not_configured`.
- **Tables:** `email_settings`, `email_mailboxes`, `email_campaigns`, `email_jobs` (migration `011_email.sql`).
- **Deliverability:** before real sending, set SPF, DKIM and DMARC on your domain. Send small volumes at first, and keep spam complaints under 0.10% (never above 0.30%).

## Phase 8: stage and next step, referrals, texts and voice drops

### Batched CSV import
- The import writes in batches of 50 rows (`IMPORT_BATCH_SIZE`), each batch in one database transaction, with a savepoint per row. A large file makes fewer round trips to Turso and does not time out. A bad row rolls back alone; good rows in the same batch still import.

### Stage and next step on the lead record
- On the lead record, the **stage** pill in the header is a drop-down: pick a new stage to move the lead forward. Each change adds a `stage_change` activity and an audit entry.
- **Next step** shows the task and when it is due. Click **Edit** to change the text or the date and time, **Save** to keep it, or **Clear** to remove it.
- **Endpoint:** `PATCH /api/leads/:id` (`{ stage?, next_step?, next_step_at? }`). Send `next_step: null` or `next_step_at: null` to clear.

### Referrals (one at a time)
- On every lead record, the **Referrals** panel on the right has one form: first name, last name, phone, email, note, and an optional consent box. **Add referral 1** creates a new lead, links it to this lead (`leads.referred_by_lead_id`), sets its source to `referral` (or `manual` if no referral source exists), and logs `Referral added: {name}` on the referrer. The next form shows **Add referral 2**, and so on, one at a time.
- The consent box is off by default. When ticked, the new lead gets granted call and SMS consent records.
- An existing phone or email is not duplicated: the route returns `409 already_a_lead`.
- Open a referral lead to see a violet banner: **Referral · Referred by {name} · Open {name}**. The list shows a **Referral** badge.
- **Text** on a referral lead opens the composer with an intro that names both people: "Hi {first}, this is {me}. {referrer} suggested I reach out about life insurance options that can protect your family. Is now a good time to chat?"
- **Endpoint:** `POST /api/leads/:id/referrals` (`{ first_name, last_name, phone?, email?, notes?, consent? }`). Table change: migration `013_referrals.sql`.

### Texts (SMS) and voice drops (bulk and single)
- On the Leads page, tick leads (or the header box for all). The bulk bar shows **Text selected** and **Voice drop selected**. On a lead record, **Text** sends one text. The same dialog opens for both.
- The CRM only queues jobs (`message_campaigns`, `message_jobs`). A small Node worker (`app/worker/message_worker.mjs`) sends them with Telnyx or Twilio. Telnyx keys: `TELNYX_API_KEY`, `TELNYX_ACCOUNT_SID`, `TELNYX_TEXML_APP_ID`, `TELNYX_PHONE_NUMBER`, optional `TELNYX_MESSAGING_PROFILE_ID`. Twilio keys: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`. Optional `VOICE_NAME` and `VOICE_LANG`. Telnyx is used when its four keys are set; Twilio is the fallback. No SDK: it uses `fetch`.
- **Consent and DNC:** a text needs a granted `sms` consent on the lead. A voice drop needs a granted `call` consent. A voice drop also skips leads in a closed stage (`lost`, `paid`, `application_submitted`, `underwriting`, `approved`, `issued`). Both skip leads marked Do Not Contact, leads with `dnc = 1` (the DNC list), leads with no phone, phones on the suppression list, and leads already in the queue. Consent is checked again when the worker claims the job: if consent was revoked, the job is `canceled`. The dialog lists each skipped lead with the reason.
- **Limits:** text up to 1600 characters, voice drop up to 1000 characters (`422 body_too_long`). A claimed job with no result after 10 minutes goes back to the queue; after 3 tries it fails.
- **Setup:** set `MESSAGE_WORKER_TOKEN` on the CRM. On the worker machine set `CRM_URL`, `CRM_MESSAGE_WORKER_TOKEN` (same value) and the Telnyx or Twilio variables, then run `node worker/message_worker.mjs`. Without `MESSAGE_WORKER_TOKEN` the status shows "No message worker is connected yet" and the worker routes return `503 messages_not_configured`.
- **Owner routes (login):** `GET /api/messages/status`, `POST /api/messages/campaigns` (`{ channel: "sms" | "voice_drop", body, lead_ids }`).
- **Worker routes (`x-message-token`):** `POST /api/messages/worker/claim` (`{ worker_id }`), `POST /api/messages/worker/jobs/:id/complete` (`{ ok, error? }`).
- **Tables:** `message_campaigns`, `message_jobs` (migration `012_messages.sql`).
- **Delivered activity:** when a text or voice drop completes, the lead timeline gets a `sms` or `call` activity.

## Phase 9 / 17: delete leads and team permissions

- **Delete one lead:** open a lead record and click **Delete lead** in the top right, or click **Delete lead** on the lead row in the Leads list. Confirm in the dialog. Owners and admins can always delete one lead. An agent can delete one lead only after an owner or admin turns on **Can delete leads (one at a time)** for that agent in **Settings > Team and agents**.
- **Bulk delete (owners and admins only):** on the Leads page, tick the checkboxes of the leads you want to delete (or the header box for all shown). Click **Delete selected** in the bulk bar. Confirm in the dialog. Agents never see the bulk delete button, and the server refuses `/api/leads/bulk-delete` for agents even when they have the single-lead delete switch.
- **Team and agents:** owners and admins see the **Team and agents** panel in Settings. Add an agent with name, email, temporary password and role (agent or admin). For each agent, turn **Can delete leads (one at a time)** on or off, or turn **Active** off to block sign-in. The owner account cannot be changed, and an admin cannot deactivate their own account. Changes apply at once without the agent signing in again.
- **One lead:** open a lead and click **Delete lead** in the top-right corner. Confirm in the dialog. The CRM goes back to the list.
- **Many leads:** on the Leads page, tick the checkboxes of the leads you want to delete (or the header box for all shown). Click **Delete selected** in the bulk bar. Confirm in the dialog.
- **What delete does:** a soft delete. The lead is removed from the list, search, dashboard, reports, e-mail blasts, texts, voice drops and dialer. Queued texts, voice drops and dialer jobs for the lead are canceled at once. Proof records (consent, attribution) and the audit entry `lead.deleted` stay in the database. The contact can be added again later as a new lead.
- **Deleted record:** opening an old link to a deleted lead returns `404`. In a referral lead, the name of a deleted referrer still shows, but the link to open it is hidden.
- **Endpoints:** `DELETE /api/leads/:id` (owner, admin, or agent with `can_delete_leads`), `POST /api/leads/bulk-delete` (owner or admin only, `{ "lead_ids": ["..."] }`, up to 500 ids) returns `{ deleted, not_found }`. Team: `GET /api/team`, `POST /api/team`, `PATCH /api/team/:id` (owner/admin only). Table changes: migration `014_lead_delete.sql` and `019_lead_delete_permission.sql` (`users.can_delete_leads`, default 0).

## Phase 10: click to dial from the leads list

- **Phone column:** the Leads table shows each lead's phone number as a link (US numbers as `(415) 555-0100`). Click the number to start a call.
- **Dial from:** the tab bar of the Leads page has a **Dial from** picker. **Google Voice** (default) opens Google sign-in with the call link `https://voice.google.com/u/0/calls?a=nc,%2B1...` as the `continue` address, so after sign-in (or right away when already signed in) Google Voice opens the call page with the number ready to call. The plain Voice link loses the number when you are signed out, so the app does not use it directly. **Phone app** uses a `tel:` link and opens the dialer of the device. The choice is saved in the browser.
- **Dial again bar:** after a Google Voice click, a small bar stays at the bottom of the app for 20 minutes: **Dial (415) 555-0100 in Google Voice** with **Dial again** and **Dismiss**. If Google Voice still asks you to sign in, sign in, come back to the CRM tab and click **Dial again**. It opens the same call link in the signed-in session. The bar is saved per browser tab (`sessionStorage`).
- **DNC:** if the lead is marked Do Not Contact or has the person DNC flag, the number shows crossed out and is not a link. Calls stay blocked.
- **No call log:** click to dial only starts the call in the provider. It does not log a call in the CRM. The lead record shows the same clickable phone number.
- **More providers:** the link builder is `app/web/src/dial.ts` (`dialHref`). A new provider (for example a CRM softphone or Twilio) is one more option there.

## Phase 11 / 13: shared call scripts

- **Settings > Call scripts:** the whole team shares one call script library. Open **Settings** and the **Call scripts** panel. Click **+ Add script**, type or paste the text, or click **Upload a file** and pick a `.txt`, `.md`, `.csv` or `.docx` file (300 KB max). The text loads into the text box and the name changes to the file name if you did not type your own. Check the text, then click **Save script**. For a PDF, copy the text and paste it in the text box. The file is not stored; only its text and file name are kept.
- **Edit the library:** click a script name to open or close its text. Click **Rename** to change the name (up to 120 characters), or **Delete** and confirm to remove the script from the library and from every contact that selected it. Only the owner and admins can add, rename or delete scripts. Agents can view the library.
- **Pick scripts on a contact:** on a lead record, the **Scripts** card lists the scripts chosen for that lead. Click **Choose scripts**, tick the scripts from the team library, and click **Save choice**. Any signed-in user can choose. Click **Remove** on a script to take it off that contact (the script stays in the library). Click a script name to open or close its text while you talk to the client. A deleted lead hides its script picks with it.
- **Endpoints:** `GET /api/scripts`, `POST /api/scripts` (`{ name?, text, source_filename? }`), `PATCH /api/scripts/:id` (`{ name }`), `DELETE /api/scripts/:id` (write needs owner or admin), `PUT /api/leads/:id/scripts` (`{ script_ids }`). The lead detail response includes the selected `scripts`. Tables: migration `017_global_scripts.sql` (`call_scripts` library and `lead_scripts` links; earlier per-lead scripts move into the library and stay selected on their lead).

## Phase 12: Carrier Match mini app on the lead record

- **Where it is:** a **Carrier Match** button in the lead record actions and a **Carrier Match** card under the Contact card. The card shows the names of the top matches from the last saved check and when it was saved. Click **Open Carrier Match** to open the mini app over the record. Escape or the close button returns to the record. The mini app header shows the client name and the click-to-dial phone link.
- **Questions:** age, gender, state (filled from the lead), product (filled from the lead when known), tobacco use in the last 12 months, coverage needed, height and weight (for the build check), then health condition chips (high blood pressure, diabetes, heart disease, stroke, cancer, COPD, kidney or liver disease, depression, sleep apnea, thyroid, blood clots, aneurysm, Alzheimer's or dementia, HIV, transplant, oxygen or wheelchair, hospice or nursing home, amputation, Huntington's/ALS, sickle cell, hospital stay, disability) and lifestyle chips (DUI or DWI in last 5 years, felony or probation in last 7 years, declined or canceled by a carrier in last 2 years). Notes for the application are saved too.
- **Live matches:** the right side updates about 0.4 seconds after each answer. Strong matches come first, then possible matches (with the items to check), then guaranteed acceptance plans. Carriers that do not fit are in **Not eligible** with the reason: issue ages, state, tobacco, coverage limits, or the health answer. The match is saved on the lead with **Save to lead** (one saved set per lead; the lead record shows a summary).
- **Carrier guide:** the **Carrier guide** tab lists the carriers. The starter set has six final expense carriers (Mutual of Omaha Living Promise, Foresters PlanRight, Transamerica Final Expense Immediate Solution, Royal Neighbors Simplified Issue Whole Life, Gerber Life Guaranteed Life, Corebridge (AIG) Guaranteed Issue Whole Life) with age limits, coverage limits, tobacco rules, build limit, state exclusions and health rules (No issue / Review / Decline). Starter rules are examples from public summaries; owners and admins can edit them, add carriers, set products and delete carriers. Agents can view the guide and use the match, but cannot edit it. Guaranteed issue carriers have no health questions.
- **Rules used by the match:** the product must be in the carrier's product list (other carriers are counted as skipped), age within issue ages, state not excluded, tobacco answer allowed, coverage within minimum and maximum (a lower maximum can be set for ages at or above a chosen age), BMI at or under the carrier limit (a watch-out, not a decline), and each selected health or lifestyle answer is No issue, Review (watch-out, changes Strong to Possible) or Decline. A guaranteed issue carrier skips health and build checks. The CRM never promises approval.
- **Endpoints:** `GET /api/carriers`, `POST /api/carriers`, `PATCH /api/carriers/:id`, `DELETE /api/carriers/:id` (write needs owner or admin), `POST /api/carriers/match` (`{ answers }`), `PUT /api/leads/:id/qualification` (`{ answers }`). The lead detail response includes `qualification`. Tables: migration `016_carrier_match.sql`.

## Phase 14: lead sorting and local calling hours

- **Sort by:** the Leads toolbar has a **Sort by** picker: **Top score** (default), **City (A–Z)**, **State (A–Z)** and **Time zone (East → West)**. Time zone order uses the state: Eastern, Central/Atlantic, Mountain, Pacific, Alaska, Hawaii; leads with no state go last. Empty city or state also goes last.
- **Local time on each lead:** each row shows the lead's time zone label and local time next to the city and state (for example `Sarasota, FL · ET/CT 4:28 PM`). The lead record shows the same next to the phone.
- **Calling hours:** `VOICE_CALLING_HOURS` (default `08:00-21:00`, same setting as the outbound dialer) now also blocks manual click-to-call in the **lead's local time**. The call window is open only from the start minute to the end minute, inclusive. If the window is closed, the phone number shows crossed out and is not a link; the tooltip says the allowed hours. The page updates every 20 seconds, and the click handler checks the clock again before it opens the dialer.
- **States with two time zones:** Florida, Michigan, Indiana, Kentucky, Tennessee (Eastern and Central), Kansas, Nebraska, North Dakota, South Dakota, Texas (Central and Mountain), Idaho, Oregon (Mountain and Pacific) and Arizona (Mountain and no-DST Phoenix) span two zones. The CRM does not know which side of the state a lead is on, so it uses the strict rule: a call is allowed only while the window is open in **both** zones. This can hold a call for a few extra minutes, but it never allows a call before the window opens or after it closes in the lead's real zone. A lead with no state uses `VOICE_TIMEZONE` (default `America/New_York`), same as the dialer.
- **Where it applies:** Leads list, lead record, Carrier Match header, Calls page **Call now**, and Live Call **Call now**. DNC still blocks calls at all times. The outbound AI dialer keeps its own calling-hours check.
- **API fields:** `GET /api/leads`, `GET /api/leads/:id` and the calls lead list include `call_ok`, `call_timezones`, `call_window` (`{ start, end }`) and `timezone_label`. Code: `server/src/callWindow.ts` and `web/src/callWindow.ts`. To change the hours, set `VOICE_CALLING_HOURS` (for example `09:00-20:00`) in the server environment.

## Phase 15: resizable notes panel on the lead record

- **No notes popup:** the Notes card on a lead record no longer opens as an overlay. It stays in the right column with the note form and the note list.
- **Drag to resize:** a narrow divider sits between the main fields and the Notes column. Drag it left to make Notes wider, or right to make it narrower (260px to 760px). The main fields (Contact, Carrier Match, Activity and the rest) refit and move left or right at the same time, and the main column keeps at least 360px. Double-click the divider to reset to 340px. With the divider focused, Left/Right arrows resize and Home resets.
- **Saved per browser:** the chosen width is saved in `localStorage` (`aqtively.record_side_w`). On screens 900px or narrower the record is one column and the divider is hidden.
- The Contact card **Expand** button is unchanged.

## Phase 16: call from the CRM with my iPhone (Telnyx or Twilio bridge)

- **How it works:** choose **My iPhone (CRM call)** in the **Dial from** picker on the Leads page. Click a lead's phone number (Leads list, lead record, or Carrier Match header). The CRM asks your phone provider (Telnyx or Twilio) to call your iPhone first. When you answer, the provider fetches the CRM bridge address and connects the lead. The lead sees your provider number as caller ID. If machine detection says the iPhone answered by voicemail or fax, the call hangs up and does not ring the lead.
- **Setup (Telnyx, used first):** the server needs `TELNYX_API_KEY`, `TELNYX_ACCOUNT_SID`, `TELNYX_TEXML_APP_ID` and `TELNYX_PHONE_NUMBER` (a voice-capable Telnyx number in E.164). In Telnyx, create a TeXML application and attach an outbound voice profile. Telnyx sends the voicemail result to the same bridge URL as a GET status callback.
- **Setup (Twilio fallback):** the server needs `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_PHONE_NUMBER` (a voice-capable Twilio number in E.164, for example `+18135550100`). Twilio is used only when the Telnyx keys are not complete. Twilio trial accounts play a trial message and only call verified numbers; use an upgraded account with billing to call leads.
- **Optional:** `PUBLIC_BASE_URL` for the public CRM URL used in the bridge callback (defaults to `RENDER_EXTERNAL_URL`, then `https://crm.aqtively.com`).
- **Your iPhone number:** open **Settings > Click to call from the CRM (iPhone)**, type your iPhone number and click **Save number**. Each user has their own number. The Settings panel shows whether a phone provider is connected and the caller ID the lead sees.
- **Safety checks:** the server checks DNC and the lead-local calling window again before it calls the provider, so a call never starts outside allowed hours or for a DNC lead. The phone link stays crossed out when the window is closed. A bottom bar shows the call start result and clear messages for setup, missing iPhone, DNC, calling hours and provider errors.
- **Errors:** if the provider rejects the call, the API returns `telnyx_error` or `twilio_error` (502) and the bar shows the error. Provider credentials are never sent to the browser.
- **Tables and code:** migration `018_dial_bridge.sql` adds `users.dial_phone`. Server code is `server/src/telephony.ts` (provider settings and SMS) and `server/src/bridgeDial.ts`; web code is `web/src/components/DialButton.tsx`, `web/src/components/BridgeCallBar.tsx`, `web/src/components/CallSettings.tsx` and `web/src/bridgeDial.ts`. The audit log records `user.dial_phone_updated` (last 4 digits only) and `lead.bridge_call_started`.

## Phase 18: call language for leads (English or Spanish)

- **On upload:** in the Import CSV dialog, choose **Call language for these leads** (English or Spanish). Every imported row goes to that call list. If the CSV has a `Language`, `Lang`, `Call language` or `Idioma` column, each row uses its own value (`English`/`Spanish`, `en`/`es`, `ingles`/`espanol`); blank or unknown values fall back to the upload choice. A CSV without a language column uses the upload choice for every row. Imported leads without a choice default to English.
- **In the CRM:** the Leads page has clickable buttons **All languages**, **English leads** and **Spanish leads**. Each lead row shows a small **EN** or **ES** tag. The filter combines with the stage tabs, search and sort.
- **Change one lead:** on the lead record, the **Call language** select switches one lead between English and Spanish. The change is saved at once and recorded in the audit log as `lead.language_updated`.
- **API:** `POST /api/leads/import` takes `language: "en" | "es"`; `GET /api/leads?language=es` or `?language=en` filters the list; `POST /api/leads` and `PATCH /api/leads/:id` accept `language`. List rows and the lead detail include `language`.
- **Tables and code:** migration `020_lead_language.sql` adds `leads.language` (default `en`) and an index. Server code is `server/src/leadImport.ts` and `server/src/leads.ts`; web code is `web/src/components/ImportLeadsModal.tsx` and `web/src/pages/LeadsPage.tsx`.

## Phase 19: calendar for leads (schedule, follow up, call back)

- **Calendar screen:** the **Calendar** item in the side menu (same page as calendar bookings) shows a month grid. Use the arrows, **Today**, or **Refresh**. Each day has a **+** button. Click **+ Schedule lead** in the page header, or click **+** on a day, to schedule at 9:00 AM for that day (change the date and time in the window).
- **What you can schedule:** choose a lead, a type (**Appointment**, **Schedule**, **Follow up**, **Call back**, **Other**), date, time, duration (15 to 120 minutes), optional title and notes. The event appears on the calendar, becomes the lead next step, and shows on the lead record and task list. Appointment and Schedule types also move the lead stage to **Appointment scheduled**.
- **Edit, reschedule, delete:** click a CRM calendar event to change its type, title, date, time, duration or notes, or delete it. Deleting the event clears the lead next step when it still matches the event.
- **One calendar for everything:** the month view also shows bookings from connected calendar tools (not cancelled) and lead next steps that were set without a calendar event. Click a lead next step chip to move it onto the calendar as a CRM event. Click a calendar booking to see its details and meeting link. Cancelled bookings and deleted leads are hidden.
- **API:** `GET /api/calendar/events?from=...&to=...` returns `{ events }` with `source`: `crm`, `booking` or `next_step`. `POST /api/calendar/events` creates an event; `PATCH /api/calendar/events/:id` updates it; `DELETE /api/calendar/events/:id` deletes it. Any signed-in user can schedule and edit. Audit events: `lead.calendar_event_created`, `lead.calendar_event_updated`, `lead.calendar_event_deleted`.
- **Tables and code:** migration `021_lead_calendar_events.sql` adds `lead_events`. Server code is `server/src/calendarEvents.ts`; web code is `web/src/pages/BookingsPage.tsx`.

## Phase 20: dial queue (call one lead, move to the next)

The Leads list and lead record have a **Start dialing** button. It opens the first
lead in the current list that can be called (has a phone, is not on DNC, and is
inside the lead's calling hours). The list order follows the current tab, search,
language filter and sort.

A small bar stays on screen: **Dial queue · 1 of 16 · lead name**, with **Pause**,
**Next lead** and **Stop**. After each call starts, the CRM opens the next lead in
the queue so you can click the phone number again. This works with all three dial
options (Google Voice, phone app, and My iPhone). A My iPhone call that fails to
start does not move the queue.

- **Pause**: the next dial stays on the same record. **Resume** moves to the next
  lead and turns auto-advance back on.
- **Next lead**: skip the current record without calling it.
- **Stop**: close the queue and stay on the current record.
- At the end of the list the bar says the queue is finished and offers **Restart**.
- Changing the tab, search, language filter or sort stops the queue.

The queue lives in the browser page. It does not start calls by itself and does
not change any server data.

## Phase 21: edit contact names and click-to-dial fallback

- **Edit contact:** the lead record contact editor now has **First name** and **Last name** fields at the top, next to contact type, address, phone type and DNC. Both are required. Saving updates the person name on the lead list and the lead record. `PATCH /api/leads/:id/contact` accepts `first_name` and `last_name`; an empty name returns 422 `name_required`.
- **Click to dial when no phone provider is set:** the Leads page checks `GET /api/dial/settings`. If My iPhone (CRM call) is saved in the browser but the server has no Telnyx or Twilio keys, the page switches to Google Voice, marks My iPhone as **not set up** in the Dial from picker, and shows a notice. My iPhone calls need the Telnyx keys (`TELNYX_API_KEY`, `TELNYX_ACCOUNT_SID`, `TELNYX_TEXML_APP_ID`, `TELNYX_PHONE_NUMBER`) or the Twilio keys (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`) in the Render service environment, plus the agent's iPhone number in Settings.
- **Dial queue delay:** after a dial link click, the queue opens the next record 250 ms later so the browser can open the dial link with the current lead's number first.
- **Lead record provider:** the phone link in the lead record now uses the same Dial from provider as the list.

## Phase 22: contact emails and phones, single-contact email, and email history

- **Edit contact:** **Edit contact** on a lead now has **First name**, **Last name**, **Email** and **Phone** fields. You can change the primary email and phone and all other contact fields (contact type, company, job title, address, city, state, ZIP, phone type and DNC).
- **Extra emails and phones:** click **+ Add another email** or **+ Add another phone** to add rows to the list. Each row has a label (Personal / Work / Other for email; Mobile / Home / Work / Other for phone), the value, and **Remove**. Extra emails and phones show on the contact card with their labels.
- **Rules:** an email or phone that belongs to another contact is rejected (`email_in_use` or `phone_in_use`, 409). A contact must keep at least one email or phone (`contact_required`, 422). Removing an extra method removes its identity row.
- **Send email to one contact:** the **Email** button on a lead record now opens a composer. Choose the contact email (primary or extra), the sender mailbox, a subject and the message. `{{first_name}}`, `{{last_name}}` and `{{email}}` are replaced. The email goes into the same worker queue as email blasts, with the same footer, unsubscribe link and suppression checks.
- **Email history:** the lead record has an **Email history** panel. It lists every email sent or queued for that contact: subject, status (Queued, Sending, Sent, Failed, Canceled), to/from address, date and error text. Click **View email** to read the exact message text. Jobs from email blasts to the contact's email also show in the history.
- **Endpoints:** `PATCH /api/leads/:id/contact` now accepts `email`, `phone`, `additional_emails` and `additional_phones`; `POST /api/leads/:id/emails` queues one email to one contact; `GET /api/leads/:id` includes `emails`, `phones` and `email_history`. Migration: `022_contact_methods_email_history.sql` (`person_identities.label`, `email_jobs.lead_id`, `email_jobs.person_id`).
- **Sending needs the worker:** the email stays **Queued** until `app/worker/email_worker.mjs` runs with `EMAIL_WORKER_TOKEN` and the SMTP accounts.

## Phase 23: appointment alerts, missed appointments and Not interested

- **When an appointment is scheduled:** creating or rescheduling an **Appointment** or **Schedule** calendar event (or a calendar booking) sets these alerts for the agent: a screen popup right away, a popup and an email reminder 24 hours before (at once if booked inside 24 hours), and a popup and a text reminder 1 hour before (at once if booked inside an hour). Editing only notes or title does not make a new alert schedule.
- **Screen popup:** the CRM polls for due popups every 15 seconds and when the window gets focus. A popup shows the appointment message until you click **OK**. Only the user who scheduled the event is notified; if that user has no active account, the owner or an admin gets the alert.
- **Email reminder:** goes into the email queue as kind `alert` to the agent's login email from the first unpaused sender mailbox. It needs a sender mailbox in **Email** settings and the email worker (`app/worker/email_worker.mjs`).
- **Text reminder:** uses Telnyx or Twilio on the CRM server (Telnyx keys, or `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`) and the agent phone saved in **Settings → Click to call from the CRM (iPhone)**. Without a phone provider or a phone number, the alert is marked Failed with the reason on the Calendar page.
- **Alert status:** the Calendar page lists the latest appointment alerts with channel (Screen, Email, Text), message, status (Waiting, Queued, Sent, Failed, Seen, Canceled) and error text.
- **Missed appointments:** the Calendar page has a **Missed appointments** list. An appointment or schedule ends and the lead is still in **Appointment scheduled** (and not marked Not interested) → it shows in the list. It stays there until you click **Mark completed** (stage becomes Appointment completed), **Not interested**, **Reschedule** (opens the event editor), or change the lead stage, reschedule or delete the appointment. External calendar bookings and lead next steps also show; calendar bookings have no Reschedule button in this list.
- **Not interested:** the lead record has a **Not interested** button (toggle). Leads marked Not interested show a red **Not interested** badge in lists and records, get their own **Not interested** tab on the Leads page, are removed from missed appointments, and are skipped by the dial queue. The button in the missed list sets the flag; it does not change the stage.
- **Endpoints:** `GET /api/appointments/alerts` returns due popups and recent alert rows; `POST /api/appointments/alerts/:id/ack` closes a popup; `GET /api/appointments/missed` lists missed appointments; `PATCH /api/leads/:id` accepts `not_interested`; `GET /api/leads?tab=not_interested` filters the tab. Migration: `023_appointment_alerts_not_interested.sql` (adds `leads.not_interested`, `appointment_alerts`, and rebuilds `email_jobs` to allow kind `alert`).
- **Reminders while the CRM is closed:** due reminders are processed by a 60-second server timer while the server is awake, and also on alert polls and calendar event saves. If the server was asleep, a due reminder runs when the server wakes and the CRM is opened.

## Phase 24: change call language for selected leads

- **Select leads:** tick the checkboxes for one or more leads on the Leads page (or use the header checkbox to select all visible leads). The bulk bar appears above the list.
- **Change the language:** in the bulk bar, pick **English** or **Spanish** under **Call language**, then click **Set language**. The selected leads switch to that call language in either direction. A message shows how many leads changed. Leads that already use that language are skipped.
- **After the change:** the list refreshes, the selection clears, and each changed row shows its new EN or ES tag. The change applies to the lead record and the language filter, and each changed lead gets a `lead.language_updated` audit row.
- **Permissions:** any signed-in user who can edit a lead can use the bulk language change (same as editing one lead).
- **Endpoint:** `POST /api/leads/bulk-language` with `{ lead_ids: string[], language: 'en' | 'es' }` returns `{ updated, unchanged, not_found }`.

## Phase 25: JDI ringless voicemail and text queue

- **Setup on the server:** add `JDI_API_TOKEN` and `JDI_EMAIL` (the email on the JDI account) to the CRM environment. The CRM logs in to JDI with the token and email to get a JWT. If login fails, it falls back to the legacy `X-API-Token` header. JDI still requires the server IP to be approved for the API key in the JDI portal, even with email login. `JDI_API_BASE_URL` is optional (default `https://api.23.rvmpro.com`). Text follow-ups use the CRM text queue and need the Telnyx keys or the three Twilio keys and a running `app/worker/message_worker.mjs`.
- **Ringless (JDI) page:** shows connection status, JDI login or token mode, and text queue readiness. It has one audio card for English and Spanish. Pick an audio source: **My own audio** (upload WAV/MP3/M4A/OGG up to 9 MB, or paste a URL), **JDI audio library** (pick from the account library), or **JDI text-to-speech** (script, voice, make JDI audio). The saved URL for the lead language is used for each send.
- **Options:** caller ID numbers; default **Also send a text** switch with English and Spanish templates (`{{first_name}}`, `{{last_name}}`, `{{email}}`); time zone; start and stop time; start and stop date; run days; throttle; lead-state call window; skip DNC/do-not-contact; skip Not interested; repeat cooldown in days.
- **Automatic sending is off by default.** When **Turn on automatic JDI sends** is off, no trigger sends anything. Triggers: new lead, stage change (pick stage), before an appointment (minutes before), after a missed appointment (delay). Each trigger sends one voicemail (plus text when enabled) once per lead or event, after the delay, inside the send window. Sends outside the window move to the next open window. A 60-second server timer processes due sends and triggers, and the status and missed-appointment calls also process them.
- **Manual and bulk sends:** select leads on the Leads page and click **JDI voicemail / text**. Choose voicemail, text or both, then send now or schedule a date and time. Leads without a phone, DNC/do-not-contact leads, Not interested leads, suppressed numbers and leads with an active send or in cooldown are skipped with a reason. A text-only send does not need audio or a caller ID.
- **Send log and controls:** each send row shows the lead, channel, trigger, scheduled time, status, JDI campaign id, text status and error. A started JDI campaign can be paused, resumed or stopped; stopping also cancels a queued text job. JDI API 2.3 has no outbound SMS endpoint, so texts use the CRM Twilio text queue, not JDI.
- **Endpoints:** `GET /api/jdi/status`; `PATCH /api/jdi/settings` (owner/admin); `POST /api/jdi/audio/upload`; `POST /api/jdi/audio/tts`; `POST /api/jdi/send`; `POST /api/jdi/sends/:id/action` (`pause`, `resume`, `stop`). Migration: `024_jdi_ringless_sms.sql` (`jdi_settings`, `jdi_sends`).

## Phase 26: Signals & Outbound phase 1

Every new source is off by default. Add it from the **Add data source** picker, set its filter,
then turn it on.

- **SBA 7(a) and 504 loan source (`sba_7a_504_loans`):** reads the current public quarterly FOIA
  files listed in the SBA open-data metadata, streams the rows, and keeps new loan approvals in
  your cities or ZIP codes. The default window is 120 days. You can set a minimum and maximum
  loan amount. Scores: loan protection 80, buy-sell 60. Signals store the borrower, address,
  loan amount, program, approval date, lender and NAICS code. No phone or email.
- **Public job boards (`public_job_boards`):** reads public job-board JSON from Greenhouse,
  Ashby and Lever. Add board tokens or full URLs in the source settings, for example
  `greenhouse:stripe`, `ashby:openai|OpenAI` or a full supported board URL. It keeps new
  executive roles (president, CEO, CFO, COO, general manager, director of operations) in the
  last 30 days. Scores: key person 75, buy-sell 35. A city or ZIP filter is optional.
- **GDELT business news (`gdelt_business_news`):** reads the official GDELT 2.0 GKG archive
  files from `https://storage.googleapis.com/data.gdeltproject.org/gdeltv2/` (no key). Add at
  least one city. It scans the 15-minute files for up to the last 14 days and keeps headlines
  about new executives, acquisitions, funding and expansion in your cities. Scores depend on
  the topic. Public news only.
- **Reply stop and automatic detection:** `POST /api/email/events` with `type: "reply"` stops
  active outreach sequences for that address and cancels queued email. A reply does not add the
  address to the suppression list. The email worker (`app/worker/imapReplies.mjs`) polls unread
  mail over IMAP when `IMAP_ACCOUNTS` is set, posts reply events, and marks handled messages as
  read. It skips auto-replies and mail from the sender address.
- **Mailbox rotation:** the outreach dialog starts each new sequence from the sender mailbox
  with the most room left today. Follow-up steps keep the first sender.
- **Endpoints and code:** `GET/POST /api/signals/*` (source keys `sba_7a_504_loans`,
  `public_job_boards`, `gdelt_business_news`), `POST /api/email/events` (`type: "reply"`).
  Worker code is `app/worker/signal_worker.mjs`, `app/worker/imapReplies.mjs` and
  `app/worker/email_worker.mjs`; server code is `app/server/src/signals.ts` and
  `app/server/src/email.ts`.

## Quick start (this workspace)

Needs Node.js 20+ (tested on Node 24). The database is libSQL (SQLite): a local file for development, Turso for the cloud. No database server is needed.

```bash
cd app
npm install
cp .env.example .env        # then edit secrets (OWNER_PASSWORD, DEMO_INGEST_KEY)
npm run db:setup            # creates the local file, runs migrations, seeds demo data
npm run build               # builds the web UI into web/dist
npm run start               # http://127.0.0.1:3000
```

Open `http://127.0.0.1:3000` and sign in with `OWNER_EMAIL` / `OWNER_PASSWORD` from `app/.env`.

Other commands:

| Command | What it does |
|---|---|
| `npm test` | Runs the 139 integration tests against a temporary local libSQL file |
| `npm run db:reset` | Drops the local tables and data, runs migrations and seeds again |
| `npm run db:turso` | Creates the schema in your Turso database (`TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`) |
| `npm run db:copy` | Copies local data (leads, branding, bookings, users) to Turso |
| `npm run seed` | Adds the owner, sources and demo leads only when missing |
| `npm run typecheck` | Typechecks server and web |

Local data lives in `app/.data/aqtively.db` (ignored by git).

## Cloud database (Turso)

This app stores data in Turso (libSQL, SQLite-compatible). The provider keeps the data, takes backups and gives you a database URL and token you own.

1. Create a database in your Turso account and make a token for it. Copy the database URL (`libsql://...`) and the token.
2. Save them as `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` (project secrets, or in `app/.env`). When these are set, the app uses Turso instead of the local file.
3. Create the tables in Turso:
   ```bash
   npm run db:turso
   ```
4. Copy your local data (tenants, users, leads, contacts, consent, attribution, activities, bookings, audit, branding) to Turso:
   ```bash
   npm run db:copy
   ```
   The copy keeps existing Turso rows and can be run again. Login sessions are not copied; sign in again after the switch.
5. Restart the app. It now reads and writes Turso only.

Notes:
- `npm run db:turso -- --seed` seeds an empty Turso database with demo data when you do not want to copy the local data.
- `app/.data/aqtively.db` is then only the local development copy.
- Turso has a free tier. Check its current limits (storage, rows read/written, backups) on the Turso website.
- Use HTTPS in front of the app and a strong API key. Rotate the demo website key before real use.

## Publish at crm.aqtively.com (Render)

The preview link is temporary. For the real address `https://crm.aqtively.com`, the app must run on a Node host with HTTPS and the domain must point to it. Render fits this app: Node web service, custom domain, automatic HTTPS. The database stays in Turso.

1. Push this project to a GitHub repository (the workspace root, so `render.yaml` and `app/` are in the repo).
2. In Render: **New → Blueprint**, pick the repository, and apply. `render.yaml` sets the build command (`npm ci && npm run build`), the start command (`npm start`), the health check (`/api/health`) and the folder (`app`).
3. In the Render service, open **Environment** and add the secret values: `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `DEMO_INGEST_KEY`, `OWNER_PASSWORD`. The other values come from `render.yaml`.
4. In the Render service, open **Settings → Custom Domains**, add `crm.aqtively.com`, and copy the CNAME target that Render shows.
5. At the DNS provider for `aqtively.com`, add a `CNAME` record: name `crm`, target = the value from Render. Wait for DNS to update; Render issues the HTTPS certificate automatically.
6. Open `https://crm.aqtively.com`, sign in, and check one lead and one booking.

Notes:
- Do not run `npm run seed` against Turso again unless you want demo data. Your real owner and leads are already there.
- The webhook URL shown in Settings uses the address in the browser, so on `https://crm.aqtively.com` it shows `https://crm.aqtively.com/api/v1/calendar/bookings`.
- `examples/website-form.html` posts to `https://crm.aqtively.com/api/v1/ingest/leads`. Change `ENDPOINT` for local tests.

## Lead intake API

`POST /api/v1/ingest/leads`

Headers:
- `Content-Type: application/json`
- `x-api-key: <source key>` (the demo key is `DEMO_INGEST_KEY` in `.env`)
- `Idempotency-Key: <unique id>` (recommended; a repeat returns the same lead with HTTP 200)

```bash
curl -X POST http://127.0.0.1:3000/api/v1/ingest/leads \
  -H 'Content-Type: application/json' \
  -H 'x-api-key: aqtively_demo_website_key_2026' \
  -H 'Idempotency-Key: web-001' \
  -d '{
    "first_name": "Maria",
    "last_name": "Lopez",
    "email": "maria.lopez@example.com",
    "phone": "(813) 555-0142",
    "city": "Tampa", "state": "FL", "zip": "33607",
    "product_interest": "final_expense",
    "attribution": {
      "utm_source": "google", "utm_medium": "cpc", "utm_campaign": "final-expense-fl",
      "landing_page_url": "https://example.com/final-expense"
    },
    "consent": [{
      "channel": "call", "purpose": "marketing", "status": "granted",
      "text": "I agree to be contacted by phone about life insurance options. I can opt out at any time."
    }]
  }'
```

Response (201 created, or 200 when an idempotent repeat):

```json
{
  "lead_id": "…", "person_id": "…", "score": 85,
  "created": true, "idempotent": false,
  "possible_duplicate": false, "do_not_contact": false
}
```

Valid `product_interest`: `final_expense`, `term_life`, `iul`, `whole_life`, `living_benefits`, `mortgage_protection`, `business_protection`, `key_person`, `buy_sell`, `annuity`, `other`.
Valid `state`: two-letter code from the list at `/api/meta`.
Valid consent `channel`: `call`, `sms`, `email`, `whatsapp`; `purpose`: `service`, `marketing`; `status`: `granted`, `revoked`.

See `examples/website-form.html` for a small bilingual form you can host on any website. The Settings page shows the webhook URL and API key with copy buttons.

## Calendar booking intake API (any calendar tool)

`POST /api/v1/calendar/bookings`

Headers: `Content-Type: application/json` and `x-api-key: <any active API key>`. Optional query: `?provider=calendly` (or `calcom`, `acuity`, or your own name). Without it, the server detects Calendly and Cal.com shapes and uses `generic` for everything else.

```bash
curl -X POST http://127.0.0.1:3000/api/v1/calendar/bookings \
  -H 'Content-Type: application/json' \
  -H 'x-api-key: aqtively_demo_website_key_2026' \
  -d '{
    "id": "booking-123",
    "provider": "generic",
    "first_name": "Maria",
    "last_name": "Lopez",
    "email": "maria.lopez@example.com",
    "phone": "(813) 555-0142",
    "start_time": "2027-01-05T15:00:00Z",
    "end_time": "2027-01-05T15:30:00Z",
    "event_title": "Life insurance review",
    "calendar_name": "Main Calendar",
    "meeting_url": "https://zoom.us/j/123",
    "city": "Tampa",
    "state": "FL"
  }'
```

Response (201 new booking, 200 idempotent repeat):

```json
{
  "booking_id": "…", "lead_id": "…", "person_id": "…",
  "lead_created": true, "idempotent": false,
  "provider": "generic", "status": "booked", "start_time": "2027-01-05T15:00:00.000Z"
}
```

Supported shapes:

- **Calendly webhook v2:** `event: "invitee.created"` or `"invitee.canceled"`, with `payload.uri`, `payload.name`, `payload.email`, `payload.event.start_time`, `payload.event.name`, `payload.event.location.join_url`. Phone is read from `questions_and_answers` when a question mentions phone.
- **Cal.com webhook:** `triggerEvent: "BOOKING_CREATED"`, `"BOOKING_RESCHEDULED"` or `"BOOKING_CANCELLED"`, with `payload.uid`, `payload.title`, `payload.startTime`, `payload.attendees[0]` and `payload.metadata.videoCallUrl`.
- **Acuity style (flat):** `id`, `firstName`, `lastName`, `email`, `phone`, `datetime`, `type`, `calendar`.
- **Any other tool:** send JSON with `first_name`/`last_name` (or `name`), an email or phone, and `start_time` (or `startTime`, `datetime`, `start`). Optional: `end_time`, `id`, `title` or `event_title`, `calendar_name`, `meeting_url`, `location`, `timezone`, `city`, `state`, `zip`, `product_interest`, `consent`, `attribution`.

How a booking is processed:

1. Verify the API key.
2. Read and normalize the booking fields.
3. Find the person by email or phone. If that person already has a lead, link the booking to that lead. Otherwise create a lead with the `calendar_booking` source.
4. Save the booking (unique per tenant, calendar tool and external booking id). A repeat updates the same booking row.
5. For a new, rescheduled or completed booking, move the lead forward to Appointment scheduled or Appointment completed and set the next step. Add an Appointment entry to the lead timeline and an audit row.
6. A cancellation marks the booking cancelled and adds an Appointment entry to the timeline. It does not move the lead backwards.

All active API keys work for bookings. No provider allow-list or plan check exists.

### CRM endpoints (cookie session required)

| Method | Path | Use |
|---|---|---|
| POST | `/api/auth/login` | Sign in (`{ email, password }`) |
| POST | `/api/auth/logout` | Sign out |
| GET | `/api/auth/me` | Current user |
| PATCH | `/api/auth/locale` | Save language (`{ locale: "en" \| "es" }`) |
| GET | `/api/branding` | Public branding for the login page (no auth) |
| GET | `/api/settings/branding` | Branding for the signed-in user |
| PATCH | `/api/settings/branding` | Save brand name, tagline, logo and colors (owner or admin) |
| GET | `/api/settings/integrations` | Webhook paths and demo API key (owner or admin) |
| GET | `/api/leads?tab=&q=&sort=` | List leads; tabs: `new`, `hot`, `followup`, `appointment`; sort: `city`, `state`, `timezone` (default score) |
| POST | `/api/leads` | Add a lead by hand |
| POST | `/api/leads/import` | Import leads from CSV text (`{ csv, source_key?, language? }`) |
| GET | `/api/leads/:id` | Lead, person, attributions, consents, timeline, bookings |
| POST | `/api/leads/:id/activities` | Add a note (`{ body }`) |
| GET | `/api/bookings` | Calendar bookings with their leads |
| GET | `/api/calendar/events` | Calendar events in a range (`?from=ISO&to=ISO`): CRM events, calendar bookings and lead next steps |
| POST | `/api/calendar/events` | Schedule a lead on the calendar (`{ lead_id, event_type, starts_at, title?, duration_minutes?, notes? }`) |
| PATCH | `/api/calendar/events/:id` | Edit or reschedule a CRM calendar event |
| DELETE | `/api/calendar/events/:id` | Delete a CRM calendar event and clear its lead next step |
| GET | `/api/voice/status` | Which voice and calendar settings are set (no keys) |
| GET | `/api/voice/calls` | AI voice calls with transcript and linked booking |
| GET | `/api/dialer/status` | Dialer lines in use, pause state, calling hours and counts |
| GET | `/api/dialer/jobs` | Recent dial jobs with lead, status, attempts and outcome |
| PATCH | `/api/leads/:id/contact` | Edit contact type, company/job title, address, phone type and DNC flag |
| GET | `/api/email/overview` | Email settings, mailboxes, warm-up progress, campaigns and recent jobs |
| PATCH | `/api/email/settings` | From name, physical address, reply-to, footer, unsubscribe base URL and warm-up toggle |
| GET/POST | `/api/email/mailboxes` | List or add sender and seed mailboxes |
| PATCH/DELETE | `/api/email/mailboxes/:id` | Pause/resume, edit ramp, or remove a mailbox |
| GET/POST | `/api/email/campaigns` | List blasts or queue a new blast |
| POST | `/api/email/campaigns/:id/cancel` | Cancel queued mail of a blast |
| GET/POST | `/api/email/unsubscribe/:token` | Public unsubscribe page (GET) and unsubscribe action (POST) |
| POST | `/api/email/worker/claim` | Email worker: claim the next warm-up or blast job (`x-email-token`) |
| POST | `/api/email/worker/jobs/:id/complete` | Email worker: report a sent or failed job (`x-email-token`) |
| POST | `/api/email/events` | Email worker/webhook: bounce, complaint or unsubscribe (`x-email-token`) |
| PATCH | `/api/leads/:id` | Move a lead to a new stage, edit or clear its next step, or set call language (`en` or `es`) |
| POST | `/api/leads/:id/referrals` | Add one referral from this lead as a new linked lead |
| GET | `/api/scripts` | List the shared call script library |
| POST | `/api/scripts` | Add a call script to the library (owner or admin) |
| PATCH | `/api/scripts/:id` | Rename a library script (owner or admin) |
| DELETE | `/api/scripts/:id` | Delete a library script and remove it from all leads (owner or admin) |
| PUT | `/api/leads/:id/scripts` | Choose which library scripts show on a lead (`{ script_ids }`) |
| GET | `/api/dial/settings` | Get the signed-in user's iPhone dial number and phone provider (Telnyx or Twilio) ready state |
| PUT | `/api/dial/settings` | Save or clear the signed-in user's iPhone number (`{ phone }`) |
| POST | `/api/dial/call` | Start a CRM bridge call: rings the user's iPhone, then connects the lead (`{ lead_id }`) |
| GET | `/api/voice/bridge/twiml` | Public bridge XML fetched by Telnyx or Twilio (signed short-lived token) |
| POST | `/api/voice/bridge/twiml` | Same bridge XML for a POST status callback (signed short-lived token) |
| GET | `/api/carriers` | List the carrier guide (adds the starter set on first read) |
| POST | `/api/carriers` | Add a carrier (owner or admin) |
| PATCH | `/api/carriers/:id` | Edit a carrier (owner or admin) |
| DELETE | `/api/carriers/:id` | Delete a carrier (owner or admin) |
| POST | `/api/carriers/match` | Match answers to carriers without saving |
| PUT | `/api/leads/:id/qualification` | Save the answers and new match on a lead (one per lead) |
| DELETE | `/api/leads/:id` | Delete one lead (owner, admin, or agent with delete permission) |
| POST | `/api/leads/bulk-delete` | Delete up to 500 leads (owner or admin only) |
| GET | `/api/team` | List team members and delete permission (owner/admin only) |
| POST | `/api/team` | Add an agent or admin (owner/admin only) |
| PATCH | `/api/team/:id` | Grant or revoke lead delete permission, or set active (owner/admin only) |
| GET | `/api/messages/status` | Message worker status and channel limits |
| POST | `/api/messages/campaigns` | Queue a text or voice drop for one or more leads |
| POST | `/api/messages/worker/claim` | Message worker: claim the next queued text or voice drop (`x-message-token`) |
| POST | `/api/messages/worker/jobs/:id/complete` | Message worker: report a sent or failed job (`x-message-token`) |
| GET | `/api/dashboard` | Counts, stages, source mix |
| GET | `/api/meta` | States, stages, products |
| GET | `/api/health` | Health check |

Branding payload:

```json
{
  "brand_name": "Acme Insurance CRM",
  "brand_tagline": "Protect every family",
  "logo_url": "https://example.com/logo.png",
  "color_primary": "#123d2b",
  "color_accent": "#e0a526",
  "color_bg": "#f3f7f3"
}
```

Colors are six-digit hex values. `logo_url` can be empty, an `http(s)` URL, or an image data URL up to 200 KB (the Settings page makes it for you when you upload). If `brand_tagline` is empty, the app uses its translated default tagline.

## Database access model

- The app uses `@libsql/client` against a local libSQL file (development) or Turso (cloud).
- SQLite has no row-level security. Tenant isolation is enforced in the app: every business query filters by `tenant_id` from `TENANT_ID` / the transaction context. Tests check that one tenant cannot list or open another tenant's lead.
- Append-only tables, CHECK constraints, `updated_at` triggers and the `person_contact_permissions` view are enforced in the database.
- Phase 1 has one tenant from `TENANT_ID` in `.env`. Branding and bookings are stored per tenant, so the schema is ready for multiple tenants. Login lookup for multiple tenants needs a tenant selector or subdomain (not in Phase 1).

Implementation note: unique constraints on `person_identities` are per tenant; the seeded and tested path assumes one email and one phone per person. Household sharing can be added later by moving shared values to `households`.

## Privacy and compliance notes

- No medical or underwriting data is collected in Phase 1.
- Consent text, status, channel, purpose, timestamp, IP and user agent are stored as evidence. Consent rows cannot be changed or deleted; a revocation is a new row.
- `person_contact_permissions` view gives the latest consent per channel and purpose.
- Bookings create leads from calendar invitees. A booking is not proof of marketing consent. Only consent sent with the booking payload is stored as consent proof. Do not use booking data for marketing calls or texts without consent.
- Consent enforcement before calls/messages comes with telephony and messaging in Phase 2.
- This build is nationwide, but **rules differ by state** (recording consent, calling time, consent wording). Review with counsel before outbound calling or texting.

## Project layout

```
app/
  server/
    migrations/001_init.sql      SQLite schema: tables, indexes, triggers, view
    src/                         config, db (libSQL), auth, leads, bookings, branding, api app, seed
    scripts/setup-db.ts          local file: migrations + seed (--reset to wipe)
    scripts/turso-db.ts          Turso: schema migrations (--seed optional)
    scripts/copy-to-turso.ts     copies local data to Turso
    tests/                       integration tests
  web/src/                       React + TypeScript UI, branding theme, i18n dictionaries
  examples/website-form.html     embeddable bilingual form example
  .data/                         local libSQL database file (ignored by git)
```

## Next phase (not built)

Email (Microsoft 365 Graph), two-way SMS inbox and WhatsApp adapters, browser softphone (WebRTC + Asterisk/FreeSWITCH), call recording, services for applications/policies/commissions, a full task list, full export, multi-tenant login selector, two-way calendar sync, national Do Not Call screening, and the phone agent server that runs the inbound and outbound calls.

Done since this list was written:

- ~~voicemail~~: JDI ringless voicemail drops are built (JDI page, manual and scheduled sends, new-lead and stage-change triggers).
- ~~teams and permissions beyond owner/admin~~: the Team page lets an owner or admin add agents and admins, grant or revoke lead delete permission, and deactivate accounts. The Coach team dashboard and skill certifications are also built.
- Partly done: next-step follow-ups, calendar events and appointment alerts cover some of "tasks and reminders". A full task list is still not built.
- Voice Calls stores a recording link and transcript sent by the external voice agent. The CRM does not record calls itself.

### On hold: Signals & Outbound 10x plan (Business Protection)

The 2027-01-01 ClientTribe response plan is on hold. The plan is sound. The CRM has the signals, email-only sequences and the back half of the sale (assessment, carrier match, case file). These steps are left on the to-do list:

1. Add an email and validation path for signals (CSV prospect import or a paid data source), ICP rules, and a call, text or LinkedIn step in sequences.
2. Handle replies: save the reply, alert the owner, add a call task, and send an assessment link.
3. Build a dashboard for sends, replies, meetings and assessments, and track cost.
4. Add a booking page and an assessment link to the outreach templates.
5. Package Outbound as a Growth plan feature or add-on.

Live email sending also needs the Email page address, the sender mailbox, `EMAIL_WORKER_TOKEN`, and the SMTP worker setup. IMAP reply detection was tested only against a local mock.

## Business Protection (Steps 2–5): workspace, assessment, business carrier match, case file, document vault and coach

- **Call language on business records (migration `036_business_language.sql`):** every business record has `language` (`en` or `es`, default `en`). When the record is linked to a lead, saving the business also sets the lead's call language. The Business Protection form and overview show the language, and the Leads page has a **Business leads** filter next to the English and Spanish lead filters. Business contacts and leads linked to a business record appear there, each with its EN/ES tag. The New lead form now includes a call language choice, and website intake passes its language to both the lead and the business record. The sidebar menu can be dragged to a new position; the order is saved in this browser.

- **Business workspace:** `GET/POST /api/businesses`, `GET/PATCH/DELETE /api/businesses/:id`, plus CRUD for owners and key people (`/people`), advisors (`/advisors`) and existing coverage (`/coverage`). Any signed-in user can manage records. Every change writes an audit event.
- **Dependency assessment (migration `034_business_assessment.sql`):** `POST /api/businesses/:id/assessment` saves the 12 answers and optional numbers, then returns the business with `assessment`: readiness score 0–100, band (`strong` 80–100, `developing` 60–79, `exposed` 40–59, `critical` 0–39), answer breakdown, six estimates and a strategy shortlist. One current assessment per business. Every number is an estimate from entered values; the CRM never invents a value.
  - Score: sum of 12 weighted answers. Weights: owner dependence 10, key person impact 10, absence runway 8, buy-sell status 12, reserve funding 8, key person coverage 10, debt coverage 8, customer concentration 8, owner age 6, tenure 5, advisors 5, succession 10 (total 100).
  - Estimates: key person value (revenue method x3 and salary method x5, averaged when both exist), buy-sell funding gap (business value x owner share − funds), loan/debt cover (total debt − business-owned coverage), lost-profit exposure (net profit ÷ 12 × recovery months), executive bonus (salary × bonus %), split-dollar employer share (annual premium × employer share %). Missing inputs are listed, and the UI shows the formula for each estimate.
  - Strategies (10): key person, entity/cross/wait-and-see buy-sell, loan protection, business overhead expense, executive bonus (Section 162), split-dollar, deferred compensation, succession and estate liquidity. The CRM recommends; the agent decides.
- **Business carrier match and checklist (migration `035_business_carrier_match.sql`):** the Carrier match tab on each business runs the same carrier guide rules as the lead Carrier Match tool, saved for one insured person (an owner or key person, optional) and one product. `POST /api/businesses/:id/matches` saves the answers and result; `DELETE /api/businesses/:id/matches/:matchId` removes a match. `PUT /api/businesses/:id/matches/:matchId/chosen-carrier` chooses a carrier (or clears it with `carrier_id: null`): the CRM stores a snapshot and builds the requirement checklist from the carrier's `requirements` in the guide. `POST /api/businesses/:id/matches/:matchId/requirements` adds a custom checklist item; `PATCH /api/businesses/:id/matches/:matchId/requirements/:requirementId` updates its status (`pending`, `requested`, `received`, `not_needed`) or notes. Re-choosing a carrier keeps status and notes for items that stay. Every change writes an audit event. The business detail includes `matches` with the saved result, chosen carrier and checklist. Starter carriers cover final expense only; add term, IUL, whole life, business protection and other carrier rows in the Carrier Guide so matches find them, and tick their requirements there.
- **Website intake (Prospectier):** `POST /api/v1/ingest/business-assessment` with `x-api-key` (same website key as lead ingest) and optional `Idempotency-Key`. Body: lead contact fields (`first_name`, `last_name`, `phone`, `email`, `city`, `state`, `language`, `consent`, `attribution`, `metadata`), optional `business` object (`name`, `industry`, `website`, `employees`, `years_open`, `annual_revenue`, `net_profit`, `total_debt`, `business_value`, address and contact fields) and required `answers` (the 12 answers plus optional numbers). One request creates the lead, creates a business record linked through `businesses.lead_id`, saves the assessment with `source=website`, adds a timeline note with the score, and returns `lead_id`, `business_id`, `readiness_score` and `readiness_band`. CORS is enabled for browser posts. Repeating the same `Idempotency-Key` does not create a second lead or business.

- **Step 5 — case file, document vault and coach (migration `039_business_case_file.sql`):**
  - **Document vault:** the Documents tab on each business uploads a file with a title, category (`financial`, `legal`, `carrier`, `identity`, `other`) and optional note (up to 5 MB). `POST /api/businesses/:id/documents` saves it, `GET /api/businesses/:id/documents/:docId` downloads it, `DELETE /api/businesses/:id/documents/:docId` removes it. The business detail lists `documents` metadata only; file data is sent only on download. Every change writes an audit event without the file content. Deleting a business also deletes its documents.
  - **Case file tab:** `GET /api/businesses/:id/case-file` returns completeness checks (profile, financials, owners, key people, advisors, coverage, assessment, match, chosen carrier, documents), the missing list, case stats, the linked lead and the record timeline from `audit_events`. All values come from the saved record.
  - **Advisor pack tab:** a printable one-page pack built from the saved record: snapshot, owners and key people, advisors, existing coverage, assessment readiness with estimates and formulas, strategy shortlist, carrier matches and checklist, documents on file, and the latest AI brief. Every dollar figure is labelled as an estimate. The Print / Save as PDF button prints only the pack.
  - **AI Coach business tab:** the **Business coach** tab in Coach Studio, or the **AI Coach brief** button on a business record (`#/coach?tab=business&business=<id>`), builds an advisor brief from ONE saved business record. `POST /api/coach/business` (body `business_id`, optional `focus`, `language`, `model`) returns `headline`, `summary`, `priorities`, `missing_info`, `meeting_plan`, `talking_points`, `compliance_notes` and `practice_prompt`. The brief is saved in `business_coach_briefs`; `GET /api/businesses/:id/coach-brief` returns the latest one. The AI uses only record data, names a carrier only when it is the chosen carrier, and treats every dollar figure as an estimate. **Practice this business** starts a role-play with the saved scenario.
  - Tests: `server/tests/businessCaseFile.test.ts` (3 tests).

## Prospecting automations (migration 037) and GlobalGPT

- **Automations page (Growth → Automations):** nine automations, all **off** until an owner or admin turns them on. `GET /api/automations`, `PATCH /api/automations/:key` (`enabled`, `config`), `POST /api/automations/:key/run`, `GET /api/automations/runs`. Every run writes a row in `automation_runs`; every change writes an audit event. Settings live in `automation_settings`.
  1. **Speed to lead:** on a new lead, creates a follow-up task (`lead_tasks`), sends a push alert, and queues an email to the lead in their language (EN/ES templates with `{{first_name}}`, `{{name}}`, `{{agency}}`).
  2. **Language routing:** assigns Spanish leads to the chosen Spanish-speaking agent (and English leads to the chosen English agent if set). Runs on new leads and when the lead language changes. JDI voicemail audio and automation emails already follow the lead language.
  3. **Follow-up cadence:** daily. Finds leads in chosen stages with no contact for X days and no next step (`GET /api/automations/followups` shows the list). Action per run: task, email, or JDI voicemail drop. One task per lead; no repeat until the lead is touched again.
  4. **Business assessment follow-up:** on a new Prospectier assessment: push alert, email to owners/admins (or a set address), an AI advisor brief draft (stored in the task notes and run detail; never sent to the client), and a follow-up task with the optional booking link.
  5. **Pre-filled carrier match:** on a new business intake, saves one carrier match built from the assessment (age estimated from the owner age band; product chosen in settings). The agent reviews and chooses the carrier; the CRM never picks one.
  6. **Hot-lead priority:** score at or above the threshold (default 75) sets `leads.priority = 1`, alerts the owner by push, and moves the lead to the top of the automatic dial queue.
  7. **Referral engine:** when a lead becomes `appointment_completed` (stage change or completed booking), queues one referral request email in the lead language. Replies and added referrals become new leads through the existing referral link.
  8. **Reactivation campaigns:** `POST /api/automations/reactivation/preview` (stage, language, state, days) returns old leads and the EN/ES script. `POST /api/automations/reactivation/send` queues email or JDI voicemail only after the agent confirms.
  9. **Weekly prospecting digest:** new leads by language, hot leads with no next step, follow-ups due, upcoming appointments and business assessments. `GET /api/automations/digest/preview?locale=en|es`; `POST /api/automations/digest/send`; the scheduler also sends it weekly when enabled.
- **Tasks:** `GET /api/leads/:id/tasks`, `PATCH /api/leads/:id/tasks/:taskId` (`open`, `done`, `dismissed`). Open tasks show on the lead record.
- **Push kinds:** `push_outbox` now accepts `hot_lead` and `assessment`; both use the user's existing "new leads" alert switch (off until the user turns notifications on).
- **GlobalGPT:** `GLOBALGPT_API_KEY` adds the GlobalGPT provider as a selectable paid model in the AI picker (not in the free rotation). The base URL defaults to `https://api.globalgpt.com/v1`; set `GLOBALGPT_BASE_URL` to override it and `GLOBALGPT_MODELS` (comma separated) to skip the live `/models` lookup. Keys stay in Render → Environment.
- Tests: `server/tests/automations.test.ts` (6 tests).
