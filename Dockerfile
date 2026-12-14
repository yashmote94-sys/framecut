# Production Dockerfile for FrameCut AI Shorts Studio
# Works out of the box on Hugging Face Spaces (Free 16 GB RAM, port 7860),
# Render.com (Free Web Service), Railway, Fly.io, and Google Cloud Run.
FROM node:22-bookworm-slim

# Install FFmpeg + Fontconfig + Latin/Devanagari fonts for crisp ASS caption burn-in
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    fontconfig \
    fonts-dejavu-core \
    fonts-noto-core \
    ca-certificates \
  && fc-cache -f \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install dependencies first for optimal Docker layer caching
COPY package.json ./
RUN npm install --no-audit --no-fund

# Copy application source and build production Vite frontend bundle
COPY . .
RUN npm run build

# Ensure non-root UID 1000 (required by Hugging Face Spaces and good practice everywhere)
RUN chown -R node:node /app
USER node

ENV NODE_ENV=production
# Defaults to 7860 for Hugging Face Spaces; Render/Cloud Run automatically override PORT at runtime
ENV PORT=7860

EXPOSE 7860

CMD ["node", "server.ts"]
