FROM node:24-bookworm-slim AS wol-relay
WORKDIR /app
RUN install -d -m 0700 -o node -g node /run/jump-wol
COPY package.json ./
COPY server/wol-relay.mjs ./server/
COPY server/services/wol.ts ./server/services/
USER node
CMD ["node", "server/wol-relay.mjs"]

FROM node:24-bookworm-slim AS base
WORKDIR /app
RUN npm install -g pnpm@12.14.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM base AS dependencies
RUN pnpm install --prod --frozen-lockfile

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 JUMP_DATA_DIR=/app/data
RUN install -d -m 0700 -o node -g node /app/data /run/jump-wol
COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json tsconfig.json ./
COPY server ./server
COPY shared ./shared
USER node
EXPOSE 3000
CMD ["node", "--import", "tsx", "server/index.ts"]
