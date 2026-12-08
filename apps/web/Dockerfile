FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/persistence/package.json apps/persistence/package.json
RUN npm ci -w @cbs/web --include-workspace-root --no-audit --no-fund
COPY apps/web apps/web
RUN npm run build:web

FROM nginxinc/nginx-unprivileged:stable-alpine
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
