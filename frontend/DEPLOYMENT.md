# Vercel frontend / Render backend

Vercel project `kostslavas-projects/commutr` is connected to `kostslava/commutr` on GitHub. Its **Root Directory** is `frontend`; the project uses Vite on Node 24, runs `npm ci` and `npm run build`, and publishes `dist`. Pushes to `main` deploy production automatically. The root `.vercelignore` excludes backend source, docs and filming files from manual CLI uploads.

`vercel.json` forwards `/api/*` and `/health` to `https://commutr-backend.onrender.com` without changing the browser's paths. Street routes come from the backend (`POST /api/route` and `/api/plan`). Other app navigations fall back to `index.html`; API failures are not rewritten to HTML. Leave `VITE_API_URL` unset so API calls use this same-origin proxy. Keep all Gemini and ElevenLabs keys on Render, with no provider credentials in Vercel's frontend environment.

Sign-in uses an HttpOnly cookie, so the app and `/api` must stay on the same address. For Google sign-in, add the site's address to the Google client's **Authorized JavaScript origins**, and set `GOOGLE_CLIENT_ID`, `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` on Render. Without them only the guest demo works. Starting the server never deletes accounts or trips.

## Voice confirmations

Finishing a trip and redeeming a reward require spoken confirmation. The frontend tool first returns a question (including the actual reward and point cost). It only executes after a new affirmative user transcript and a repeated matching tool call. A model-supplied confirm flag cannot bypass it. A changed reward/price, changed trip, negative answer, unrelated reply or two-minute timeout requires a fresh question. Starting trips remains direct. Text and manual controls are unchanged; voice transcripts are not rendered or accumulated in chat history.

This is enforced entirely in `frontend/`; no backend files or live-agent configuration were changed. The voice session sends the confirmation instructions as a contextual update and the tool response repeats the required question.

After Vercel authorization, verify the deployed `/health` and `/api/me`, a route request, and a short Muta call before sharing the URL.

## Route safety

Muta's `get_route_safety` client tool calls `POST /api/companion/route-safety`. It sends the planned map's origin and destination coordinates when both exist; otherwise it sends the tool's destination name. The tool receives the unchanged JSON. Available ratings appear in a scrollable map card with all four factor notes, the source note and every Mapillary attribution line. Changing the planned route clears the card, and late responses for an old route are ignored. Unavailable results are left for Muta to summarize. No backend or live-agent settings were changed.

## Trips

GPS trips are scored by the backend, which also decides arrival. `useTripTracker.js` records, restores after a reload, gets a fresh position on reopening and finishes once on arrival. Unsent points wait in browser storage under the account's id and are cleared on sign-out.

Guests can also use **Simulate walk**, which plays realistic points through the same path and the real scoring, and the no-GPS **photo trip**, whose points stay in the browser. Neither is available to signed-in users, so a photo can't bypass the speed checks.

## Wallet reset

Guests only. Calls `POST /api/me/reset`, which restores that guest's own starting demo.
