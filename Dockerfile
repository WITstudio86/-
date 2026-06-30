FROM node:22-alpine

# better-sqlite3 编译依赖
RUN apk add --no-cache python3 make g++

WORKDIR /app

# 保持与本地相同的目录结构：index.html 在根，server/ 在子目录
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev

COPY server/ ./server/
COPY index.html logo.png ./

RUN mkdir -p /app/data

EXPOSE 3000

CMD ["node", "server/server.js"]
