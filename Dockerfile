# One image for both processes. Playwright's image ships Chromium + its system deps.
FROM mcr.microsoft.com/playwright:v1.65.2-noble
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY . .
RUN npm run build -w apps/web
ENV NODE_ENV=production STORAGE_DIR=/data/storage CHROME_PROFILE_DIR=/data/chrome-profile
