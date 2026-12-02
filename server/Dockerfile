# Image de l'API 2GELOG. Contexte de build = RACINE du dépôt (voir docker-compose.yml) : l'API
# réutilise les modules du site (src/services/EventGenerator.js, ProgRenderer.js...) et ses
# assets (polices, icônes, bannières) pour produire exactement les mêmes résultats.
FROM node:20-alpine

RUN apk add --no-cache tzdata
ENV NODE_ENV=production TZ=Europe/Paris

WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Modules partagés du site : le package.json racine déclare "type": "module" (nécessaire pour
# que Node lise /app/src/*.js comme des modules ES).
COPY package.json /app/package.json
COPY src /app/src
COPY assets/fonts /app/assets/fonts
COPY assets/img /app/assets/img
COPY server/src ./src
COPY server/migrations ./migrations

USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "src/index.js"]
