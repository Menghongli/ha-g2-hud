# Works both as a Home Assistant add-on (BUILD_FROM is ignored) and with plain Docker.
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
ENV NODE_ENV=production PORT=8787
EXPOSE 8787
CMD ["node", "src/server.js"]
