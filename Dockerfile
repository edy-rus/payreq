# syntax=docker/dockerfile:1

# Install production dependencies in their own stage, so the final image gets
# only node_modules and none of the npm cache.
FROM node:26-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM node:26-alpine
# npm is not needed at run time and its bundled packages carry most of the
# scanner findings, so it goes.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /opt/yarn* /usr/local/bin/yarn*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
# Only for creating the table in DynamoDB Local, see deploy/kind.
COPY scripts ./scripts

# The app runs .ts files directly, so there is no build stage. The files stay
# owned by root and read-only to the node user that runs them.
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/healthz > /dev/null || exit 1
CMD ["node", "src/server.ts"]
