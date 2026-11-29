FROM node:22-alpine AS frontend-build

WORKDIR /frontend
COPY team-d-bff/frontend/package.json team-d-bff/frontend/package-lock.json ./
RUN npm ci
COPY team-d-bff/frontend ./
RUN npm run build

FROM node:22-alpine

WORKDIR /app
COPY team-d-bff/package.json team-d-bff/package-lock.json ./
RUN npm ci --omit=dev
COPY team-d-bff/src ./src
COPY team-d-bff/public ./public
COPY --from=frontend-build /frontend/dist ./frontend/dist

ENV NODE_ENV=production
EXPOSE 4000
CMD ["node", "src/server.js"]
