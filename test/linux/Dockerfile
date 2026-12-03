# Linux test image:  docker build -f test/linux/Dockerfile -t tmuse-test . && docker run --rm tmuse-test
ARG NODE=22
FROM node:${NODE}-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends zsh vim-tiny procps less xdg-utils \
 && rm -rf /var/lib/apt/lists/*
# Like Ubuntu 25.04+/systemd 257: /etc/profile.d makes PROMPT_COMMAND an array with its own hook
RUN printf '%s\n' '__systemd_osc_context_precmdline() { printf "\\033]3008;start=x\\033\\\\"; }' \
      'if [ -n "${BASH_VERSION:-}" ]; then PROMPT_COMMAND=("${PROMPT_COMMAND:-:}" __systemd_osc_context_precmdline); fi' > /etc/profile.d/80-systemd-osc-context.sh
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
ENV TERM=xterm-256color LANG=C.UTF-8
CMD ["sh", "-c", "node test/drive.js | grep -E '^(PASS|FAIL|ALL|[0-9]+ FAILED)'; node test/features.js | grep -E '^(PASS|FAIL|ALL|[0-9]+ FAILED)'; node test/themes.js | grep -E '^(PASS|FAIL|ALL|[0-9]+ FAILED)'"]
