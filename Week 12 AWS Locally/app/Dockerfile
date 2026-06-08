FROM node:18-alpine
RUN apk add --no-cache zip
WORKDIR /app
COPY package.json ./
RUN npm install --production
COPY . .
CMD ["node", "demo.js"]
