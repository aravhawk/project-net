/**
 * The member-apps Worker. Serves static builds that the builder agents deploy into R2, one app per slug, and accepts
 * those deploys. It never sets or reads cookies, so member code cannot reach anything of ours. The contract is
 * docs/agents-protocol.md.
 */

import { handleArtifact, handleDeploy, handleSource } from "./deploy";
import { notFound, serveApp } from "./serve";
import { isAppSlug, RESERVED_SLUGS } from "./slug";
import type { Env } from "./types";

export type { Env, R2BucketLike } from "./types";
export { isAppSlug, isArtifactSlug, RESERVED_SLUGS } from "./slug";

const DEPLOY_PREFIX = "/_deploy/";
const SOURCE_PREFIX = "/_source/";
const ARTIFACT_PREFIX = "/_artifact/";

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const subdomainMode = env.APPS_MODE === "subdomain";
    if (!subdomainMode && env.APPS_MODE !== "path") return new Response("The apps Worker is not configured.", { status: 500 });
    if (!env.AGENT_PROXY_SECRET || !env.PN_APP_URL || (subdomainMode && !env.APPS_DOMAIN)) {
      return new Response("The apps Worker is not configured.", { status: 500 });
    }

    if (subdomainMode) {
      const domain = env.APPS_DOMAIN!.toLowerCase();
      const host = url.hostname.toLowerCase();
      if (host.endsWith(`.${domain}`)) {
        const slug = host.slice(0, -(domain.length + 1));
        // The route `*.<domain>/*` also catches our own proxied hosts (media, www). Those go to their origin as if this Worker were not here.
        if (RESERVED_SLUGS.has(slug)) return fetch(request);
        return slug.includes(".") ? notFound(env) : serveApp(request, env, slug, url.pathname);
      }
      if (url.pathname.startsWith(DEPLOY_PREFIX)) return handleDeploy(request, env, url, url.pathname.slice(DEPLOY_PREFIX.length));
      if (url.pathname.startsWith(ARTIFACT_PREFIX)) return handleArtifact(request, env, url.pathname.slice(ARTIFACT_PREFIX.length));
      if (url.pathname.startsWith(SOURCE_PREFIX)) return handleSource(request, env, url.pathname.slice(SOURCE_PREFIX.length));
      // Addresses shared while apps were served by path (https://<worker>.workers.dev/<slug>/) lead to the app's own address.
      const [, oldSlug, ...oldRest] = url.pathname.split("/");
      if (host !== domain && oldSlug && isAppSlug(oldSlug)) return new Response(null, { status: 308, headers: { location: `https://${oldSlug}.${domain}/${oldRest.join("/")}${url.search}` } });
      return notFound(env);
    }

    if (url.pathname.startsWith(DEPLOY_PREFIX)) return handleDeploy(request, env, url, url.pathname.slice(DEPLOY_PREFIX.length));
    if (url.pathname.startsWith(SOURCE_PREFIX)) return handleSource(request, env, url.pathname.slice(SOURCE_PREFIX.length));
    if (url.pathname.startsWith(ARTIFACT_PREFIX)) return handleArtifact(request, env, url.pathname.slice(ARTIFACT_PREFIX.length));
    const [, slug, ...rest] = url.pathname.split("/");
    if (!slug) return notFound(env);
    if (rest.length === 0) return new Response(null, { status: 308, headers: { location: `/${slug}/${url.search}` } });
    return serveApp(request, env, slug, rest.join("/"));
  },
};

export default worker;
