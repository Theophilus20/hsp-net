# HSP-Net: agents + API + dashboard in one container.
#   docker build -t hspnet .
#   docker run -p 8787:8787 --env-file .env -e NETWORK=hskTestnet -v hspnet-data:/app/agents/.data hspnet

# ── build: compile contracts, build dashboard, install runtime deps ──
FROM node:22-bookworm AS build
WORKDIR /app

COPY contracts/package.json contracts/package-lock.json contracts/
RUN npm --prefix contracts ci --no-audit --no-fund
COPY agents/package.json agents/package-lock.json agents/
RUN npm --prefix agents ci --no-audit --no-fund
COPY dashboard/package.json dashboard/package-lock.json dashboard/
RUN npm --prefix dashboard ci --no-audit --no-fund

COPY contracts contracts
RUN npm --prefix contracts run build
# the in-app Docs page bundles docs/**/*.md at build time
COPY docs docs
COPY dashboard dashboard
RUN npm --prefix dashboard run build
COPY agents agents
COPY circuits/build circuits/build
COPY deployments deployments

# ── runtime: only what the agent process needs ──
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8787 AUTO_TRADE=0
COPY --from=build /app/agents agents
COPY --from=build /app/contracts/artifacts contracts/artifacts
COPY --from=build /app/dashboard/dist dashboard/dist
COPY --from=build /app/circuits/build/policy.wasm /app/circuits/build/policy_final.zkey /app/circuits/build/verification_key.json circuits/build/
COPY --from=build /app/deployments deployments
# encrypted envelope store + owners' trading rules live in /app/agents/.data; attach a persistent
# volume there (Railway: Volumes → mount path /app/agents/.data; Docker: -v hspnet-data:/app/agents/.data).
# No VOLUME instruction: Railway rejects it and expects its own volumes.
EXPOSE 8787
CMD ["node", "agents/node_modules/tsx/dist/cli.mjs", "agents/src/index.ts"]
