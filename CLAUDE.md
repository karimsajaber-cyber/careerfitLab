# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- `npm run dev` — Vite dev server (http://localhost:5173)
- `npm run build` — production build; run for any change that can affect the frontend
- No linter and no test runner. Tests are standalone Node scripts; run one directly, e.g. `node src/lib/professionalDataValidation.test.mjs`. Named scripts in `package.json`:
  - `test:professional-data`, `test:application-parser`, `test:application-registry` (in `src/lib/`)
  - `test:semantic-validation`, `test:semantic-integration`, `test:semantic-provider-eval` (in `supabase/functions/_shared/`)
  - `eval:semantic-provider` is an expensive provider evaluation — don't run it unless the change can affect it.
- Supabase CLI is a dev dependency: use `npx supabase ...` (e.g. `npx supabase functions deploy <name>`). Don't deploy a function just because local code changed.
- Setup: copy `.env.example` to `.env` (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_CONTACT_EMAIL`, `VITE_CONTACT_WHATSAPP`). Anything `VITE_*` is public; service-role and AI keys live only in Edge Function secrets.

## Architecture

React 19 + Vite frontend (plain JS/JSX, no router library, no TypeScript on the frontend) backed by Supabase (auth, Postgres with RLS, private `cvs` storage bucket, Deno Edge Functions).

**Frontend** (`src/`): `App.jsx` is a dense, minified-style single file that does manual routing via `window.location.pathname`: `/admin` → `AdminLogin`/`AdminDashboard`, `/career-profile` → `CareerProfile`, otherwise the landing page (readiness quiz + `ApplicationForm` + `CareerFitAssistant`). Language (`ar`/`en`, RTL for Arabic) is state persisted in localStorage and passed down as a `language` prop; all copy is bilingual inline. `UserAuthProvider` wraps user auth (magic link). `src/lib/` holds validation/policy helpers shared with tests; `supabase.js` is the client.

**Backend is authoritative.** The browser must never be the only enforcement point. Tables and the `cvs` bucket have no public RLS policies; writes go through Edge Functions (`supabase/functions/`): `create-application-draft`, `submit-application`, `save-career-profile`, `cleanup-application-drafts`, and `careerfit-assistant` (public AI chat endpoint, OpenAI Responses API, only `callAIProvider()` is provider-specific).

**Shared Edge Function code** is in `supabase/functions/_shared/` (TypeScript, also imported by the Node `.test.mjs` files). `applicationSubmission.ts` / `careerProfileEligibility.ts` hold business rules; the `semantic*` modules implement provider-independent AI-assisted field validation (core logic separate from OpenAI and Supabase adapters; failures must degrade safely, AI must not override core rules). Changes to shared modules affect multiple flows — widen test scope accordingly. Frontend validation in `src/lib/` mirrors some backend rules (parity tests exist) and must be kept in sync.

**Application flow** (don't alter order): text-only draft → magic-link verification → verified return → optional CV upload → final submission. No CV staging before verification. Keep identities separate: `auth.users` (person), application draft, application, Career Profile, admin; admin status doesn't bypass submission invariants. A legacy/incomplete profile must not be silently replaced by application data.

## Database / SQL

`supabase/schema.sql` is the base schema; other `supabase/*.sql` files (many `*_review.sql`) are records of reviewed one-off changes, **not** a migration set. Never bulk-run them or apply one without reviewing the target object's current production definition and permissions. Don't weaken RLS or expand RPC permissions without explicit security review.

## Git

Work on a branch, not `main`; stage specific files (no `git add .`); never force-push `main`. See `DEVELOPER_ONBOARDING.md` for the full workflow and rules.
