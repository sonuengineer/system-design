FROM node:18-alpine
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev
COPY server.js healthcheck.js ./
EXPOSE 4000
CMD ["node", "server.js"]
