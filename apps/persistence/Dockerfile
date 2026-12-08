FROM node:24-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/persistence/package.json apps/persistence/package.json
RUN npm ci -w @cbs/persistence --include-workspace-root --no-audit --no-fund
COPY apps/persistence apps/persistence
RUN npm run generate -w @cbs/persistence
RUN npm run build -w @cbs/persistence
USER node
CMD ["npm", "run", "start", "-w", "@cbs/persistence"]
