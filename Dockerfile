FROM node:24-bookworm-slim
WORKDIR /app
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY --chown=node:node server ./server
COPY --chown=node:node src/onboarding/core.ts ./src/onboarding/
COPY --chown=node:node src/source-checks.ts ./src/
COPY --chown=node:node src/retrieval/runtime-rank.ts ./src/retrieval/
RUN mkdir /var/lib/rig && chown node:node /var/lib/rig && chmod 700 /var/lib/rig
USER node
EXPOSE 8080
CMD ["node", "server/main.ts"]
