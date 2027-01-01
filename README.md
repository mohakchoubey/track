# Track

Daily activity tracker for [track.mohaktools.com](https://track.mohaktools.com) — built by Mohak Choubey.

## Pages

| Path | What it is |
| --- | --- |
| `/` | Landing page |
| `/today/` | The tracker: summary, week strip, deep-work timer, add form, search, activity list |
| `/history/` | Month calendar + day detail |
| `/insights/` | Tiles, charts, heatmap, top streaks, monthly summary |
| `/settings/` | Theme, account, export / import, delete all, privacy & terms |

## Structure

```
index.html            landing page
today/index.html      tracker
history/index.html    calendar history
insights/index.html   analytics
settings/index.html   settings
assets/css/styles.css design system (light + dark)
assets/js/core.js     shared state, storage, Firebase sync, auth, helpers
assets/js/today.js    history.js    insights.js    settings.js    assistant.js
worker.js             Cloudflare Worker relay for the AI assistant (deployed separately)
icons/                app icons
winter-arc/           separate older sub-app, left as is
CNAME                 track.mohaktools.com
```

## Data

- Local storage key `gatividhi_v1`, shape `{ theme, tasks, logs, graphOffset, meta }`.
- Signed in with Google: Firestore `users/{uid}.data` (same shape). Signed out: this device only.
- JSON export / import keeps the same fields, import merges and never deletes.

## Assistant

`assets/js/assistant.js` calls `https://track.mohakchoubey.workers.dev/` (the Worker in `worker.js`),
which holds the Groq key in `GROQ_API_KEY`. Tools: `add_task`, `mark_done`, `update_task`,
`log_session`, `delete_task`. Every change is shown as a confirm card before it is applied.

## Local preview

Any static server works, for example:

```
npx serve .
```

or just open `index.html` in a browser.
