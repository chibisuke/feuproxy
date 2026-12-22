FROM node:20-alpine
WORKDIR /app
RUN apk add --no-cache curl
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY scripts/fetch-wireproxy.sh scripts/
RUN sh scripts/fetch-wireproxy.sh
COPY server.js ./
COPY lib lib
COPY public public
ENV DATA_DIR=/data HTTPS_BIND=0.0.0.0 HTTP_BIND=0.0.0.0 HTTP_PORT=8081 HTTPS_PORT=8443
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8081 8443
CMD ["node", "server.js"]
