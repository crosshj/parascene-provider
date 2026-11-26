FROM node:22-alpine

WORKDIR /app
ENV PORT=3010 NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .

EXPOSE 3010

CMD ["node", "server.js"]
