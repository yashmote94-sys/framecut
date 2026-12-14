# Remix FrameCut

AI-powered video clipping, live stream auto-capture, and YouTube Shorts publishing studio built with React, TypeScript, Express, FFmpeg, and Gemini.

## Features

- **Live & Pre-Recorded Auto-Capture**: Capture any browser tab, livestream, or HLS stream in rolling segments with automatic stop when playback or the broadcast ends.
- **Viral Moment Detection & Scoring**: Analyzes speech transcripts and highlights to pick high-retention moments with virality breakdowns, hooks, hashtags, and SEO titles.
- **Smart Edge-Aware Facecam Framing**: Supports all 8 screen edge & corner facecam layouts, AI auto-detection of webcams placed anywhere along the edges, and interactive custom box drawing for 9:16 stacked Face + Gameplay Shorts.
- **Animated Burned-In Captions**: Multiple caption themes (GTA Neon, Hormozi, MrBeast, Impact, Clean, Karaoke, Broadcast Box) with Hindi, Hinglish, and English support plus `.srt` export.
- **Custom AI Facecam Thumbnails**: Generates high-CTR thumbnails and vertical Shorts cover frames composited with the streamer's facecam.
- **Numbered Shorts Upload Queue & Direct YouTube Publishing**: Set a target upload count (`1, 2, 3, 5, 10, 15, All`, or custom) and publish rendered Shorts directly to your linked YouTube channel.

## Prerequisites

- **Node.js** 20+
- **FFmpeg** installed and available on your `PATH` (used by the server for H.264/AAC MP4 rendering and caption burn-in)
- A **Gemini API key** (server-side only)

## Quick Start

1. **Install dependencies**

   ```bash
   npm install
   ```

2. **Configure environment variables**

   Copy `.env.example` to `.env` and fill in your values:

   ```bash
   cp .env.example .env
   ```

   | Variable | Required | Description |
   | --- | --- | --- |
   | `GEMINI_API_KEY` | Yes | Server-side Gemini API key for transcription, clip detection, and facecam/thumbnail AI |
   | `APP_URL` | Optional | Public URL where the app is hosted (used for OAuth callbacks) |
   | `YOUTUBE_OAUTH_CLIENT_ID` | Optional | Public Web OAuth 2.0 Client ID from Google Cloud Console for YouTube Data API v3 uploads |
   | `TWITCH_CLIENT_ID` | Optional | Twitch Developer App Client ID for Twitch channel linking |
   | `TWITCH_CLIENT_SECRET` | Optional | Twitch Developer App Client Secret (server-side only) |

3. **Run in development**

   ```bash
   npm run dev
   ```

   The app runs on `http://localhost:3000`.

4. **Build for production**

   ```bash
   npm run build
   npm start
   ```

## Free Public Hosting (No Credit Card Required)

This repository includes a production `Dockerfile` (with **Node.js 22**, **FFmpeg**, and English/Hindi subtitle fonts preinstalled) plus `render.yaml`, so you can publish FrameCut with a permanent HTTPS URL for free.

### Option 1: Hugging Face Spaces (Recommended — Free 2 vCPU & 16 GB RAM)

Best for smooth FFmpeg MP4 Shorts rendering without out-of-memory limits:

1. Go to [huggingface.co/new-space](https://huggingface.co/new-space), pick a Space name, choose **Docker → Blank**, select **Public**, and click **Create Space**.
2. Push this repository to your Space (or upload the files / connect via GitHub Actions).
3. In your Space **Settings → Variables and secrets**, add:
   - **Secret:** `GEMINI_API_KEY` = your Gemini API key
   - **Variable:** `YOUTUBE_OAUTH_CLIENT_ID` = your Google Cloud Web OAuth 2.0 Client ID
4. Once built, your live public URL will be `https://<your-username>-<space-name>.hf.space`.

### Option 2: Render.com (Free Docker Web Service)

1. Push this repository to GitHub.
2. Go to [dashboard.render.com](https://dashboard.render.com) → **New → Blueprint** (or **Web Service**), connect your GitHub repo, and select the **Free** plan (`render.yaml` configures Docker + `/api/health` automatically).
3. Add `GEMINI_API_KEY` and `YOUTUBE_OAUTH_CLIENT_ID` in **Environment Variables** and deploy.

## Public YouTube Direct Shorts Upload Setup

So any visitor on your published URL can click **Sign in with Google** and upload Shorts directly to their YouTube channel:

1. In [Google Cloud Console](https://console.cloud.google.com/apis/credentials), enable **YouTube Data API v3** and open your **Web OAuth 2.0 Client ID**.
2. Under **Authorized JavaScript origins**, add your live public URL (for example `https://<your-username>-<space-name>.hf.space` or `https://your-app.onrender.com`).
3. Set `YOUTUBE_OAUTH_CLIENT_ID` to that Client ID in your host's environment variables.
4. Under **Google Auth Platform → Audience**, publish the app (or add test users) so visitors can sign in with their Google accounts.

## Security Notes

- All private API keys (`GEMINI_API_KEY`, `TWITCH_CLIENT_SECRET`) are read strictly on the server via `process.env` and never exposed to the browser.
- `.env` files and local chat/screenshot attachments (`public/assets/aistudio/`) are excluded via `.gitignore` and `.dockerignore`.
- Before pushing to a public GitHub repository, replace `firebase-applet-config.json` with your own Firebase Web App config if you are self-hosting outside this workspace.

## License

MIT — see [LICENSE](./LICENSE).
