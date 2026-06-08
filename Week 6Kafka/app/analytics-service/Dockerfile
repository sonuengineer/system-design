FROM node:18-alpine
WORKDIR /app
RUN mkdir -p /app/shared
COPY package.json ./
RUN npm install --production
COPY . .
EXPOSE 3004
CMD ["node", "server.js"]
