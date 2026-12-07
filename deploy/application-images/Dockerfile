# Keep the official Nginx entrypoint, web root, port and SIGQUIT stop signal.
FROM nginx:alpine@sha256:7fc0fb4af7bf006aeb31aea88069976060f8f0a0a86b667126742cc17f4e31ae AS nginx
RUN apk upgrade --no-cache && nginx -t
LABEL io.ferrix.application.patch="2026-12-07"
