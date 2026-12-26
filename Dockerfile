FROM node:22-bookworm-slim AS client-build
WORKDIR /build
COPY glsp-client/ ./
RUN yarn install --frozen-lockfile && yarn build
WORKDIR /build/universal-editor-standalone
ENV GLSP_SERVER_SAME_ORIGIN=true
ENV PUBLIC_PATH=auto
RUN yarn build

FROM node:22-bookworm-slim AS server-build
WORKDIR /build
COPY glsp-server/ ./
RUN yarn install --frozen-lockfile && yarn build
WORKDIR /build/universal-editor-server
RUN yarn bundle

FROM node:22-bookworm-slim AS glsp
WORKDIR /opt/editor
COPY --from=server-build /build/universal-editor-server-bundled/wf-glsp-server-node.js ./
COPY --from=server-build /build/universal-editor-server-bundled/wf-glsp-server-node.js.map ./
RUN install -d -o node -g node samples
COPY --from=server-build --chown=node:node /build/universal-editor-server-bundled/samples/ ./samples/
USER node
EXPOSE 8081
CMD ["node", "--enable-source-maps", "wf-glsp-server-node.js", "-w", "--host", "0.0.0.0", "--port", "8081"]

FROM nginx:stable-alpine AS web
COPY docker/default.conf /etc/nginx/conf.d/default.conf
COPY --from=client-build /build/universal-editor-standalone/app/ /usr/share/nginx/html/app/
COPY --from=client-build /build/universal-editor-standalone/css/ /usr/share/nginx/html/css/
EXPOSE 8080
