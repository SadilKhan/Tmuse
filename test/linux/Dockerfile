# Linux test image:  docker build -f test/linux/Dockerfile -t tmuse-test . && docker run --rm tmuse-test
ARG NODE=22
FROM node:${NODE}-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends zsh vim-tiny procps less xdg-utils \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
ENV TERM=xterm-256color LANG=C.UTF-8
CMD ["sh", "-c", "node test/drive.js | grep -E '^(PASS|FAIL|ALL|[0-9]+ FAILED)'; node test/features.js | grep -E '^(PASS|FAIL|ALL|[0-9]+ FAILED)'; node test/themes.js | grep -E '^(PASS|FAIL|ALL|[0-9]+ FAILED)'"]
