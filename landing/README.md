# Commutr landing page

A standalone site. It doesn't change `frontend/` or `backend/`.

```sh
cd landing
npm install
npm run dev      # http://localhost:5180
```

`npm run build` writes `dist/`, and `npm run preview` serves it on the same port.

- `src/scene.js`: the 3D map. Stops, routes and the walking route are real data in `src/data/city.json`.
- `src/cheat.ts`: runs `backend/src/scoring` in the browser on made-up GPS tracks. Rates and penalties are imported, so they stay in step with the backend.
- `src/main.js`: scroll, calculator, rewards, live vehicles. Reward names and prices are copied from `backend/src/seed.ts`; update both together.
- `/live-buses` is passed through to the live app's public `/api/buses/live` (see `vite.config.js` and `vercel.json`). If it fails, the page shows recorded positions with their date.
- With reduced motion turned on, nothing animates and every section is laid out in full.

Data: Grand River Transit and Region of Waterloo Open Data, © OpenStreetMap contributors (route by Valhalla).
