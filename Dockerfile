# =============================================================================
# Multi-stage Dockerfile for Powerhouse Document Model Packages
# Produces two images: connect (frontend) and switchboard (backend)
#
# Build commands:
#   docker build --target connect -t <registry>/<project>/connect:<tag> .
#   docker build --target switchboard -t <registry>/<project>/switchboard:<tag> .
# =============================================================================

# Bun for the stages below
FROM oven/bun:1.4.5-alpine AS bun

# -----------------------------------------------------------------------------
# Base stage: Common setup for building
# -----------------------------------------------------------------------------
FROM node:24-alpine AS base

WORKDIR /app

# Install build dependencies
RUN apk add --no-cache python3 make g++ git bash \
    && ln -sf /usr/bin/python3 /usr/bin/python

# Setup Bun. Global packages go to $BUN_INSTALL
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s bun /usr/local/bin/bunx
ENV BUN_INSTALL="/bun"
ENV PATH="$BUN_INSTALL/bin:$PATH"

# Configure JSR registry
RUN echo "@jsr:registry=https://npm.jsr.io" >> /root/.npmrc

# Build arguments
ARG TAG=latest
ARG PH_CONNECT_BASE_PATH="/"

# Install ph-cmd, prisma, and oxfmt globally
RUN bun add -g ph-cmd@$TAG prisma@5.17.0 oxfmt

# Initialize project based on tag (dev/staging/latest)
RUN case "$TAG" in \
        *dev*) ph init project --dev --package-manager bun ;; \
        *staging*) ph init project --staging --package-manager bun ;; \
        *) ph init project --package-manager bun ;; \
    esac

WORKDIR /app/project

# Copy package files for the current package
COPY package.json bun.lock ./

# Install the current package (this package)
ARG PACKAGE_NAME
RUN if [ -n "$PACKAGE_NAME" ]; then \
        echo "Installing package: $PACKAGE_NAME"; \
        ph install "$PACKAGE_NAME"; \
    else \
        echo "Warning: PACKAGE_NAME not provided, using local build"; \
        bun install; \
    fi

# Regenerate Prisma client for Alpine Linux
RUN prisma generate --schema node_modules/document-drive/dist/prisma/schema.prisma || true

# -----------------------------------------------------------------------------
# Connect build stage
# -----------------------------------------------------------------------------
FROM base AS connect-builder

ARG PH_CONNECT_BASE_PATH="/"

# Build connect
RUN ph connect build --base ${PH_CONNECT_BASE_PATH}

# -----------------------------------------------------------------------------
# Connect final stage - nginx
# -----------------------------------------------------------------------------
FROM nginx:alpine AS connect

# Install envsubst for config templating
RUN apk add --no-cache gettext

# Copy nginx config template
COPY docker/nginx.conf /etc/nginx/nginx.conf.template

# Copy built static files from build stage
COPY --from=connect-builder /app/project/.ph/connect-build/dist /var/www/html/project

# Environment variables for nginx config
ENV PORT=3001
ENV PH_CONNECT_BASE_PATH="/"

# Copy and setup entrypoint
COPY docker/connect-entrypoint.sh /docker-entrypoint.sh
RUN chmod +x /docker-entrypoint.sh

EXPOSE ${PORT}

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD wget -q --spider http://localhost:${PORT}/health || exit 1

ENTRYPOINT ["/docker-entrypoint.sh"]

# -----------------------------------------------------------------------------
# Switchboard final stage - node runtime
# -----------------------------------------------------------------------------
FROM node:24-alpine AS switchboard

WORKDIR /app

# Install runtime dependencies
RUN apk add --no-cache curl openssl

# Setup Bun. Global packages go to $BUN_INSTALL
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s bun /usr/local/bin/bunx
ENV BUN_INSTALL="/bun"
ENV PATH="$BUN_INSTALL/bin:$PATH"

# Configure JSR registry
RUN echo "@jsr:registry=https://npm.jsr.io" >> /root/.npmrc

# Install ph-cmd and prisma globally (needed at runtime)
ARG TAG=latest
RUN bun add -g ph-cmd@$TAG prisma@5.17.0

# Copy built project from build stage
COPY --from=base /app/project /app/project

WORKDIR /app/project

# Copy entrypoint
COPY docker/switchboard-entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh

# Environment variables
ENV NODE_ENV=production
ENV PORT=3000
ENV DATABASE_URL=""
ENV SKIP_DB_MIGRATIONS="false"

EXPOSE ${PORT}

HEALTHCHECK --interval=30s --timeout=3s --start-period=30s --retries=3 \
    CMD curl -f http://localhost:${PORT}/health || exit 1

ENTRYPOINT ["/app/entrypoint.sh"]
