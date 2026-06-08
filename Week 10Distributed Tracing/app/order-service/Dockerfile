FROM node:18-alpine
WORKDIR /app
RUN mkdir -p /app/shared
COPY package.json ./
RUN npm install --production
COPY . .
EXPOSE 3001
CMD ["node", "-r", "./shared/tracer.js", "server.js"]
