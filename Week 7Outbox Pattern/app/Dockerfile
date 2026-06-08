FROM node:18-alpine
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev
COPY outbox.js order-service.js order-worker.js ./
EXPOSE 3000
CMD ["node", "order-service.js"]
