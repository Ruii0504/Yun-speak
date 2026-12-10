FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY src ./src
COPY scripts ./scripts
RUN npm run build:node

FROM node:22-alpine
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8788
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY LICENSE ./LICENSE
USER node
EXPOSE 8788
CMD ["node", "dist/server.cjs"]
