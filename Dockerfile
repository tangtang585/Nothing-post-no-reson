FROM node:22-alpine
RUN apk add --no-cache python3 make g++ linux-headers
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
RUN addgroup -S terminal && adduser -S terminal -G terminal && mkdir -p /workspace && chown -R terminal:terminal /app /workspace
USER terminal
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
CMD ["node","server.js"]